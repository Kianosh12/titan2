/**
 * Controlled bot self-improvement (Phase C §3.8). Proposals are derived
 * from measured evaluation records: `observedEvidence` holds facts only,
 * while `inferredConclusion` holds the interpretation with an explicit
 * confidence formula (min(1, runs / (2 * minEvidenceRuns))). Only the
 * permitted profile sections can be changed; a change always produces a
 * new profile version, never mutates history, requires approval when the
 * profile asks for it, and can be rolled back to any earlier version.
 */

import { assertSafeText, redactSecrets } from '../../domain/intelligence/content-policy.js'
import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { BotId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import type { BotIntelligenceProfile, BotIntelligenceProfilePatch } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotImprovementProposal } from '../../domain/intelligence/bot-evaluation.js'
import {
  aggregateBotEvaluations,
  createBotImprovementProposal,
} from '../../domain/intelligence/bot-evaluation.js'
import type { BotIntelligenceStore } from '../../engine/contracts/bot-intelligence-store.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { NoraBotIntelligenceProfileService } from './nora-bot-intelligence-profile-service.js'

export interface BotImprovementServiceDeps {
  readonly store: BotIntelligenceStore
  readonly profiles: NoraBotIntelligenceProfileService
  readonly engine?: NoraEngine
  readonly now?: () => string
}

export interface ApplyImprovementResult {
  readonly proposal: BotImprovementProposal
  readonly profile: BotIntelligenceProfile
}

const EVIDENCE_LIMIT = 500
const MAX_TOOL_CALL_BUDGET = 200

function confidenceOf(runs: number, minEvidenceRuns: number): number {
  const denominator = Math.max(1, minEvidenceRuns * 2)
  return Math.min(1, Math.round((runs / denominator) * 100) / 100)
}

export class NoraBotImprovementService {
  private readonly store: BotIntelligenceStore
  private readonly profiles: NoraBotIntelligenceProfileService
  private readonly engine?: NoraEngine
  private readonly now: () => string

