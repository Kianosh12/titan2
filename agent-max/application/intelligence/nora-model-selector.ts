/**
 * Task-adaptive model selection (Phase C §3.3). Pure, deterministic
 * precedence over explicit bot/profile model preferences, filtered by
 * provider availability, context size, latency budget and capability
 * constraints. It never changes agent/provider permissions; it only orders
 * the candidate list the runtime already permits.
 */

import type { BotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'

export type ModelSelectionReason =
  | 'agent_preferred'
  | 'profile_preferred'
  | 'agent_fallback'
  | 'profile_fallback'
  | 'provider_default'
  | 'preferred_models_unavailable'

export interface ModelConstraint {
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
  readonly maxLatencyMs?: number
  readonly supportsReasoning?: boolean
}

export interface ModelSelectionTask {
  readonly inputTokensEstimate?: number
  readonly latencyBudgetMs?: number
  readonly requiresReasoning?: boolean
  readonly maxOutputTokens?: number
}

export interface ModelSelectionInput {
  readonly profile: BotIntelligenceProfile | null
  readonly agentPreferences?: {
    readonly preferredModelId?: string
    readonly fallbackModelIds?: readonly string[]
  }
  /** Models the configured provider advertises; absent means "do not filter". */
  readonly availableModels?: readonly string[]
  readonly constraints?: Readonly<Record<string, ModelConstraint>>
  readonly task?: ModelSelectionTask
  readonly providerDefaultModel?: string
}

export interface RejectedModel {
  readonly modelId: string
  readonly reason: 'not_available' | 'context_limit' | 'output_limit' | 'latency_budget' | 'reasoning_unavailable'
}

export interface ModelSelectionResult {
  readonly candidates: readonly (string | undefined)[]
  readonly selectedModelId?: string
  readonly reason: ModelSelectionReason
  readonly rejected: readonly RejectedModel[]
}

interface Candidate {
  readonly modelId: string | undefined
  readonly reason: ModelSelectionReason
}

function rejectReason(
  modelId: string,
  constraint: ModelConstraint | undefined,
  available: readonly string[] | undefined,
  task: ModelSelectionTask | undefined,
): RejectedModel | null {
  if (available !== undefined && !available.includes(modelId)) return { modelId, reason: 'not_available' }
  if (constraint !== undefined && task !== undefined) {
    if (
      constraint.maxInputTokens !== undefined &&
      task.inputTokensEstimate !== undefined &&
      task.inputTokensEstimate > constraint.maxInputTokens
    ) {
      return { modelId, reason: 'context_limit' }
    }
    if (
      constraint.maxOutputTokens !== undefined &&
      task.maxOutputTokens !== undefined &&
      task.maxOutputTokens > constraint.maxOutputTokens
    ) {
      return { modelId, reason: 'output_limit' }
    }
    if (
      constraint.maxLatencyMs !== undefined &&
      task.latencyBudgetMs !== undefined &&
      constraint.maxLatencyMs > task.latencyBudgetMs
    ) {
      return { modelId, reason: 'latency_budget' }
    }
    if (task.requiresReasoning === true && constraint.supportsReasoning === false) {
      return { modelId, reason: 'reasoning_unavailable' }
    }
  }
  return null
}

export function selectBotModel(input: ModelSelectionInput): ModelSelectionResult {
  const ordered: Candidate[] = []
  const seen = new Set<string>()
  const push = (modelId: string | undefined, reason: ModelSelectionReason): void => {
    if (modelId === undefined || modelId.trim().length === 0) return
    if (seen.has(modelId)) return
    seen.add(modelId)
    ordered.push({ modelId, reason })
  }
  push(input.agentPreferences?.preferredModelId, 'agent_preferred')
  push(input.profile?.modelPreferences.preferredModelId, 'profile_preferred')
  for (const modelId of input.agentPreferences?.fallbackModelIds ?? []) push(modelId, 'agent_fallback')
  for (const modelId of input.profile?.modelPreferences.fallbackModelIds ?? []) push(modelId, 'profile_fallback')
  push(input.providerDefaultModel, 'provider_default')

  const rejected: RejectedModel[] = []
  const surviving: Candidate[] = []
  for (const candidate of ordered) {
    const modelId = candidate.modelId as string
    const rejection = rejectReason(modelId, input.constraints?.[modelId], input.availableModels, input.task)
    if (rejection !== null) rejected.push(rejection)
    else surviving.push(candidate)
  }

  const preferredRejected = rejected.some((item) => item.reason !== 'not_available' || input.availableModels !== undefined)
  if (surviving.length > 0) {
    const picked = surviving[0] as Candidate
    const isPreferred = picked.reason === 'agent_preferred' || picked.reason === 'profile_preferred' ||
      picked.reason === 'agent_fallback' || picked.reason === 'profile_fallback'
    const reason: ModelSelectionReason = isPreferred
      ? picked.reason
      : preferredRejected && ordered.length > 0
        ? 'preferred_models_unavailable'
        : 'provider_default'
    return {
      candidates: [picked.modelId, ...surviving.slice(1).map((item) => item.modelId)],
      ...(picked.modelId !== undefined && { selectedModelId: picked.modelId }),
      reason,
      rejected,
    }
  }

  return {
    candidates: [undefined],
    reason: ordered.length > 0 ? 'preferred_models_unavailable' : 'provider_default',
    rejected,
  }
}
