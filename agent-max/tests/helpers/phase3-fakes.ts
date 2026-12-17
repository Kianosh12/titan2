/**
 * Phase 3 test doubles (tests only — never imported by shipped code).
 * They implement the real ModelProvider / ToolProvider contracts and
 * normalize errors through the same production helper.
 */

import { NoraError } from '../../domain/errors.js'
import type {
  ModelInvocationRequest,
  ModelInvocationResult,
  ModelProvider,
} from '../../engine/contracts/model-provider.js'
import { normalizeProviderError } from '../../engine/contracts/model-provider.js'
import type {
  ToolDescriptor,
  ToolInvocation,
  ToolInvocationResult,
  ToolProvider,
} from '../../engine/contracts/tool-provider.js'

type QueueEntry =
  | { readonly kind: 'text'; readonly content: string; readonly modelId?: string }
  | { readonly kind: 'tool_calls'; readonly calls: readonly { readonly toolId: string; readonly arguments: unknown }[] }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'hang' }

export class QueuedModelProvider implements ModelProvider {
  readonly providerId: string
  readonly calls: ModelInvocationRequest[] = []
  private readonly queue: QueueEntry[] = []
  private readonly defaultModelId: string

  constructor(providerId = 'test-model', defaultModelId = 'test-model-1') {
    this.providerId = providerId
    this.defaultModelId = defaultModelId
  }

  nextText(content: string, modelId?: string): this {
    this.queue.push({ kind: 'text', content, ...(modelId !== undefined && { modelId }) })
    return this
  }

  nextToolCalls(calls: readonly { readonly toolId: string; readonly arguments: unknown }[]): this {
    this.queue.push({ kind: 'tool_calls', calls })
    return this
  }

  nextError(error: unknown): this {
    this.queue.push({ kind: 'error', error })
    return this
  }

  nextHang(): this {
    this.queue.push({ kind: 'hang' })
    return this
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    this.calls.push(request)
    if (request.signal?.aborted === true) {
      throw new NoraError({ category: 'cancellation', message: 'aborted before invoke', executionId: request.executionId })
    }
    const entry = this.queue.shift() ?? { kind: 'text' as const, content: 'ok' }
    const base = {
      modelId: request.modelId ?? this.defaultModelId,
      usage: { inputTokens: 11, outputTokens: 7 },
      durationMs: 1,
    }
    if (entry.kind === 'error') throw entry.error
    if (entry.kind === 'hang') {
      return new Promise<ModelInvocationResult>((_resolve, reject) => {
        const onAbort = (): void => {
          reject(new NoraError({ category: 'cancellation', message: 'aborted during invoke', executionId: request.executionId }))
        }
        if (request.signal?.aborted === true) onAbort()
        else request.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    if (entry.kind === 'tool_calls') {
      return {
        ...base,
        content: '',
        finishReason: 'tool_calls',
        toolCalls: entry.calls,
      }
    }
    return {
      ...base,
      ...(entry.modelId !== undefined && { modelId: entry.modelId }),
      content: entry.content,
      finishReason: 'stop',
    }
  }

  normalizeError(error: unknown, executionId?: Parameters<ModelProvider['normalizeError']>[1]): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

export interface Phase3ToolSpec {
  readonly descriptor: ToolDescriptor
  readonly result?: unknown
  readonly failure?: unknown
  readonly hang?: boolean
}

export class Phase3ToolProvider implements ToolProvider {
  readonly providerId = 'test-tools'
  readonly invoked: ToolInvocation[] = []
  private readonly specs: readonly Phase3ToolSpec[]

  constructor(specs: readonly Phase3ToolSpec[] = []) {
    this.specs = specs
  }

  listTools(): readonly ToolDescriptor[] {
    return this.specs.map((spec) => spec.descriptor)
  }

  async invoke(call: ToolInvocation): Promise<ToolInvocationResult> {
    this.invoked.push(call)
    const spec = this.specs.find((candidate) => candidate.descriptor.toolId === call.toolId)
    if (spec === undefined) {
      return {
        ok: false,
        durationMs: 0,
        error: { category: 'tool_error', code: 'NORA_TOOL_FAILED', message: `unknown tool ${call.toolId}` },
      }
    }
    if (spec.hang === true) {
      return new Promise<ToolInvocationResult>((_resolve, reject) => {
        const onAbort = (): void => reject(new Error('tool aborted'))
        if (call.signal?.aborted === true) onAbort()
        else call.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    if (spec.failure !== undefined) throw spec.failure
    return { ok: true, output: spec.result ?? { echo: call.input }, durationMs: 1 }
  }

  normalizeError(error: unknown, executionId?: Parameters<ToolProvider['normalizeError']>[1]): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

export function makeToolDescriptor(
  toolId: string,
  overrides?: Partial<ToolDescriptor>,
): ToolDescriptor {
  return {
    toolId,
    name: toolId,
    description: `${toolId} test tool`,
    inputSchema: {
      type: 'object',
      properties: { q: { type: 'string' } },
      required: ['q'],
    },
    ...overrides,
  }
}
