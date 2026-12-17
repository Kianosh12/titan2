/**
 * Persistence contracts for Nora's intelligence layers (Phase 4–6).
 * Every read/write is owner-scoped; infrastructure must never return a
 * record belonging to another owner.
 */

import type { ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { ExecutionPlan } from '../../domain/intelligence/plan.js'
import type { ExecutionCheckpoint } from '../../domain/intelligence/checkpoint.js'

export interface PlanStore {
  save(plan: ExecutionPlan): Promise<void>
  getByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<ExecutionPlan | null>
  listByOwner(ownerId: OwnerId, limit?: number): Promise<readonly ExecutionPlan[]>
}

export interface CheckpointStore {
  saveCheckpoint(checkpoint: ExecutionCheckpoint): Promise<void>
  getCheckpoint(ownerId: OwnerId, executionId: ExecutionId): Promise<ExecutionCheckpoint | null>
  listCheckpointsByOwner(ownerId: OwnerId): Promise<readonly ExecutionCheckpoint[]>
}
