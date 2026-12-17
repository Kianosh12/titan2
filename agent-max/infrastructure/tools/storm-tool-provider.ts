/**
 * Storm Tool Provider — the Nora-owned adapter in front of the Storm tool
 * registry (AMX-NORA-UI-INTEGRATION §1). One registry, one runtime: the
 * catalogue comes from `GET /v1/tools` and every invocation is executed by
 * `POST /v1/tools/:id/invoke` under the same permission gates the mission
 * path uses. No parallel engine and no local tool simulation.
 */
import type { ExecutionId, CorrelationId } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'
import type { ToolDescriptor, ToolInvocation, ToolInvocationResult, ToolProvider } from '../../engine/contracts/tool-provider.js'
import { signNoraRequest } from './nora-request-signing.js'

export interface StormToolProviderOptions {
  readonly baseUrl: string
  readonly token: string
  /** Shared HMAC key (`NORA_WORKER_HMAC_KEY`); absent = unsigned legacy requests. */
  readonly hmacKey?: string
  /** Authenticated owner used for signed catalogue refreshes when no owner is passed. */
  readonly signingOwner?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface StormToolRefreshContext {
  readonly ownerId?: string
  readonly executionId?: string
}

interface StormToolSummary {
  readonly id: unknown
  readonly description: unknown
  readonly parameters: unknown
  readonly permission: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function configError(message: string): NoraError {
  return new NoraError({ category: 'configuration', message })
}

function descriptorOf(summary: StormToolSummary): ToolDescriptor | null {
  if (typeof summary.id !== 'string' || summary.id.length === 0) return null
  return {
    toolId: summary.id,
    name: summary.id,
    description: typeof summary.description === 'string' ? summary.description : '',
    inputSchema: isRecord(summary.parameters) ? summary.parameters : {},
    permissionMetadata: { requiresApproval: summary.permission === 'approval' },
    // The Storm runtime validates arguments and enforces policy itself; a
    // repeated invoke with the same key is therefore safe to attempt again.
    idempotent: false,
  }
}

export class StormToolProvider implements ToolProvider {
  readonly providerId = 'storm-tools'
  private readonly baseUrl: string
  private readonly token: string
  private readonly hmacKey: string | undefined
  private readonly signingOwner: string | undefined
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private catalogue: readonly ToolDescriptor[] | null = null

