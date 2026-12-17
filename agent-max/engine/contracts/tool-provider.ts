/**
 * Tool provider contract (spec 5.6). Tool capabilities, input/output
 * schemas and permission metadata are declared here; the engine consults
 * the agent's toolPermissions before any invocation.
 */

import type { AgentId, CorrelationId, ExecutionId, GroupId, OwnerId } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'

export interface ToolDescriptor {
  readonly toolId: string
  readonly name: string
  readonly description: string
  /** JSON-schema-ish descriptor of accepted input. */
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly outputSchema?: Readonly<Record<string, unknown>>
  /** Declares what a call touches (filesystem, network, …) for gating. */
  readonly capabilityMetadata?: Readonly<Record<string, unknown>>
  readonly permissionMetadata?: {
    readonly requiredScopes?: readonly string[]
    readonly requiresApproval?: boolean
  }
  /** True when the tool is safe to re-run for the same logical invocation. */
  readonly idempotent?: boolean
  /** True when the tool accepts an idempotency key and can replay a prior result. */
  readonly supportsIdempotencyKey?: boolean
}

export interface ToolInvocation {
  readonly toolId: string
  readonly executionId: ExecutionId
  readonly correlationId?: CorrelationId
  readonly input: unknown
  readonly signal?: AbortSignal
  /** Stable key for tools that support idempotent replay. */
  readonly idempotencyKey?: string
  /** Authenticated owner from the Nora execution context (never model output). */
  readonly ownerId?: OwnerId
  /** Bot/agent the execution belongs to. */
  readonly botId?: AgentId
  /** Collaboration group when the execution was started from a Group Chat. */
  readonly groupId?: GroupId
  /** Provider-native tool call id for correlation. */
  readonly toolCallId?: string
}

export interface ToolInvocationResult {
  readonly ok: boolean
  readonly output?: unknown
  readonly error?: { readonly category: string; readonly code: string; readonly message: string }
  readonly durationMs: number
}

export interface ToolProvider {
  readonly providerId: string
  listTools(): readonly ToolDescriptor[]
  invoke(call: ToolInvocation): Promise<ToolInvocationResult>
  normalizeError(error: unknown, executionId?: ExecutionId): NoraError
}