  constructor(deps: BotImprovementServiceDeps) {
    this.store = deps.store
    this.profiles = deps.profiles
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

  async get(proposalId: ProposalId, ownerId: OwnerId): Promise<BotImprovementProposal | null> {
    return this.store.getImprovementProposal(proposalId, ownerId)
  }

  async list(
    ownerId: OwnerId,
    filter: { readonly botId?: BotId; readonly limit?: number } = {},
  ): Promise<readonly BotImprovementProposal[]> {
    return this.store.listImprovementProposals(ownerId, filter)
  }

  /**
   * Builds a proposal from evaluation evidence. Returns null when there is
   * not enough evidence or no measured pattern that maps to a permitted
   * profile change. Never applies anything.
   */
  async propose(ownerId: OwnerId, botId: BotId): Promise<BotImprovementProposal | null> {
    const profile = await this.store.getLatestProfile(ownerId, botId)
    if (profile === null) return null
    if (!profile.improvementSettings.enabled) return null
    const records = await this.store.listEvaluations(ownerId, { botId, limit: EVIDENCE_LIMIT })
    if (records.length < profile.improvementSettings.minEvidenceRuns) return null
    const aggregate = aggregateBotEvaluations(ownerId, botId, records)
    const categories = aggregate.failureCategories
    const patch: {
      planningPolicy?: BotIntelligenceProfile['planningPolicy']
      toolUsePolicy?: BotIntelligenceProfile['toolUsePolicy']
      executionBudget?: BotIntelligenceProfile['executionBudget']
    } = {}
    const reasons: string[] = []
    const impacts: string[] = []

    const providerLikeFailures = (categories['provider_error'] ?? 0) + (categories['timeout'] ?? 0)
    if (
      aggregate.successRate < profile.evaluationCriteria.minSuccessRate &&
      providerLikeFailures > 0 &&
      profile.planningPolicy.mode === 'deterministic'
    ) {
      patch.planningPolicy = { ...profile.planningPolicy, mode: 'auto' }
      reasons.push(`${providerLikeFailures} provider/timeout failure(s) at successRate ${aggregate.successRate}`)
      impacts.push('enable model-driven planning with deterministic fallback')
    }

    if ((categories['tool_error'] ?? 0) > 0 && !profile.toolUsePolicy.preferIdempotentTools) {
      patch.toolUsePolicy = { ...(patch.toolUsePolicy ?? profile.toolUsePolicy), preferIdempotentTools: true }
      reasons.push(`${categories['tool_error'] ?? 0} tool failure(s) observed`)
      impacts.push('prefer idempotent tools to reduce retried side effects')
    }

    if ((categories['budget_exceeded'] ?? 0) > 0) {
      const target = Math.min(
        MAX_TOOL_CALL_BUDGET,
        Math.max(profile.executionBudget.maxToolCalls, Math.ceil(aggregate.avgToolCalls) + 2),
      )
      if (target > profile.executionBudget.maxToolCalls) {
        patch.executionBudget = { ...(patch.executionBudget ?? profile.executionBudget), maxToolCalls: target }
        reasons.push(`${categories['budget_exceeded'] ?? 0} budget failure(s) with avg ${aggregate.avgToolCalls} tool calls`)
        impacts.push(`raise tool-call budget to ${target} to match observed usage`)
      }
    }

    if (reasons.length === 0) return null
    const proposalPatch = patch as BotIntelligenceProfilePatch
    const existing = await this.store.listImprovementProposals(ownerId, { botId, limit: 50 })
    const duplicate = existing.find(
      (proposal) =>
        (proposal.status === 'proposed' || proposal.status === 'validated') &&
        proposal.baseProfileVersion === profile.version &&
        JSON.stringify(proposal.patch) === JSON.stringify(proposalPatch),
    )
    if (duplicate !== undefined) return duplicate

    const rationale = redactSecrets(reasons.join('; '), 400)
    const expectedImpact = redactSecrets(impacts.join('; '), 400)
    const summary = redactSecrets(
      `Pattern: ${rationale}. Inferred: ${expectedImpact}.`,
      500,
    )
    const executionIds = [...new Set(records.map((record) => String(record.executionId)))].sort()
    const proposal = createBotImprovementProposal({
      ownerId,
      botId,
      baseProfileVersion: profile.version,
      patch: proposalPatch,
      rationale,
      observedEvidence: {
        executionIds,
        evaluationCount: aggregate.evaluationCount,
        successCount: aggregate.successCount,
        failureCount: aggregate.failureCount,
        failureCategories: aggregate.failureCategories,
      },
      inferredConclusion: {
        summary,
        confidence: confidenceOf(records.length, profile.improvementSettings.minEvidenceRuns),
        basedOnRuns: records.length,
      },
      expectedImpact,
      riskLevel: 'low',
      now: this.now(),
    })
    await this.store.saveImprovementProposal(proposal)
    this.publish('bot_intelligence.improvement.proposed', ownerId, {
      botId,
      proposalId: proposal.proposalId,
      version: proposal.baseProfileVersion,
      detail: rationale,
    })
    return proposal
  }

  async validate(ownerId: OwnerId, proposalId: ProposalId): Promise<BotImprovementProposal> {
    const proposal = await this.requireProposal(ownerId, proposalId)
    if (proposal.status !== 'proposed') {
      throw validationError(`bot improvement proposal is "${proposal.status}" and cannot be validated`)
    }
    const latest = await this.store.getLatestProfile(ownerId, proposal.botId)
    if (latest !== null && latest.version !== proposal.baseProfileVersion) {
      await this.markSuperseded(proposal)
      throw validationError(
        `bot improvement proposal is stale: base version ${proposal.baseProfileVersion} but latest profile is ${latest.version}`,
      )
    }
    const updated: BotImprovementProposal = { ...proposal, status: 'validated', updatedAt: this.now() }
    await this.store.updateImprovementProposal(updated)
    return updated
  }

  async reject(ownerId: OwnerId, proposalId: ProposalId, reason: string): Promise<BotImprovementProposal> {
    const proposal = await this.requireProposal(ownerId, proposalId)
    if (proposal.status !== 'proposed' && proposal.status !== 'validated') {
      throw validationError(`bot improvement proposal is "${proposal.status}" and cannot be rejected`)
    }
    const safeReason = redactSecrets(reason, 300)
    assertSafeText(safeReason, 'rejection reason')
    if (safeReason.trim().length === 0) throw validationError('rejection reason is required')
    const updated: BotImprovementProposal = {
      ...proposal,
      status: 'rejected',
      rejectionReason: safeReason,
      updatedAt: this.now(),
    }
    await this.store.updateImprovementProposal(updated)
    return updated
  }

  /**
   * Applies a proposal as a NEW profile version. Requires validation first
   * when the profile sets requireApproval; stale base versions are marked
   * superseded and rejected. Re-applying an already applied proposal is a
   * no-op that returns the current state.
   */
  async apply(ownerId: OwnerId, proposalId: ProposalId): Promise<ApplyImprovementResult> {
    const proposal = await this.requireProposal(ownerId, proposalId)
    const latest = await this.store.getLatestProfile(ownerId, proposal.botId)
    if (latest === null) throw resourceNotFoundError(`bot "${proposal.botId}" has no intelligence profile`)
    if (proposal.status === 'applied') {
      if (proposal.appliedProfileVersion !== undefined) {
        const applied = await this.store.getProfileVersion(ownerId, proposal.botId, proposal.appliedProfileVersion)
        if (applied !== null) return { proposal, profile: applied }
      }
      return { proposal, profile: latest }
    }
    if (proposal.status === 'rejected' || proposal.status === 'superseded') {
      throw validationError(`bot improvement proposal is "${proposal.status}" and cannot be applied`)
    }
    if (latest.improvementSettings.requireApproval && proposal.status !== 'validated') {
      throw validationError('bot improvement proposal requires validation/approval before applying')
    }
    if (proposal.baseProfileVersion !== latest.version) {
      await this.markSuperseded(proposal)
      throw validationError(
        `bot improvement proposal base version ${proposal.baseProfileVersion} is stale; latest profile is ${latest.version}`,
      )
    }
    const profile = await this.profiles.update(ownerId, proposal.botId, proposal.patch, {
      expectedVersion: proposal.baseProfileVersion,
    })
    const updated: BotImprovementProposal = {
      ...proposal,
      status: 'applied',
      appliedProfileVersion: profile.version,
      updatedAt: this.now(),
    }
    await this.store.updateImprovementProposal(updated)
    this.publish('bot_intelligence.improvement.applied', ownerId, {
      botId: proposal.botId,
      proposalId: proposal.proposalId,
      profileId: profile.profileId,
      version: profile.version,
      detail: `applied as version ${profile.version}`,
    })
    return { proposal: updated, profile }
  }

  /** Rolls back by creating a new profile version copying targetVersion. */
  async rollback(ownerId: OwnerId, botId: BotId, targetVersion: number): Promise<BotIntelligenceProfile> {
    const profile = await this.profiles.rollback(ownerId, botId, targetVersion)
    this.publish('bot_intelligence.improvement.rolled_back', ownerId, {
      botId,
      profileId: profile.profileId,
      version: profile.version,
      detail: `rolled back to version ${targetVersion}`,
    })
    return profile
  }

  private async requireProposal(ownerId: OwnerId, proposalId: ProposalId): Promise<BotImprovementProposal> {
    const proposal = await this.store.getImprovementProposal(proposalId, ownerId)
    if (proposal === null) throw resourceNotFoundError(`bot improvement proposal "${proposalId}" does not exist for this owner`)
    return proposal
  }

  private async markSuperseded(proposal: BotImprovementProposal): Promise<void> {
    await this.store.updateImprovementProposal({ ...proposal, status: 'superseded', updatedAt: this.now() })
  }
}
