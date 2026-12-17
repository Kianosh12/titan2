/**
 * Stage 5 P4 — controlled rollback.
 *
 * A rollback goes to a version that is still retained and still hashes to the
 * digest it was activated with. The previous parent is the only target an
 * automatic (policy-scoped) rollback may pick; an operator may pick any
 * retained version, but never the failing candidate and never a version whose
 * bytes no longer verify.
 */
import type { ActivationActor, RetainedVersionRef, RollbackDecision, RollbackRecord } from './contracts.js';
import { fnv1a } from './contracts.js';

export type RollbackProblem =
  | 'target_missing'
  | 'target_not_retained'
  | 'target_integrity'
  | 'target_is_candidate'
  | 'target_not_parent'
  | 'target_not_older'
  | 'decision_scope';

export interface RollbackContext {
  activation_id: string;
  candidate_version_id: string;
  candidate_revision: number;
  parent_version_id: string;
  parent_revision: number;
}

export interface RollbackCheck {
  ok: boolean;
  problems: RollbackProblem[];
  detail: string[];
}

/**
 * Check a rollback target before anything is written. `automatic` marks a
 * policy-initiated rollback, which must stay inside the activation's own scope.
 */
export function validateRollbackTarget(input: {
  context: RollbackContext;
  target: RetainedVersionRef | null;
  automatic: boolean;
  within_policy_scope: boolean;
}): RollbackCheck {
  const problems: RollbackProblem[] = [];
  const detail: string[] = [];
  const { context, target } = input;
  if (!target) return { ok: false, problems: ['target_missing'], detail: ['no retained version was named'] };
  if (!target.retained) problems.push('target_not_retained');
  if (!target.shape_ok) problems.push('target_integrity');
  if (!target.digest) problems.push('target_integrity');
  if (target.version_id === context.candidate_version_id) problems.push('target_is_candidate');
  if (target.revision >= context.candidate_revision) problems.push('target_not_older');
  if (input.automatic) {
    if (target.version_id !== context.parent_version_id) {
      problems.push('target_not_parent');
      detail.push(`an automatic rollback returns to the parent ${context.parent_version_id}, not ${target.version_id}`);
    }
    if (!input.within_policy_scope) {
      problems.push('decision_scope');
      detail.push('the decision is outside the policy that would authorize it');
    }
  }
  if (problems.length === 0) detail.push(`rollback target ${target.version_id} is retained and verifies`);
  return { ok: problems.length === 0, problems, detail };
}

export function rollbackId(activationId: string, targetVersionId: string, idempotencyKey: string): string {
  return `rb_${fnv1a(`${activationId}:${targetVersionId}:${idempotencyKey}`)}`;
}

export function rollbackDecisionId(activationId: string, targetVersionId: string): string {
  return `rbd_${fnv1a(`${activationId}:${targetVersionId}`)}`;
}

export function buildRollbackDecision(input: {
  activation_id: string;
  target: RetainedVersionRef;
  reason_code: RollbackDecision['reason_code'];
  actor: ActivationActor;
  automatic: boolean;
  within_policy_scope: boolean;
  decided_at: string;
  rationale: string;
}): RollbackDecision {
  return {
    decision_id: rollbackDecisionId(input.activation_id, input.target.version_id),
    activation_id: input.activation_id,
    target_version_id: input.target.version_id,
    target_revision: input.target.revision,
    reason_code: input.reason_code,
    actor: input.actor,
    automatic: input.automatic,
    within_policy_scope: input.within_policy_scope,
    decided_at: input.decided_at,
    rationale: input.rationale,
  };
}

export function buildRollbackRecord(input: {
  activation_id: string;
  from_version_id: string;
  decision: RollbackDecision;
  applied_revision: number;
  applied_at: string;
  idempotency_key: string;
}): RollbackRecord {
  return {
    rollback_id: rollbackId(input.activation_id, input.decision.target_version_id, input.idempotency_key),
    activation_id: input.activation_id,
    from_version_id: input.from_version_id,
    to_version_id: input.decision.target_version_id,
    decision_id: input.decision.decision_id,
    applied_revision: input.applied_revision,
    applied_at: input.applied_at,
    idempotency_key: input.idempotency_key,
  };
}

/**
 * A destructive or irreversible change (dropping the failing version's data)
 * is never covered by a rollout policy: it needs its own approval, so a caller
 * asking for it is refused here rather than after the fact.
 */
export function assertRollbackIsNonDestructive(input: { destructive: boolean }): void {
  if (input.destructive) {
    throw new Error('a destructive rollback needs its own approval; rollout policies cannot authorize data loss');
  }
}
