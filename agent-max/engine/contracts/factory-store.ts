/**
 * Durable Agent Factory store contract (Phase B). All reads and writes are
 * owner-scoped; idempotency is enforced by unique constraints on
 * (owner_id, idempotency_key) for executions and
 * (factory_execution_id, kind, subject_key, version) for artifacts.
 */

import type { FactoryExecutionId, FactoryPlanId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import type {
  FactoryArtifact,
  FactoryExecution,
  FactoryExecutionStatus,
  FactoryImprovementProposal,
  FactoryPlan,
} from '../../domain/factory/factory.js'
import type { FactoryCapabilityAuditRecord } from '../../domain/factory/factory-capability-audit.js'

export interface InsertExecutionResult {
  readonly execution: FactoryExecution
  readonly created: boolean
}

export interface SavePlanResult {
  readonly plan: FactoryPlan
  readonly created: boolean
}

export interface SaveArtifactResult {
  readonly artifact: FactoryArtifact
  readonly created: boolean
}

export interface FactoryStore {
  insertExecution(execution: FactoryExecution): Promise<InsertExecutionResult>
  getExecution(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<FactoryExecution | null>
  findExecutionByIdempotencyKey(ownerId: OwnerId, idempotencyKey: string): Promise<FactoryExecution | null>
  listExecutions(ownerId: OwnerId, limit?: number): Promise<readonly FactoryExecution[]>
  updateExecutionStatus(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    status: FactoryExecutionStatus,
    patch: { readonly planId?: FactoryPlanId; readonly error?: string; readonly now: string },
  ): Promise<void>
  /**
   * Atomic compare-and-set: planned/partially_applied/failed -> applying,
   * or a stale `applying` claim older than `staleBefore` (crash recovery).
   */
  claimApplication(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    now: string,
    staleBefore: string,
  ): Promise<boolean>
  savePlan(plan: FactoryPlan): Promise<SavePlanResult>
  getPlan(planId: FactoryPlanId, ownerId: OwnerId): Promise<FactoryPlan | null>
  getLatestPlanForExecution(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<FactoryPlan | null>
  updatePlanStatus(
    planId: FactoryPlanId,
    ownerId: OwnerId,
    status: FactoryPlan['status'],
    now: string,
  ): Promise<void>
  saveArtifact(artifact: FactoryArtifact, subjectKey: string): Promise<SaveArtifactResult>
  getArtifact(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
    kind: FactoryArtifact['kind'],
    subjectKey: string,
  ): Promise<FactoryArtifact | null>
  listArtifacts(executionId: FactoryExecutionId, ownerId: OwnerId): Promise<readonly FactoryArtifact[]>
  saveImprovementProposal(proposal: FactoryImprovementProposal): Promise<void>
  getImprovementProposal(proposalId: ProposalId, ownerId: OwnerId): Promise<FactoryImprovementProposal | null>
  updateImprovementProposal(proposal: FactoryImprovementProposal): Promise<void>
  listImprovementProposals(ownerId: OwnerId, botId?: string): Promise<readonly FactoryImprovementProposal[]>
  saveCapabilityAudit(records: readonly FactoryCapabilityAuditRecord[]): Promise<void>
  listCapabilityAudit(
    executionId: FactoryExecutionId,
    ownerId: OwnerId,
  ): Promise<readonly FactoryCapabilityAuditRecord[]>
}
