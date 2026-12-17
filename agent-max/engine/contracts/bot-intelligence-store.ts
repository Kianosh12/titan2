/**
 * Durable Bot Intelligence store contract (Phase C): versioned profiles,
 * repeatable evaluation records and controlled improvement proposals.
 * Every read/write is owner-scoped.
 */

import type { BotId, EvaluationId, ExecutionId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import type { BotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotEvaluationRecord, BotImprovementProposal } from '../../domain/intelligence/bot-evaluation.js'

export interface SaveProfileResult {
  readonly profile: BotIntelligenceProfile
  readonly created: boolean
}

export interface SaveEvaluationResult {
  readonly evaluation: BotEvaluationRecord
  readonly created: boolean
}

export interface BotIntelligenceStore {
  saveProfileVersion(profile: BotIntelligenceProfile): Promise<SaveProfileResult>
  getLatestProfile(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile | null>
  getProfileVersion(ownerId: OwnerId, botId: BotId, version: number): Promise<BotIntelligenceProfile | null>
  listProfileVersions(ownerId: OwnerId, botId: BotId): Promise<readonly BotIntelligenceProfile[]>
  listLatestProfiles(ownerId: OwnerId): Promise<readonly BotIntelligenceProfile[]>
  saveEvaluation(record: BotEvaluationRecord): Promise<SaveEvaluationResult>
  getEvaluation(evaluationId: EvaluationId, ownerId: OwnerId): Promise<BotEvaluationRecord | null>
  findEvaluationByExecution(
    ownerId: OwnerId,
    botId: BotId,
    executionId: ExecutionId,
  ): Promise<BotEvaluationRecord | null>
  listEvaluations(
    ownerId: OwnerId,
    filter?: { readonly botId?: BotId; readonly limit?: number },
  ): Promise<readonly BotEvaluationRecord[]>
  saveImprovementProposal(proposal: BotImprovementProposal): Promise<void>
  getImprovementProposal(proposalId: ProposalId, ownerId: OwnerId): Promise<BotImprovementProposal | null>
  updateImprovementProposal(proposal: BotImprovementProposal): Promise<void>
  listImprovementProposals(
    ownerId: OwnerId,
    filter?: { readonly botId?: BotId; readonly limit?: number },
  ): Promise<readonly BotImprovementProposal[]>
}
