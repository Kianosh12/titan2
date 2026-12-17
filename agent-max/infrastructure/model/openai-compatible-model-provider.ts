/**
 * Nora-owned adapter for an OpenAI-compatible chat-completions gateway
 * (AMX-P3-001 §3). It is a thin transport client — never a second model
 * gateway: hosts point `baseUrl` at the existing Storm gateway/FreePi
 * endpoint or a provider's OpenAI-compatible API.
 *
 * Credentials live only in this adapter's options (injected by the host)
 * and are never written into requests beyond the Authorization header,
 * logs, events or error messages. Failures are normalized into NoraError
 * with a specific code and retryability.
 */

import { NoraError } from '../../domain/errors.js'
import type {
  ModelInvocationRequest,
  ModelInvocationResult,
  ModelProvider,
  ModelToolCall,
} from '../../engine/contracts/model-provider.js'
import { normalizeProviderError } from '../../engine/contracts/model-provider.js'
import type { ExecutionId } from '../../domain/identifiers.js'

export interface OpenAiCompatibleProviderOptions {
  readonly providerId?: string
  /** Base URL ending before `/chat/completions`, e.g. `https://gateway.example/v1`. */
  readonly baseUrl: string
  readonly apiKey?: string
  readonly defaultModelId: string
  readonly headers?: Readonly<Record<string, string>>
  /** Optional per-request headers (e.g. a session pin computed from the request). */
  readonly requestHeaders?: (request: ModelInvocationRequest) => Readonly<Record<string, string>>
  readonly defaultTimeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

interface ChatCompletionChoiceMessage {
  readonly content?: unknown
  readonly tool_calls?: unknown
}

interface ChatCompletionResponse {
  readonly model?: unknown
  readonly choices?: unknown
  readonly usage?: { readonly prompt_tokens?: unknown; readonly completion_tokens?: unknown }
}

const MAX_ERROR_BODY_CHARS = 500

function providerError(
  providerId: string,
  executionId: ExecutionId | undefined,
  code: string,
  message: string,
  retryability?: 'retryable' | 'not_retryable' | 'retry_with_new_config',
): NoraError {
  return new NoraError({
    category: 'provider_error',
    message: `[${providerId}] ${code}: ${message}`,
    ...(executionId !== undefined && { executionId }),
    ...(retryability !== undefined && { retryability }),
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class OpenAiCompatibleModelProvider implements ModelProvider {
  readonly providerId: string
  private readonly baseUrl: string
  private readonly apiKey?: string
  private readonly defaultModelId: string
  private readonly headers: Readonly<Record<string, string>>
  private readonly requestHeaders?: (request: ModelInvocationRequest) => Readonly<Record<string, string>>
  private readonly defaultTimeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: OpenAiCompatibleProviderOptions) {
    if (typeof options.baseUrl !== 'string' || options.baseUrl.trim().length === 0) {
      throw new NoraError({ category: 'configuration', message: 'model provider baseUrl must be a non-empty string' })
    }
    if (typeof options.defaultModelId !== 'string' || options.defaultModelId.trim().length === 0) {
      throw new NoraError({ category: 'configuration', message: 'model provider defaultModelId must be a non-empty string' })
    }
    this.providerId = options.providerId ?? 'openai-compatible'
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.defaultModelId = options.defaultModelId
    this.headers = options.headers ?? {}
    this.requestHeaders = options.requestHeaders
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  normalizeError(error: unknown, executionId?: ExecutionId): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }

  private buildBody(request: ModelInvocationRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.modelId ?? this.defaultModelId,
      messages: request.messages.map((message) => {
        if (message.role === 'tool') {
          return {
            role: 'tool',
            content: message.content,
            ...(message.toolCallId !== undefined && { tool_call_id: message.toolCallId }),
            ...(message.toolName !== undefined && { name: message.toolName }),
          }
        }
        if (message.role === 'assistant' && message.toolCalls !== undefined && message.toolCalls.length > 0) {
          return {
            role: 'assistant',
            content: message.content,
            tool_calls: message.toolCalls.map((call, index) => ({
              id: call.id ?? `call_${index + 1}`,
              type: 'function',
              function: { name: call.toolId, arguments: JSON.stringify(call.arguments ?? {}) },
            })),
          }
        }
        return { role: message.role, content: message.content }
      }),
    }
    if (request.maxTokens !== undefined) body['max_tokens'] = request.maxTokens
    if (request.temperature !== undefined) body['temperature'] = request.temperature
    if (request.reasoningEffort !== undefined) body['reasoning_effort'] = request.reasoningEffort
    if (request.tools !== undefined && request.tools.length > 0) {
      body['tools'] = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.toolId,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }))
    }
    return body
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    const started = Date.now()
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs
    const controller = new AbortController()
    let timedOut = false
    let cancelled = false
    const onExternalAbort = (): void => {
      cancelled = true
      controller.abort()
    }
    if (request.signal !== undefined) {
      if (request.signal.aborted) {
        throw new NoraError({
          category: 'cancellation',
          message: `[${this.providerId}] request was cancelled before dispatch`,
          executionId: request.executionId,
        })
      }
      request.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(this.apiKey !== undefined && this.apiKey.length > 0 && { authorization: `Bearer ${this.apiKey}` }),
          ...this.headers,
          ...(this.requestHeaders?.(request) ?? {}),
        },
        body: JSON.stringify(this.buildBody(request)),
        signal: controller.signal,
      })

      if (!response.ok) {
        const text = await response.text().catch(() => '')
        const safeText = text.slice(0, MAX_ERROR_BODY_CHARS)
        if (response.status === 408 || response.status === 504) {
          throw new NoraError({
            category: 'timeout',
            message: `[${this.providerId}] gateway timeout (${response.status})`,
            executionId: request.executionId,
          })
        }
        if (response.status === 429) {
          throw providerError(this.providerId, request.executionId, 'rate_limited', `HTTP 429 ${safeText}`, 'retryable')
        }
        if (response.status === 401 || response.status === 403) {
          throw providerError(this.providerId, request.executionId, 'auth_failed', `HTTP ${response.status}`, 'not_retryable')
        }
        if (response.status === 404) {
          throw providerError(this.providerId, request.executionId, 'model_unavailable', `HTTP 404 ${safeText}`, 'retry_with_new_config')
        }
        if (response.status >= 500) {
          throw providerError(this.providerId, request.executionId, 'upstream_error', `HTTP ${response.status} ${safeText}`, 'retryable')
        }
        throw providerError(this.providerId, request.executionId, 'request_failed', `HTTP ${response.status} ${safeText}`, 'not_retryable')
      }

      let parsed: unknown
      try {
        parsed = await response.json()
      } catch (error) {
        throw providerError(this.providerId, request.executionId, 'malformed_response', `response body is not JSON: ${(error as Error).message}`, 'retryable')
      }
      if (!isRecord(parsed)) {
        throw providerError(this.providerId, request.executionId, 'malformed_response', 'response body is not an object', 'retryable')
      }
      const body = parsed as ChatCompletionResponse
      const choices = body.choices
      if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) {
        throw providerError(this.providerId, request.executionId, 'malformed_response', 'response has no choices', 'retryable')
      }
      const message = (choices[0] as Record<string, unknown>)['message'] as ChatCompletionChoiceMessage | undefined
      if (!isRecord(message)) {
        throw providerError(this.providerId, request.executionId, 'malformed_response', 'response choice has no message', 'retryable')
      }

      const toolCalls = this.parseToolCalls(message.tool_calls, request.executionId)
      const content = typeof message.content === 'string' ? message.content : ''
      if (toolCalls.length === 0 && typeof message.content !== 'string') {
        throw providerError(this.providerId, request.executionId, 'malformed_response', 'assistant message has no string content', 'retryable')
      }

      const usage = isRecord(body.usage)
        ? {
            inputTokens: typeof body.usage.prompt_tokens === 'number' ? body.usage.prompt_tokens : 0,
            outputTokens: typeof body.usage.completion_tokens === 'number' ? body.usage.completion_tokens : 0,
          }
        : { inputTokens: 0, outputTokens: 0 }
      const rawFinish = (choices[0] as Record<string, unknown>)['finish_reason']
      const finishReason: ModelInvocationResult['finishReason'] =
        toolCalls.length > 0 ? 'tool_calls' : rawFinish === 'length' ? 'length' : 'stop'

      return {
        content,
        modelId: typeof body.model === 'string' && body.model.length > 0 ? body.model : (request.modelId ?? this.defaultModelId),
        usage,
        durationMs: Date.now() - started,
        finishReason,
        ...(toolCalls.length > 0 && { toolCalls }),
      }
    } catch (error) {
      if (timedOut) {
        throw new NoraError({
          category: 'timeout',
          message: `[${this.providerId}] model invocation exceeded ${timeoutMs}ms`,
          executionId: request.executionId,
        })
      }
      if (cancelled || (request.signal?.aborted === true && error instanceof Error && error.name === 'AbortError')) {
        throw new NoraError({
          category: 'cancellation',
          message: `[${this.providerId}] model invocation was cancelled`,
          executionId: request.executionId,
        })
      }
      if (error instanceof NoraError) throw error
      if (error instanceof Error && error.name === 'AbortError') {
        throw new NoraError({
          category: 'timeout',
          message: `[${this.providerId}] model invocation was aborted before completion`,
          executionId: request.executionId,
        })
      }
      throw this.normalizeError(error, request.executionId)
    } finally {
      clearTimeout(timer)
      if (request.signal !== undefined) request.signal.removeEventListener('abort', onExternalAbort)
    }
  }

  private parseToolCalls(raw: unknown, executionId: ExecutionId): readonly ModelToolCall[] {
    if (raw === undefined || raw === null) return []
    if (!Array.isArray(raw)) {
      throw providerError(this.providerId, executionId, 'malformed_response', 'tool_calls is not an array', 'retryable')
    }
    const calls: ModelToolCall[] = []
    for (const entry of raw) {
      if (!isRecord(entry) || !isRecord(entry['function'])) {
        throw providerError(this.providerId, executionId, 'malformed_response', 'tool call is malformed', 'retryable')
      }
      const fn = entry['function'] as Record<string, unknown>
      const name = fn['name']
      if (typeof name !== 'string' || name.length === 0) {
        throw providerError(this.providerId, executionId, 'malformed_response', 'tool call has no function name', 'retryable')
      }
      const rawArgs = fn['arguments']
      let args: unknown
      if (typeof rawArgs === 'string') {
        if (rawArgs.trim().length === 0) {
          args = {}
        } else {
          try {
            args = JSON.parse(rawArgs)
          } catch {
            throw providerError(this.providerId, executionId, 'malformed_response', `tool call "${name}" has invalid JSON arguments`, 'retryable')
          }
        }
      } else if (isRecord(rawArgs)) {
        args = rawArgs
      } else {
        throw providerError(this.providerId, executionId, 'malformed_response', `tool call "${name}" has no arguments`, 'retryable')
      }
      const rawId = entry['id']
      const id = typeof rawId === 'string' && rawId.length > 0 ? rawId : undefined
      const rawResult = entry['result']
      const result =
        typeof rawResult === 'string'
          ? rawResult
          : rawResult === undefined || rawResult === null
            ? undefined
            : JSON.stringify(rawResult)
      const isError = entry['is_error'] === true || entry['isError'] === true
      const executed = typeof entry['executed'] === 'boolean' ? entry['executed'] : undefined
      calls.push({
        ...(id !== undefined && { id }),
        toolId: name,
        arguments: args,
        ...(executed !== undefined && { executed }),
        ...(result !== undefined && { result }),
        ...(isError && { isError: true }),
      })
    }
    return calls
  }
}
