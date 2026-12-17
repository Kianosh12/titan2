/**
 * Organizational recovery (Phase 3 §11, scenarios J, K, M).
 *
 * A checkpoint restores structure, membership, completed work and evidence
 * references. It never restores authority: every delegation is revalidated
 * against current brains, grants and revocations, and a delegation that became
 * invalid while the mission was down is dropped with its reasons.
 */
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import type { TaskDelegation } from './delegation.js';
import { revalidateDelegation, type DelegationValidation } from './delegation.js';
import type { OrganizationalSnapshot } from './registry.js';
import { OrganizationRegistry } from './registry.js';
import { HierarchyError } from './errors.js';

export const MISSION_CHECKPOINT_VERSION = '1.0.0' as const;

export interface MissionCheckpoint {
  contract_version: string;
  mission_id: string;
  revision: number;
  organization: OrganizationalSnapshot;
  completed_task_ids: string[];
  task_attempts: Record<string, number>;
  delegations: TaskDelegation[];
  evidence_ids: string[];
  claims: unknown[];
  execution_record_ids: string[];
  taken_at: string;
}

export interface RecoveryContext {
  registry: OrganizationRegistry;
  brains: readonly BrainContractV2[];
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  now: string;
  mission_id: string;
}

export interface DelegationRecovery {
  delegation_id: string;
  valid: boolean;
  reasons: string[];
}

export interface RecoveryResult {
  mission_id: string;
  organization_revision: number;
  authority_revalidation_required: true;
  authority_revalidated_at: string;
  delegations: DelegationRecovery[];
  valid_delegation_ids: string[];
  invalid_delegation_ids: string[];
  completed_task_ids: string[];
  resumable_task_ids: string[];
  task_attempts: Record<string, number>;
  evidence_ids: string[];
  reasons: string[];
}

export function validateMissionCheckpoint(value: unknown): MissionCheckpoint {
  if (!value || typeof value !== 'object') throw new HierarchyError('invalid_contract', 'checkpoint must be an object');
  const checkpoint = value as Partial<MissionCheckpoint>;
  if (checkpoint.contract_version !== MISSION_CHECKPOINT_VERSION) {
    throw new HierarchyError('invalid_contract', `unsupported checkpoint version ${String(checkpoint.contract_version)}`);
  }
  if (typeof checkpoint.mission_id !== 'string' || checkpoint.mission_id.length === 0) {
    throw new HierarchyError('invalid_contract', 'checkpoint has no mission id');
  }
  if (typeof checkpoint.revision !== 'number' || !Number.isInteger(checkpoint.revision) || checkpoint.revision < 0) {
    throw new HierarchyError('invalid_contract', 'checkpoint revision is malformed');
  }
  if (!checkpoint.organization || typeof checkpoint.organization !== 'object') {
    throw new HierarchyError('invalid_contract', 'checkpoint has no organizational snapshot');
  }
  if (!Array.isArray(checkpoint.delegations) || !Array.isArray(checkpoint.completed_task_ids)) {
    throw new HierarchyError('invalid_contract', 'checkpoint is missing delegations or completed tasks');
  }
  return checkpoint as MissionCheckpoint;
}

export function taskAttemptKey(missionId: string, taskId: string, attempt: number): string {
  return `${missionId}/${taskId}/attempt-${attempt}`;
}

/**
 * Restores the mission. The registry is replaced with the checkpoint's
 * structure, which is verified first; a structurally stale snapshot is refused
 * (`stale_organization`) instead of being patched.
 */
export function recoverMission(checkpointInput: unknown, context: RecoveryContext): RecoveryResult {
  const checkpoint = validateMissionCheckpoint(checkpointInput);
  if (checkpoint.mission_id !== context.mission_id) {
    throw new HierarchyError('recovery_rejected', 'the checkpoint belongs to another mission');
  }
  let restored;
  try {
    restored = context.registry.restore(checkpoint.organization);
  } catch (error) {
    if (error instanceof HierarchyError) throw error;
    throw new HierarchyError('stale_organization', 'the organizational snapshot could not be restored', {
      cause: (error as Error).message,
    });
  }
  if (!restored.authority_revalidation_required) {
    throw new HierarchyError('recovery_rejected', 'a restored snapshot must always revalidate authority');
  }

  const delegations: DelegationRecovery[] = [];
  const validIds: string[] = [];
  const invalidIds: string[] = [];
  for (const delegation of checkpoint.delegations) {
    let validation: DelegationValidation;
    try {
      validation = revalidateDelegation(delegation, {
        registry: context.registry,
        brains: context.brains,
        grants: context.grants ?? [],
        revocations: context.revocations ?? [],
        delegations: checkpoint.delegations,
        now: context.now,
      });
    } catch (error) {
      validation = { valid: false, reasons: [(error as Error).message], authority: null };
    }
    delegations.push({ delegation_id: delegation.delegation_id, valid: validation.valid, reasons: validation.reasons });
    (validation.valid ? validIds : invalidIds).push(delegation.delegation_id);
  }

  const completed = [...new Set(checkpoint.completed_task_ids)].sort();
  const staleCompleted = completed.filter((taskId) => {
    const attempts = checkpoint.task_attempts[taskId];
    if (attempts === undefined) return true;
    return !Number.isInteger(attempts) || attempts < 1;
  });
  const reasons: string[] = [];
  if (staleCompleted.length > 0) reasons.push(`completed tasks without an attempt record: ${staleCompleted.join(', ')}`);
  if (invalidIds.length > 0) reasons.push(`delegations invalidated on recovery: ${invalidIds.join(', ')}`);

  return {
    mission_id: checkpoint.mission_id,
    organization_revision: restored.revision,
    authority_revalidation_required: true,
    authority_revalidated_at: context.now,
    delegations,
    valid_delegation_ids: validIds.sort(),
    invalid_delegation_ids: invalidIds.sort(),
    completed_task_ids: completed,
    resumable_task_ids: [],
    task_attempts: { ...checkpoint.task_attempts },
    evidence_ids: [...new Set(checkpoint.evidence_ids)].sort(),
    reasons,
  };
}

/** Resumable work is every planned task that is not committed. Never re-run a committed task. */
export function planResume(
  plannedTaskIds: readonly string[],
  recovery: RecoveryResult,
): { resume_task_ids: string[]; skipped_committed_task_ids: string[]; duplicate_attempts: string[] } {
  const completed = new Set(recovery.completed_task_ids);
  const resume = plannedTaskIds.filter((id) => !completed.has(id)).sort();
  const skipped = plannedTaskIds.filter((id) => completed.has(id)).sort();
  const duplicates = plannedTaskIds.filter(
    (id, index) => plannedTaskIds.indexOf(id) !== index && completed.has(id),
  );
  return { resume_task_ids: resume, skipped_committed_task_ids: skipped, duplicate_attempts: [...new Set(duplicates)] };
}

export function nextAttempt(checkpoint: Pick<MissionCheckpoint, 'task_attempts'>, taskId: string): number {
  return (checkpoint.task_attempts[taskId] ?? 0) + 1;
}