  constructor(options: StormToolProviderOptions) {
    if (typeof options.baseUrl !== 'string' || options.baseUrl.trim().length === 0) {
      throw configError('baseUrl: must be a non-empty string')
    }
    if (typeof options.token !== 'string' || options.token.length === 0) {
      throw configError('token: must be a non-empty string')
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.token
    this.hmacKey = typeof options.hmacKey === 'string' && options.hmacKey.length > 0 ? options.hmacKey : undefined
    this.signingOwner = typeof options.signingOwner === 'string' && options.signingOwner.length > 0 ? options.signingOwner : undefined
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private signatureHeaders(method: string, url: string, body: string, context: {
    readonly owner: string | undefined
    readonly executionId: string
    readonly botId: string
    readonly groupId: string
  }): Record<string, string> {
    if (this.hmacKey === undefined) return {}
    const owner = context.owner
    if (owner === undefined || owner.length === 0) {
      throw configError('signed Nora tool request requires an authenticated owner')
    }
    return signNoraRequest({
      method,
      pathname: new URL(url).pathname,
      body,
      key: this.hmacKey,
      context: {
        owner,
        executionId: context.executionId,
        botId: context.botId,
        groupId: context.groupId,
        agentId: `nora:${context.executionId}`,
      },
    })
  }

  /** The registry catalogue; a failed refresh fails loudly (no fake tools). */
  listTools(): readonly ToolDescriptor[] {
    if (this.catalogue === null) throw new NoraError({ category: 'provider_error', message: 'tool catalogue has not been refreshed' })
    return this.catalogue
  }

  async refresh(context?: StormToolRefreshContext): Promise<readonly ToolDescriptor[]> {
    const url = `${this.baseUrl}/v1/tools`
    const executionId = context?.executionId ?? 'nora-catalogue'
    const signedHeaders = this.signatureHeaders('GET', url, '', {
      owner: context?.ownerId ?? this.signingOwner,
      executionId,
      botId: '',
      groupId: '',
    })
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${this.token}`, ...signedHeaders },
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) {
      throw new NoraError({ category: 'provider_error', message: `tool catalogue refresh failed with status ${response.status}` })
    }
    const payload: unknown = await response.json()
    const data = isRecord(payload) && Array.isArray(payload['data']) ? payload['data'] : null
    if (data === null) {
      throw new NoraError({ category: 'provider_error', message: 'tool catalogue response is not a list' })
    }
    const descriptors = data
      .map((entry) => (isRecord(entry) ? descriptorOf(entry as unknown as StormToolSummary) : null))
      .filter((entry): entry is ToolDescriptor => entry !== null)
    this.catalogue = Object.freeze(descriptors)
    return this.catalogue
  }

  async invoke(call: ToolInvocation): Promise<ToolInvocationResult> {
    const started = Date.now()
    try {
      const url = `${this.baseUrl}/v1/tools/${encodeURIComponent(call.toolId)}/invoke`
      const body = JSON.stringify({
        arguments: isRecord(call.input) ? call.input : {},
        ...(call.idempotencyKey !== undefined && { call_id: call.idempotencyKey }),
        ...(call.ownerId !== undefined && { owner: call.ownerId }),
        ...(call.botId !== undefined && { bot_id: call.botId }),
        execution_id: call.executionId,
        ...(call.groupId !== undefined && { group_id: call.groupId }),
        ...(call.toolCallId !== undefined && { tool_call_id: call.toolCallId }),
        ...(call.correlationId !== undefined && { correlation_id: call.correlationId }),
        agent_id: `nora:${call.executionId}`,
      })
      const signedHeaders = this.signatureHeaders('POST', url, body, {
        owner: call.ownerId,
        executionId: call.executionId,
        botId: call.botId ?? '',
        groupId: call.groupId ?? '',
      })
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          ...(call.ownerId !== undefined && { 'x-storm-user': call.ownerId }),
          ...signedHeaders,
        },
        body,
        signal: call.signal ?? AbortSignal.timeout(this.timeoutMs),
      })
      const payload: unknown = await response.json().catch(() => null)
      const record = isRecord(payload) && isRecord(payload['record']) ? payload['record'] : null
      if (record === null) {
        return {
          ok: false,
          error: { category: 'tool_error', code: 'NORA_TOOL_INVALID_RESPONSE', message: `tool invoke returned status ${response.status}` },
          durationMs: Date.now() - started,
        }
      }
      const status = record['status']
      const denied = status === 'permission_denied' || status === 'blocked'
      if (status === 'ok') {
        return { ok: true, output: record['output'], durationMs: Date.now() - started }
      }
      return {
        ok: false,
        ...(denied && { output: record['output'] }),
        error: {
          category: denied ? 'tool_permission' : 'tool_error',
          code: typeof record['error_code'] === 'string' ? record['error_code'] : 'NORA_TOOL_FAILED',
          message: typeof record['error'] === 'string' && record['error'].length > 0 ? record['error'] : `tool ended with status ${String(status)}`,
        },
        durationMs: Date.now() - started,
      }
    } catch (error) {
      return {
        ok: false,
        error: { category: 'tool_error', code: 'NORA_TOOL_FAILED', message: error instanceof Error ? error.message : String(error) },
        durationMs: Date.now() - started,
      }
    }
  }

  normalizeError(error: unknown, _executionId?: ExecutionId, _correlationId?: CorrelationId): NoraError {
    if (error instanceof NoraError) return error
    return new NoraError({
      category: 'tool_error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
