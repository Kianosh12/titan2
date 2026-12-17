/**
 * Bot evaluation and controlled self-improvement domain (Phase C,
 * §§3.7–3.8). Evaluations store measured execution facts only (no
 * invented quality scores). Improvement proposals explicitly separate
 * observed evidence from inferred conclusions, and may only patch the
 * non-security preference fields of a Bot Intelligence Profile.
 */

import { EvaluationIdOf, ProposalIdOf, type BotId, type EvaluationId, type ExecutionId, type OwnerId, type ProposalId } from '../identifiers.js'
import { validationError } from '../errors.js'
import { assertSafeRecord, assertSafeText } from './content-policy.js'
import {
  IMPROVABLE_PROFILE_FIELDS,
  validateProfilePatch,
  type BotIntelligenceProfilePatch,
} from './bot-intelligence-profile.js'

export const BOT_EVALUATION_RUBRIC_VERSION = 1
export const FAILURE_CATEGORIES = [
  'none',
  'provider_error',
  'tool_error',
  'validation_error',
  'budget_exceeded',
  'timeout',
  'cancelled',
  'unknown',
] as const
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number]

export interface BotExecutionMetrics {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly durationMs: number
  readonly toolCalls: number
  readonly steps: number
  readonly retries: number
  readonly memoryEntries: number
  readonly skillRefs: readonly string[]
  readonly outputChars: number
}

export interface BotEvaluationRecord {
  readonly evaluationId: EvaluationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId: ExecutionId
  readonly rubricVersion: number
  readonly outcome: 'completed' | 'failed'
  readonly taskSummary: string
  readonly planSource: 'deterministic' | 'model_driven' | 'fallback' | 'explicit'
  readonly modelId?: string
  readonly failureCategory: FailureCategory
  readonly metrics: BotExecutionMetrics
  readonly createdAt: string
}

export function createBotEvaluationRecord(input: {
  readonly evaluationId?: EvaluationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId: ExecutionId
  readonly outcome: 'completed' | 'failed'
  readonly taskSummary: string
  readonly planSource: BotEvaluationRecord['planSource']
  readonly modelId?: string
  readonly failureCategory?: FailureCategory
  readonly metrics: Partial<BotExecutionMetrics>
  readonly now: string
}): BotEvaluationRecord {
  const taskSummary = input.taskSummary.slice(0, 500)
  assertSafeText(taskSummary, 'evaluation taskSummary')
  const failureCategory = input.failureCategory ?? (input.outcome === 'completed' ? 'none' : 'unknown')
  if (!FAILURE_CATEGORIES.includes(failureCategory)) {
    throw validationError(`bot evaluation: invalid failureCategory "${failureCategory}"`)
  }
  if (input.outcome === 'completed' && failureCategory !== 'none') {
    throw validationError('bot evaluation: completed outcome cannot carry a failure category')
  }
  if (input.outcome === 'failed' && failureCategory === 'none') {
    throw validationError('bot evaluation: failed outcome requires a failure category')
  }
  const number = (value: number | undefined): number =>
    value === undefined || !Number.isFinite(value) || value < 0 ? 0 : Math.round(value)
  const metrics: BotExecutionMetrics = {
    inputTokens: number(input.metrics.inputTokens),
    outputTokens: number(input.metrics.outputTokens),
    durationMs: number(input.metrics.durationMs),
    toolCalls: number(input.metrics.toolCalls),
    steps: number(input.metrics.steps),
    retries: number(input.metrics.retries),
    memoryEntries: number(input.metrics.memoryEntries),
    skillRefs: [...new Set(input.metrics.skillRefs ?? [])],
    outputChars: number(input.metrics.outputChars),
  }
  const record: BotEvaluationRecord = {
    evaluationId: input.evaluationId ?? EvaluationIdOf.create(),
    ownerId: input.ownerId,
    botId: input.botId,
    executionId: input.executionId,
    rubricVersion: BOT_EVALUATION_RUBRIC_VERSION,
    outcome: input.outcome,
    taskSummary,
    planSource: input.planSource,
    ...(input.modelId !== undefined && { modelId: input.modelId }),
    failureCategory,
    metrics,
    createdAt: input.now,
  }
  assertSafeRecord(record, 'bot evaluation')
  return record
}

