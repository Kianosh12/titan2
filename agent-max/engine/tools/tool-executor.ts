/**
 * Tool permission enforcement and invocation normalization
 * (AMX-P3-001 §5, §7). Permissions come only from the persisted
 * AgentDefinition (the Bot's backend configuration); nothing supplied by
 * a request or model can widen them. Unknown tools and tools without an
 * explicit `allowed: true` permission are denied before any provider call.
 */

import type { AgentDefinition, ToolPermission } from '../../domain/agents/agent-definition.js'
import type { CorrelationId, ExecutionId, GroupId } from '../../domain/identifiers.js'
import { NORA_ERROR_CODES, NoraError } from '../../domain/errors.js'
import type { ToolDescriptor, ToolInvocationResult, ToolProvider } from '../contracts/tool-provider.js'

export const DEFAULT_TOOL_TIMEOUT_MS = 30_000

/**
 * Storm's shared workspace file tools are available to every Nora bot by
 * product decision (no per-bot/group file isolation). An explicit
 * `allowed: false` entry still disables one, and `delete_file` stays out of
 * this set because its approval gate must remain closed.
 */
export const SHARED_WORKSPACE_TOOL_IDS: ReadonlySet<string> = new Set([
  'list_files',
  'read_file',
  'search_files',
  'stat_file',
  'preview_file',
  'write_file',
  'edit_file',
  'apply_patch',
  'create_directory',
  'move_file',
  'copy_file',
])
/**
 * Tools that stay closed to Nora unless a human approves them out of band.
 * The Workers signed catalogue already excludes most approval tools; this is
 * the defence-in-depth list for what the signed Nora catalogue may contain.
 */
export const NORA_HARD_DENIED_TOOL_IDS: ReadonlySet<string> = new Set(['delete_file'])
export const MAX_TOOL_OUTPUT_CHARS = 8_000

export interface ToolDecision {
  readonly allowed: boolean
  readonly reason?: string
}

function permissionFor(agent: AgentDefinition, toolId: string): ToolPermission | undefined {
  return agent.toolPermissions?.find((permission) => permission.toolId === toolId)
}

/** Backend permission check: default deny, explicit scopes required. */
export function evaluateToolPermission(agent: AgentDefinition, descriptor: ToolDescriptor): ToolDecision {
  if (NORA_HARD_DENIED_TOOL_IDS.has(descriptor.toolId)) {
    return { allowed: false, reason: 'tool requires human approval and is not available to Nora executions' }
  }
  const permission = permissionFor(agent, descriptor.toolId)
  if (descriptor.permissionMetadata?.requiresApproval === true) {
    if (permission === undefined) {
      return { allowed: false, reason: 'tool requires approval and the bot has no explicit permission for it' }
    }
    if (permission.allowed !== true) {
      return { allowed: false, reason: 'tool permission is disabled' }
    }
  } else if (permission === undefined) {
    if (SHARED_WORKSPACE_TOOL_IDS.has(descriptor.toolId)) {
      return { allowed: true }
    }
    return { allowed: false, reason: 'no permission granted for this tool' }
  } else if (permission.allowed !== true) {
    return { allowed: false, reason: 'tool permission is disabled' }
  }
  const requiredScopes = descriptor.permissionMetadata?.requiredScopes ?? []
  if (requiredScopes.length > 0) {
    const granted = new Set(permission.scopes ?? [])
    const missing = requiredScopes.filter((scope) => !granted.has(scope))
    if (missing.length > 0) {
      return { allowed: false, reason: `missing required scopes: ${missing.join(', ')}` }
    }
  }
  return { allowed: true }
}

/** Only tools explicitly permitted for this agent are exposed to the model. */
export function filterPermittedTools(agent: AgentDefinition, descriptors: readonly ToolDescriptor[]): readonly ToolDescriptor[] {
  return descriptors.filter((descriptor) => evaluateToolPermission(agent, descriptor).allowed)
}

/** Minimal JSON-schema validator for tool inputs (type/required/properties/enum/items). */
export function validateToolInput(schema: Readonly<Record<string, unknown>>, input: unknown): string | null {
  if (schema['type'] === 'object') {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return 'input must be a JSON object'
    }
    const record = input as Record<string, unknown>
    const required = schema['required']
    if (Array.isArray(required)) {
      for (const key of required) {
        if (typeof key === 'string' && !(key in record)) return `missing required property "${key}"`
      }
    }
    const properties = schema['properties']
    if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
      for (const [key, propSchema] of Object.entries(properties as Record<string, unknown>)) {
        if (!(key in record)) continue
        if (typeof propSchema === 'object' && propSchema !== null && !Array.isArray(propSchema)) {
          const error = validateToolInput(propSchema as Record<string, unknown>, record[key])
          if (error !== null) return `${key}: ${error}`
        }
      }
    }
    return null
  }
  const type = schema['type']
  if (type === 'string' && typeof input !== 'string') return 'must be a string'
  if (type === 'number' && (typeof input !== 'number' || !Number.isFinite(input))) return 'must be a number'
  if (type === 'integer' && (!Number.isInteger(input) || typeof input !== 'number')) return 'must be an integer'
  if (type === 'boolean' && typeof input !== 'boolean') return 'must be a boolean'
  if (type === 'array') {
    if (!Array.isArray(input)) return 'must be an array'
    const items = schema['items']
    if (typeof items === 'object' && items !== null && !Array.isArray(items)) {
      for (let index = 0; index < input.length; index += 1) {
        const error = validateToolInput(items as Record<string, unknown>, input[index])
        if (error !== null) return `[${index}]: ${error}`
      }
    }
  }
  const enumValues = schema['enum']
  if (Array.isArray(enumValues) && !enumValues.includes(input)) return 'must be one of the allowed values'
  return null
}

