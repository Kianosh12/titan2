/**
 * NoraBotIntelligenceService (Phase C): application facade and adapter for
 * the runtime's Bot Intelligence port. It resolves the bot's versioned
 * profile, routes planning/model selection through it, records evaluation
 * evidence from real executions and proposes (never auto-applies) profile
 * improvements. All work runs inside the existing NoraEngine execution
 * lifecycle; nothing here starts a parallel engine or execution.
 */

import { redactSecrets } from '../../domain/intelligence/content-policy.js'
import type { BotId, OwnerId } from '../../domain/identifiers.js'
import { defaultBotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotImprovementProposal } from '../../domain/intelligence/bot-evaluation.js'
import type { BotIntelligenceStore } from '../../engine/contracts/bot-intelligence-store.js'
import type {
  RuntimeBotContextInput,
  RuntimeBotContextSnapshot,
  RuntimeBotIntelligencePort,
  RuntimeBotModelSelection,
  RuntimeBotModelSelectionInput,
  RuntimeBotOutcomeObservation,
  RuntimeBotPlanDecision,
  RuntimeBotPlanInput,
} from '../../engine/contracts/bot-intelligence-runtime.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { BotContextInput, BotIntelligenceContext, NoraBotIntelligenceContextService, RememberBotMemoryInput, RememberBotMemoryResult } from './nora-bot-intelligence-context.js'
import type { NoraBotImprovementService } from './nora-bot-improvement-service.js'
import type { BotIntelligenceProfilePatch } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { NoraBotIntelligenceProfileService } from './nora-bot-intelligence-profile-service.js'
import type { NoraEvaluationService } from './nora-evaluation-service.js'
import type { NoraModelPlanner } from './nora-model-planner.js'
import { selectBotModel, type ModelConstraint } from './nora-model-selector.js'

export interface BotIntelligenceServiceDeps {
  readonly store: BotIntelligenceStore
  readonly profiles: NoraBotIntelligenceProfileService
  readonly planner: NoraModelPlanner
  readonly evaluation: NoraEvaluationService
  readonly improvements: NoraBotImprovementService
  readonly context: NoraBotIntelligenceContextService
  readonly engine?: NoraEngine
  readonly availableModels?: readonly string[]
  readonly modelConstraints?: Readonly<Record<string, ModelConstraint>>
  readonly now?: () => string
}

export class NoraBotIntelligenceService implements RuntimeBotIntelligencePort {
  private readonly store: BotIntelligenceStore
  private readonly profiles: NoraBotIntelligenceProfileService
  private readonly planner: NoraModelPlanner
  private readonly evaluation: NoraEvaluationService
  private readonly improvements: NoraBotImprovementService
  private readonly context: NoraBotIntelligenceContextService
  private readonly engine?: NoraEngine
  private readonly availableModels?: readonly string[]
  private readonly modelConstraints?: Readonly<Record<string, ModelConstraint>>
  private readonly now: () => string

