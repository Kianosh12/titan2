/**
 * Model provider contract (spec 5.6). Providers plug into the engine
 * through this boundary; credentials live in infrastructure, never in
 * the contract itself.
 */

import type { AgentId, CorrelationId, ExecutionId } from '../../domain/identifiers.js'
import type { ReasoningEffort } from '../../domain/agents/agent-definition.js'
import { NoraError } from '../../domain/errors.js'

export interface ModelMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool'
  readonly content: string
  /** Tool calls requested by an assistant message (native tool-calling protocol). */
  readonly toolCalls?: readonly ModelToolCall[]
  /** Provider-assigned tool call id answered by a tool message. */
  readonly toolCallId?: string
  /** Tool id/name the tool message is a result for. */
  readonly toolName?: string
}

export interface ModelToolDescriptor {
  readonly toolId: string
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

export interface ModelToolCall {
  readonly id?: string
  readonly toolId: string
  readonly arguments: unknown
  /**
   * True when the call was already executed through a Nora-owned boundary
   * (e.g. the FreePi CLI called Nora's MCP tool endpoint during its turn).
   * The runtime records the result and never executes such a call again.
   */
  readonly executed?: boolean
  /** Serialized tool result when `executed` is true. */
  readonly result?: string
  /** True when the executed tool call returned an error result. */
  readonly isError?: boolean
}

export interface ModelInvocationRequest {
  readonly executionId: ExecutionId
  readonly agentId: AgentId
  readonly correlationId?: CorrelationId
  readonly messages: readonly ModelMessage[]
  readonly modelId?: string
  readonly maxTokens?: number
  readonly temperature?: number
  readonly reasoningEffort?: ReasoningEffort
  readonly tools?: readonly ModelToolDescriptor[]
  readonly timeoutMs?: number
  /** Aborted when the execution is cancelled. */
  readonly signal?: AbortSignal
}

export interface ModelUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface ModelInvocationResult {
  readonly content: string
  readonly modelId: string
  readonly usage: ModelUsage
  readonly durationMs: number
  readonly finishReason: 'stop' | 'length' | 'cancelled' | 'tool_calls'
  readonly toolCalls?: readonly ModelToolCall[]
}

/**
 * A model provider must invoke a real model (or a test double only inside
 * tests), normalize its failures into NoraError, and enforce its own
 * timeouts — the engine treats provider latency as unbounded otherwise.
 */
export interface ModelProvider {
  readonly providerId: string
  invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult>
  /** Normalizes any thrown provider failure into a NoraError. */
  normalizeError(error: unknown, executionId?: ExecutionId): NoraError
}

/** Wraps an unknown provider failure with the normalized-error contract. */
export function normalizeProviderError(providerId: string, error: unknown, executionId?: ExecutionId): NoraError {
  if (error instanceof NoraError) {
    return new NoraError({
      category: error.category,
      message: `[${providerId}] ${error.message}`,
      retryability: error.retryability,
      ...(executionId !== undefined && { executionId }),
      cause: error,
    })
  }
  const raw = error instanceof Error ? error.message : String(error)
  return new NoraError({
    category: 'provider_error',
    message: `[${providerId}] ${raw || 'provider failed without a message'}`,
    ...(executionId !== undefined && { executionId }),
    cause: error,
  })
}
