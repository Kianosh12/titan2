/**
 * Learning governance guard (M2.6 §12, §15).
 *
 * Learning may change how a brain reasons; it may not change who is allowed to
 * do what. This module is the one place that decision is made, so every
 * adaptation path and every destructive memory operation goes through it.
 */
import type { AdaptationRecord, LearningPolicy } from './contracts.js';
import { ADAPTATION_TARGET_KINDS, PROTECTED_ADAPTATION_TARGETS } from './contracts.js';
import { LearningGuardError } from './errors.js';

export interface GovernanceGrant {
  granted_by: string;
  scope: 'activation' | 'memory_deletion' | 'high_risk';
  reason: string;
  granted_at: string;
}

export interface ActivationDecision {
  allowed: boolean;
  requires_approval: boolean;
  reasons: string[];
}

export function isProtectedTarget(target: string): boolean {
  return (PROTECTED_ADAPTATION_TARGETS as readonly string[]).includes(target);
}

export function assertAdaptationTarget(target: string): void {
  if (isProtectedTarget(target)) {
    throw new LearningGuardError(`learning cannot modify "${target}"; it is outside the learning boundary`);
  }
  if (!(ADAPTATION_TARGET_KINDS as readonly string[]).includes(target)) {
    throw new LearningGuardError(`"${target}" is not a learning-adaptable target`);
  }
}

/**
 * Activation is allowed only for a bounded, reversible, evidence-backed change:
 *
 * - a high-risk change is never activated by the learning engine;
 * - a medium-risk change needs an explicit approval recorded on the record;
 * - a low-risk change needs a completed experiment that improved and a policy
 *   that permits automatic low-risk activation.
 */
export function classifyActivation(
  record: AdaptationRecord,
  policy: LearningPolicy,
  experiment: { verdict: string | null; confidence: number } | null,
): ActivationDecision {
  const reasons: string[] = [];
  if (isProtectedTarget(record.target_id) || isProtectedTarget(record.target_kind)) {
    return { allowed: false, requires_approval: true, reasons: ['target is protected by governance'] };
  }
  if (!(ADAPTATION_TARGET_KINDS as readonly string[]).includes(record.target_kind)) {
    return { allowed: false, requires_approval: true, reasons: ['target kind is not learning-adaptable'] };
  }
  if (record.evidence_ids.length === 0) reasons.push('no evidence backs this adaptation');
  if (record.previous_config.digest === record.proposed_config.digest) reasons.push('proposed configuration is identical to the current one');

  if (record.risk === 'high') {
    return { allowed: false, requires_approval: true, reasons: [...reasons, 'high-risk changes cannot be activated by learning'] };
  }
  if (record.risk === 'medium' && record.approved_by === null) {
    return { allowed: false, requires_approval: true, reasons: [...reasons, 'medium-risk changes need an explicit approval'] };
  }
  if (!policy.allow_low_risk_auto_activation && record.approved_by === null) {
    return { allowed: false, requires_approval: true, reasons: [...reasons, 'automatic activation is disabled by policy'] };
  }
  if (record.risk === 'low' && record.approved_by === null) {
    if (!experiment || experiment.verdict !== 'improved') reasons.push('no completed experiment shows an improvement');
    if (!experiment || experiment.confidence < 0.6) reasons.push('experiment confidence is below 0.6');
  }
  return { allowed: reasons.length === 0, requires_approval: record.risk !== 'low', reasons };
}

export function assertGovernanceGrant(grant: GovernanceGrant | null, scope: GovernanceGrant['scope']): void {
  if (!grant || grant.scope !== scope || !grant.granted_by || Number.isNaN(Date.parse(grant.granted_at))) {
    throw new LearningGuardError(`${scope} requires an explicit, dated governance grant`);
  }
}
