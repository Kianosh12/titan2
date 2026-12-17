/**
 * Nora-owned abstraction for structured model reasoning (Agent Factory
 * requirement analysis, model-driven planning). It wraps the existing
 * ModelProvider contract without exposing provider internals; callers get
 * raw text + model identity and must validate the structured payload
 * themselves. Missing/unavailable reasoners always have deterministic
 * fallbacks (or fail safely).
 */

import type { OwnerId } from '../../domain/identifiers.js'

export type StructuredReasoningPurpose = 'factory_requirements' | 'bot_planning' | 'improvement_proposal'

export interface StructuredReasoningRequest {
  readonly ownerId: OwnerId
  readonly purpose: StructuredReasoningPurpose
  readonly system: string
  readonly prompt: string
  readonly maxTokens?: number
  readonly timeoutMs?: number
  /** Never contains secrets; used only for provider telemetry/selection. */
  readonly modelId?: string
}

export interface StructuredReasoningResponse {
  readonly text: string
  readonly modelId: string
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number }
}

export interface StructuredReasoner {
  readonly providerId: string
  isAvailable(): boolean
  generate(request: StructuredReasoningRequest): Promise<StructuredReasoningResponse>
}
