/**
 * Adapter from the existing ModelProvider contract to Nora's narrow
 * StructuredReasoner abstraction. It creates fresh correlation identity
 * per reasoning call and never records a separate execution lifecycle:
 * the reasoner is a supporting model call, not an execution engine.
 */

import { AgentIdOf, ExecutionIdOf } from '../../domain/identifiers.js'
import type { ModelProvider } from '../contracts/model-provider.js'
import type {
  StructuredReasoner,
  StructuredReasoningRequest,
  StructuredReasoningResponse,
} from '../contracts/structured-reasoner.js'

export class ModelProviderStructuredReasoner implements StructuredReasoner {
  readonly providerId: string
  private readonly provider: ModelProvider
  private readonly defaultModelId?: string

  constructor(provider: ModelProvider, options: { readonly defaultModelId?: string } = {}) {
    this.provider = provider
    this.providerId = provider.providerId
    this.defaultModelId = options.defaultModelId
  }

  isAvailable(): boolean {
    return true
  }

  async generate(request: StructuredReasoningRequest): Promise<StructuredReasoningResponse> {
    const result = await this.provider.invoke({
      executionId: ExecutionIdOf.create(),
      agentId: AgentIdOf.create(),
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.prompt },
      ],
      temperature: 0,
      ...(request.modelId !== undefined
        ? { modelId: request.modelId }
        : this.defaultModelId !== undefined
          ? { modelId: this.defaultModelId }
          : {}),
      ...(request.maxTokens !== undefined && { maxTokens: request.maxTokens }),
      ...(request.timeoutMs !== undefined && { timeoutMs: request.timeoutMs }),
    })
    return {
      text: result.content,
      modelId: result.modelId,
      usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
    }
  }
}
