/**
 * Bot evaluation service (Phase C §3.7). Evaluation records contain only
 * measured execution facts (tokens, duration, tool calls, retries, outcome
 * and measured output presence); there are no invented quality scores.
 * Records are idempotent per (owner, bot, execution, rubric).
 */

import { redactSecrets } from '../../domain/intelligence/content-policy.js'
import type { BotId, EvaluationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type {
  BotEvaluationAggregate,
  BotEvaluationRecord,
  BotExecutionMetrics,
  FailureCategory,
} from '../../domain/intelligence/bot-evaluation.js'
import {
  aggregateBotEvaluations,
  createBotEvaluationRecord,
} from '../../domain/intelligence/bot-evaluation.js'
import type { BotIntelligenceStore, SaveEvaluationResult } from '../../engine/contracts/bot-intelligence-store.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'

export interface BotEvaluationServiceDeps {
  readonly store: BotIntelligenceStore
  readonly engine?: NoraEngine
  readonly now?: () => string
}

export interface RecordBotEvaluationInput {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId: ExecutionId
  readonly outcome: 'completed' | 'failed'
  readonly taskSummary: string
  readonly planSource: BotEvaluationRecord['planSource']
  readonly modelId?: string
  readonly failureCategory?: FailureCategory
  readonly metrics: Partial<BotExecutionMetrics>
}

export class NoraEvaluationService {
  private readonly store: BotIntelligenceStore
  private readonly engine?: NoraEngine
  private readonly now: () => string

  constructor(deps: BotEvaluationServiceDeps) {
    this.store = deps.store
    this.engine = deps.engine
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

  async record(input: RecordBotEvaluationInput): Promise<SaveEvaluationResult> {
    const existing = await this.store.findEvaluationByExecution(input.ownerId, input.botId, input.executionId)
    if (existing !== null) return { evaluation: existing, created: false }
    const record = createBotEvaluationRecord({
      ownerId: input.ownerId,
      botId: input.botId,
      executionId: input.executionId,
      outcome: input.outcome,
      taskSummary: redactSecrets(input.taskSummary, 500),
      planSource: input.planSource,
      ...(input.modelId !== undefined && { modelId: input.modelId }),
      ...(input.failureCategory !== undefined && { failureCategory: input.failureCategory }),
      metrics: input.metrics,
      now: this.now(),
    })
    const saved = await this.store.saveEvaluation(record)
    if (saved.created) {
      this.publish('bot_intelligence.evaluation.recorded', input.ownerId, {
        botId: input.botId,
        evaluationId: saved.evaluation.evaluationId,
        detail: `execution ${input.executionId} outcome ${input.outcome}`,
      })
    }
    return saved
  }

  async get(evaluationId: EvaluationId, ownerId: OwnerId): Promise<BotEvaluationRecord | null> {
    return this.store.getEvaluation(evaluationId, ownerId)
  }

  async list(
    ownerId: OwnerId,
    filter: { readonly botId?: BotId; readonly limit?: number } = {},
  ): Promise<readonly BotEvaluationRecord[]> {
    return this.store.listEvaluations(ownerId, filter)
  }

  async aggregate(ownerId: OwnerId, botId: BotId): Promise<BotEvaluationAggregate> {
    const records = await this.store.listEvaluations(ownerId, { botId, limit: 500 })
    return aggregateBotEvaluations(ownerId, botId, records)
  }
}