export interface BotEvaluationAggregate {
  readonly botId: BotId
  readonly evaluationCount: number
  readonly successCount: number
  readonly failureCount: number
  readonly successRate: number
  readonly outputPresenceRate: number
  readonly avgInputTokens: number
  readonly avgOutputTokens: number
  readonly avgDurationMs: number
  readonly avgToolCalls: number
  readonly avgSteps: number
  readonly retryFrequency: number
  readonly avgMemoryEntries: number
  readonly failureCategories: Readonly<Record<string, number>>
  readonly skillEffectiveness: Readonly<Record<string, { readonly uses: number; readonly successes: number; readonly successRate: number }>>
  readonly planSources: Readonly<Record<string, number>>
  readonly rubricVersions: readonly number[]
  readonly firstEvaluatedAt?: string
  readonly lastEvaluatedAt?: string
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function aggregateBotEvaluations(ownerId: OwnerId, botId: BotId, records: readonly BotEvaluationRecord[]): BotEvaluationAggregate {
  const own = records.filter((record) => record.ownerId === ownerId && record.botId === botId)
  const count = own.length
  if (count === 0) {
    return {
      botId,
      evaluationCount: 0,
      successCount: 0,
      failureCount: 0,
      successRate: 0,
      outputPresenceRate: 0,
      avgInputTokens: 0,
      avgOutputTokens: 0,
      avgDurationMs: 0,
      avgToolCalls: 0,
      avgSteps: 0,
      retryFrequency: 0,
      avgMemoryEntries: 0,
      failureCategories: {},
      skillEffectiveness: {},
      planSources: {},
      rubricVersions: [],
    }
  }
  const successCount = own.filter((record) => record.outcome === 'completed').length
  const failureCategories: Record<string, number> = {}
  const planSources: Record<string, number> = {}
  const skillTotals: Record<string, { uses: number; successes: number }> = {}
  let tokensIn = 0
  let tokensOut = 0
  let duration = 0
  let toolCalls = 0
  let steps = 0
  let retries = 0
  let memoryEntries = 0
  let withOutput = 0
  for (const record of own) {
    tokensIn += record.metrics.inputTokens
    tokensOut += record.metrics.outputTokens
    duration += record.metrics.durationMs
    toolCalls += record.metrics.toolCalls
    steps += record.metrics.steps
    retries += record.metrics.retries
    memoryEntries += record.metrics.memoryEntries
    if (record.metrics.outputChars > 0) withOutput += 1
    failureCategories[record.failureCategory] = (failureCategories[record.failureCategory] ?? 0) + 1
    planSources[record.planSource] = (planSources[record.planSource] ?? 0) + 1
    for (const skill of record.metrics.skillRefs) {
      const entry = skillTotals[skill] ?? { uses: 0, successes: 0 }
      entry.uses += 1
      if (record.outcome === 'completed') entry.successes += 1
      skillTotals[skill] = entry
    }
  }
  const sortedTimes = own.map((record) => record.createdAt).sort()
  const skillEffectiveness: Record<string, { uses: number; successes: number; successRate: number }> = {}
  for (const [skill, totals] of Object.entries(skillTotals)) {
    skillEffectiveness[skill] = {
      uses: totals.uses,
      successes: totals.successes,
      successRate: round(totals.successes / totals.uses),
    }
  }
  return {
    botId,
    evaluationCount: count,
    successCount,
    failureCount: count - successCount,
    successRate: round(successCount / count),
    outputPresenceRate: round(withOutput / count),
    avgInputTokens: round(tokensIn / count),
    avgOutputTokens: round(tokensOut / count),
    avgDurationMs: round(duration / count),
    avgToolCalls: round(toolCalls / count),
    avgSteps: round(steps / count),
    retryFrequency: round(retries / count),
    avgMemoryEntries: round(memoryEntries / count),
    failureCategories,
    skillEffectiveness,
    planSources,
    rubricVersions: [...new Set(own.map((record) => record.rubricVersion))].sort(),
    firstEvaluatedAt: sortedTimes[0],
    lastEvaluatedAt: sortedTimes[sortedTimes.length - 1],
  }
}

export const IMPROVEMENT_PROPOSAL_STATUSES = ['proposed', 'validated', 'applied', 'rejected', 'superseded'] as const
export type ImprovementProposalStatus = (typeof IMPROVEMENT_PROPOSAL_STATUSES)[number]

export interface ObservedEvidence {
  readonly executionIds: readonly string[]
  readonly evaluationCount: number
  readonly successCount: number
  readonly failureCount: number
  readonly failureCategories: Readonly<Record<string, number>>
}

export interface InferredConclusion {
  readonly summary: string
  readonly confidence: number
  readonly basedOnRuns: number
}

export interface BotImprovementProposal {
  readonly proposalId: ProposalId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly baseProfileVersion: number
  readonly status: ImprovementProposalStatus
  readonly patch: BotIntelligenceProfilePatch
  readonly rationale: string
  readonly observedEvidence: ObservedEvidence
  readonly inferredConclusion: InferredConclusion
  readonly expectedImpact: string
  readonly riskLevel: 'low' | 'medium' | 'high'
  readonly createdAt: string
  readonly updatedAt: string
  readonly appliedProfileVersion?: number
  readonly rejectionReason?: string
}

export function validateImprovementPatch(patch: unknown): void {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw validationError('bot improvement: patch must be an object')
  }
  validateProfilePatch(patch, { allowedSections: IMPROVABLE_PROFILE_FIELDS })
  if (Object.keys(patch as Record<string, unknown>).length === 0) {
    throw validationError('bot improvement: patch must contain at least one permitted field')
  }
}