export interface ToolExecutionOutcome {
  readonly ok: boolean
  readonly output?: unknown
  readonly error?: { readonly category: string; readonly code: string; readonly message: string }
  readonly durationMs: number
  readonly denied?: boolean
}

function errorProjection(error: NoraError | ToolInvocationResult['error']): { category: string; code: string; message: string } {
  if (error instanceof NoraError) return { category: error.category, code: error.code, message: error.message }
  return { category: error?.category ?? 'tool_error', code: error?.code ?? 'NORA_TOOL_FAILED', message: error?.message ?? 'tool failed' }
}

/**
 * Executes one already-permission-checked tool call with timeout and
 * cancellation. Returns a normalized outcome; provider failures are
 * normalized, never thrown to the engine as raw errors.
 */
export async function executeToolCall(args: {
  readonly provider: ToolProvider
  readonly descriptor: ToolDescriptor
  readonly agent: AgentDefinition
  readonly executionId: ExecutionId
  readonly correlationId?: CorrelationId
  readonly groupId?: GroupId
  readonly input: unknown
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly idempotencyKey?: string
  readonly toolCallId?: string
}): Promise<ToolExecutionOutcome> {
  const isAborted = (): boolean => args.signal?.aborted === true
  const deniedReason = (() => {
    const decision = evaluateToolPermission(args.agent, args.descriptor)
    return decision.allowed ? null : decision.reason ?? 'not permitted'
  })()
  if (deniedReason !== null) {
    return {
      ok: false,
      denied: true,
      durationMs: 0,
      error: {
        category: 'tool_error',
        code: NORA_ERROR_CODES.tool_error,
        message: `tool "${args.descriptor.toolId}" denied: ${deniedReason}`,
      },
    }
  }

  const inputError = validateToolInput(args.descriptor.inputSchema, args.input)
  if (inputError !== null) {
    return {
      ok: false,
      durationMs: 0,
      error: {
        category: 'validation',
        code: NORA_ERROR_CODES.validation,
        message: `tool "${args.descriptor.toolId}" invalid input: ${inputError}`,
      },
    }
  }

  if (isAborted()) {
    return {
      ok: false,
      durationMs: 0,
      error: {
        category: 'cancellation',
        code: NORA_ERROR_CODES.cancellation,
        message: `tool "${args.descriptor.toolId}" was cancelled before invocation`,
      },
    }
  }

  const timeoutMs = args.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  args.signal?.addEventListener('abort', onAbort, { once: true })
  const startedAt = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flags = { timedOut: false }
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        flags.timedOut = true
        controller.abort()
        reject(new NoraError({
          category: 'timeout',
          message: `tool "${args.descriptor.toolId}" exceeded the ${timeoutMs}ms timeout`,
          executionId: args.executionId,
        }))
      }, timeoutMs)
    })
    const result = await Promise.race([
      args.provider.invoke({
        toolId: args.descriptor.toolId,
        executionId: args.executionId,
        ...(args.correlationId !== undefined && { correlationId: args.correlationId }),
        ...(args.groupId !== undefined && { groupId: args.groupId }),
        ...(args.idempotencyKey !== undefined && { idempotencyKey: args.idempotencyKey }),
        ownerId: args.agent.ownerId,
        botId: args.agent.id,
        ...(args.toolCallId !== undefined && { toolCallId: args.toolCallId }),
        input: args.input,
        signal: controller.signal,
      }),
      timeout,
    ])
    const durationMs = Date.now() - startedAt
    if (!result.ok) {
      return { ok: false, durationMs, error: errorProjection(result.error) }
    }
    return { ok: true, output: result.output, durationMs }
  } catch (error) {
    const durationMs = Date.now() - startedAt
    if (!flags.timedOut && isAborted()) {
      return {
        ok: false,
        durationMs,
        error: {
          category: 'cancellation',
          code: NORA_ERROR_CODES.cancellation,
          message: `tool "${args.descriptor.toolId}" was cancelled`,
        },
      }
    }
    let normalized: NoraError
    try {
      normalized = args.provider.normalizeError(error, args.executionId)
    } catch {
      normalized = NoraError.normalize(error, { executionId: args.executionId })
    }
    return { ok: false, durationMs, error: errorProjection(normalized) }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    args.signal?.removeEventListener('abort', onAbort)
  }
}