  constructor(deps: BotIntelligenceServiceDeps) {
    this.store = deps.store
    this.profiles = deps.profiles
    this.planner = deps.planner
    this.evaluation = deps.evaluation
    this.improvements = deps.improvements
    this.context = deps.context
    this.engine = deps.engine
    this.availableModels = deps.availableModels
    this.modelConstraints = deps.modelConstraints
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  private publish(type: string, ownerId: OwnerId, payload: Record<string, unknown>): void {
    if (this.engine === undefined) return
    ;(this.engine.publishDomainEvent as (type: string, context: { ownerId: OwnerId }, payload: unknown) => unknown)(
      type,
      { ownerId },
      payload,
    )
  }

  async resolveProfile(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile | null> {
    return this.profiles.getLatest(ownerId, botId)
  }

  private async profileOrDefault(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile> {
    const existing = await this.profiles.getLatest(ownerId, botId).catch(() => null)
    if (existing !== null) return existing
    return defaultBotIntelligenceProfile({ ownerId, botId, now: this.now() })
  }

  async ensureProfile(ownerId: OwnerId, botId: BotId, patch?: BotIntelligenceProfilePatch): Promise<BotIntelligenceProfile> {
    const existing = await this.profiles.getLatest(ownerId, botId)
    if (existing !== null) return existing
    return this.profiles.create(ownerId, botId, patch)
  }

  async plan(input: RuntimeBotPlanInput): Promise<RuntimeBotPlanDecision> {
    if (input.botId === undefined) {
      return { analysis: input.deterministic, source: 'deterministic' }
    }
    const profile = await this.profileOrDefault(input.ownerId, input.botId)
    const result = await this.planner.plan({
      ownerId: input.ownerId,
      botId: input.botId,
      profile,
      message: input.message,
      permittedTools: input.permittedTools,
      deterministic: input.deterministic,
      ...(input.recalledLessons !== undefined && { recalledLessons: input.recalledLessons }),
    })
    return {
      analysis: result.analysis,
      source: result.source,
      ...(result.modelId !== undefined && { modelId: result.modelId }),
      ...(result.rationale !== undefined && { rationale: result.rationale }),
      ...(result.fallbackReason !== undefined && { fallbackReason: result.fallbackReason }),
    }
  }

  async selectModel(input: RuntimeBotModelSelectionInput): Promise<RuntimeBotModelSelection | null> {
    const profile =
      input.botId !== undefined ? await this.profileOrDefault(input.ownerId, input.botId) : null
    const selection = selectBotModel({
      profile,
      ...(input.agentModelPreferences !== undefined && { agentPreferences: input.agentModelPreferences }),
      ...(this.availableModels !== undefined && { availableModels: this.availableModels }),
      ...(this.modelConstraints !== undefined && { constraints: this.modelConstraints }),
      task: { inputTokensEstimate: Math.ceil(input.taskSummary.length / 4) },
    })
    if (input.botId !== undefined) {
      this.publish('model.selected', input.ownerId, {
        botId: input.botId,
        ...(selection.selectedModelId !== undefined && { modelId: selection.selectedModelId }),
        reason: selection.reason,
      })
    }
    return {
      candidates: selection.candidates,
      ...(selection.selectedModelId !== undefined && { selectedModelId: selection.selectedModelId }),
      reason: selection.reason,
    }
  }

  async observeOutcome(input: RuntimeBotOutcomeObservation): Promise<void> {
    await this.evaluation.record({
      ownerId: input.ownerId,
      botId: input.botId,
      executionId: input.executionId,
      outcome: input.outcome,
      taskSummary: redactSecrets(input.taskSummary.length > 0 ? input.taskSummary : 'untitled task', 500),
      planSource: input.planSource,
      ...(input.modelId !== undefined && { modelId: input.modelId }),
      ...(input.failureCategory !== undefined && { failureCategory: input.failureCategory }),
      metrics: input.metrics,
    })
    try {
      await this.improvements.propose(input.ownerId, input.botId)
    } catch {
      // Improvement analysis must never affect the execution outcome.
    }
  }

  async assess(ownerId: OwnerId, botId: BotId): Promise<BotImprovementProposal | null> {
    return this.improvements.propose(ownerId, botId)
  }

  async retrieveContext(input: BotContextInput): Promise<BotIntelligenceContext> {
    return this.context.retrieve(input)
  }

  async retrieveBotContext(input: RuntimeBotContextInput): Promise<RuntimeBotContextSnapshot> {
    const profile = await this.profileOrDefault(input.ownerId, input.botId)
    const result = await this.context.retrieve({
      ownerId: input.ownerId,
      botId: input.botId,
      query: input.query,
      profile,
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
      ...(input.allowedSkillRefs !== undefined && { allowedSkillRefs: input.allowedSkillRefs }),
    })
    return {
      memories: result.memories.map((memory) => ({
        scope: memory.scope,
        content: memory.content,
        importance: memory.importance,
      })),
      skills: result.skills.map((skill) => ({
        name: skill.skill.name,
        instructions: skill.skill.instructions,
        reason: skill.reason,
      })),
      lessons: result.lessons,
    }
  }

  async remember(input: RememberBotMemoryInput): Promise<RememberBotMemoryResult> {
    return this.context.remember(input)
  }

  async recordEvaluationForExecution(ownerId: OwnerId, botId: BotId, executionId: Parameters<NoraEvaluationService['record']>[0]['executionId']): Promise<boolean> {
    const existing = await this.store.findEvaluationByExecution(ownerId, botId, executionId)
    return existing !== null
  }

  async profileHistory(ownerId: OwnerId, botId: BotId): Promise<readonly BotIntelligenceProfile[]> {
    return this.store.listProfileVersions(ownerId, botId)
  }

  async updateProfile(
    ownerId: OwnerId,
    botId: BotId,
    patch: BotIntelligenceProfilePatch,
    options?: { readonly expectedVersion?: number },
  ): Promise<BotIntelligenceProfile> {
    return this.profiles.update(ownerId, botId, patch, options)
  }

  async rollbackProfile(ownerId: OwnerId, botId: BotId, targetVersion: number): Promise<BotIntelligenceProfile> {
    return this.improvements.rollback(ownerId, botId, targetVersion)
  }
}