export function createBotImprovementProposal(input: {
  readonly proposalId?: ProposalId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly baseProfileVersion: number
  readonly patch: BotIntelligenceProfilePatch
  readonly rationale: string
  readonly observedEvidence: ObservedEvidence
  readonly inferredConclusion: InferredConclusion
  readonly expectedImpact: string
  readonly riskLevel: 'low' | 'medium' | 'high'
  readonly now: string
}): BotImprovementProposal {
  validateImprovementPatch(input.patch)
  assertSafeText(input.rationale, 'improvement rationale')
  assertSafeText(input.inferredConclusion.summary, 'inferred conclusion')
  if (!Number.isFinite(input.inferredConclusion.confidence) || input.inferredConclusion.confidence < 0 || input.inferredConclusion.confidence > 1) {
    throw validationError('bot improvement: confidence must be between 0 and 1')
  }
  if (!Number.isInteger(input.baseProfileVersion) || input.baseProfileVersion < 1) {
    throw validationError('bot improvement: baseProfileVersion must be a positive integer')
  }
  const proposal: BotImprovementProposal = {
    proposalId: input.proposalId ?? ProposalIdOf.create(),
    ownerId: input.ownerId,
    botId: input.botId,
    baseProfileVersion: input.baseProfileVersion,
    status: 'proposed',
    patch: input.patch,
    rationale: input.rationale,
    observedEvidence: input.observedEvidence,
    inferredConclusion: input.inferredConclusion,
    expectedImpact: input.expectedImpact,
    riskLevel: input.riskLevel,
    createdAt: input.now,
    updatedAt: input.now,
  }
  assertSafeRecord(proposal, 'bot improvement proposal')
  return proposal
}
