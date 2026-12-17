/**
 * The only bridge between the cognitive runtime and the M2.1 authority layer.
 *
 * The decision engine may propose; it can never supply the authority record.
 * This gate re-runs the enforcer and the decision binding against trusted
 * brains, grants and revocations, and holds the decision scope inside the
 * brain's registered ownership.
 */
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { BrainDecision, DecisionScope } from '../contracts/decision.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import type { AuthorityArea } from '../authority/matrix.js';
import { AuthorityEnforcer } from '../authority/enforcer.js';
import type { AuthorityAction, AuthorityDecisionRecord } from '../authority/enforcer.js';
import { crossCheckDecisionAuthority, verifyDecisionAuthority } from '../authority/decision-binding.js';
import type { DecisionAuthorityVerification } from '../authority/decision-binding.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import { compareScopes, isScopeContained, ownershipScope } from '../contracts/scope-relations.js';
import { cognitiveError } from './contracts.js';
import type { CognitiveError, Plan } from './contracts.js';

export interface CognitiveAuthorityConfig {
  brains: readonly BrainContractV2[];
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
}

export interface CognitiveAuthorityInput {
  request_id: string;
  mission_id: string;
  decision: BrainDecision;
  ownership: BrainOwnership | null;
  now: string;
}

export interface CognitiveAuthorityEvaluation {
  allowed: boolean;
  record: AuthorityDecisionRecord | null;
  verification: DecisionAuthorityVerification | null;
  reasons: string[];
  error: CognitiveError | null;
}

function deny(error: CognitiveError, reasons: string[], record: AuthorityDecisionRecord | null = null): CognitiveAuthorityEvaluation {
  return { allowed: false, record, verification: null, reasons, error };
}

export function evaluateDecisionAuthority(
  config: CognitiveAuthorityConfig,
  input: CognitiveAuthorityInput,
): CognitiveAuthorityEvaluation {
  const { decision, mission_id, ownership, now } = input;
  const brain = config.brains.find((candidate) => candidate.brain_id === decision.brain_id);
  if (!brain) {
    return deny(cognitiveError('authority_denied', `brain ${String(decision.brain_id)} is not registered`), ['brain_not_registered']);
  }
  if (String(decision.mission_id) !== mission_id) {
    return deny(
      cognitiveError('authority_denied', `decision mission ${String(decision.mission_id)} does not match ${mission_id}`),
      ['mission_identity_mismatch'],
    );
  }
  if (ownership && !isScopeContained(decision.scope, ownershipScope(ownership))) {
    const comparison = compareScopes(decision.scope, ownershipScope(ownership));
    const outside = Object.entries(comparison.a_only)
      .filter(([, values]) => values.length > 0)
      .map(([dimension, values]) => `${dimension}: ${values.join(', ')}`);
    return deny(
      cognitiveError('ownership_violation', `decision scope exceeds registered ownership (${outside.join('; ')})`),
      ['scope_outside_ownership'],
    );
  }

  const crossCheck = crossCheckDecisionAuthority(decision, brain);
  if (!crossCheck.ok || !crossCheck.action) {
    return deny(
      cognitiveError('authority_denied', `decision type/area incompatible with brain ${String(brain.brain_id)}`),
      ['area_right_mismatch'],
    );
  }

  const enforcer = new AuthorityEnforcer(config);
  const record = enforcer.check({
    request_id: input.request_id,
    brain,
    area: decision.authority_context.area as AuthorityArea,
    action: crossCheck.action as AuthorityAction,
    target: decision.scope,
    mission_id,
    decision_id: String(decision.decision_id),
    now,
  });
  const verification = verifyDecisionAuthority(decision, record, {
    brains: config.brains,
    known_mission_ids: [mission_id],
    now,
    ...(config.grants ? { grants: config.grants } : {}),
    ...(config.revocations ? { revocations: config.revocations } : {}),
  });

  const reasons = [
    ...record.reasons.map((reason) => reason.code),
    ...verification.reasons.map((reason) => reason.code),
  ];
  const allowed = record.outcome === 'allowed' && verification.outcome === 'allowed';
  if (!allowed) {
    return {
      allowed: false,
      record,
      verification,
      reasons,
      error: cognitiveError(
        'authority_denied',
        `authority refused the decision: ${reasons.length > 0 ? reasons.join(', ') : 'not allowed'}`,
         false,
        { outcome: record.outcome, expected_area: verification.expected.area },
      ),
    };
  }
  return { allowed: true, record, verification, reasons, error: null };
}

export interface OwnershipViolation {
  dimension: 'domain' | 'mission' | 'unit' | 'team' | 'ownership';
  value: string;
  message: string;
}

export interface OwnershipCheck {
  ok: boolean;
  violations: OwnershipViolation[];
  error: CognitiveError | null;
}

/**
 * A local or team brain may only plan inside its registered ownership. A
 * missing ownership record is a refusal, not a blanket permission.
 */
export function checkPlanOwnership(
  plan: Plan,
  ownership: BrainOwnership | null,
  brainType: string,
): OwnershipCheck {
  const violations: OwnershipViolation[] = [];
  if (!ownership) {
    if (brainType !== 'central') {
      return {
        ok: false,
        violations: [{ dimension: 'ownership', value: plan.brain_id, message: 'brain has no registered ownership record' }],
        error: cognitiveError('ownership_violation', `brain ${plan.brain_id} has no registered ownership record`),
      };
    }
    return { ok: true, violations: [], error: null };
  }
  const parent = ownershipScope(ownership);
  for (const step of plan.steps) {
    const comparison = compareScopes(step.scope, parent);
    if (comparison.a_in_b) continue;
    for (const [dimension, values] of Object.entries(comparison.a_only)) {
      for (const value of values) {
        violations.push({
          dimension: dimension === 'domains' ? 'domain' : dimension === 'mission_ids' ? 'mission' : dimension === 'unit_ids' ? 'unit' : 'team',
          value,
          message: `step ${step.step_id} claims ${dimension}: ${value} outside the registered ownership`,
        });
      }
    }
  }
  if (violations.length === 0) return { ok: true, violations: [], error: null };
  return {
    ok: false,
    violations,
    error: cognitiveError(
      'ownership_violation',
      `plan exceeds registered ownership: ${violations.map((violation) => violation.message).join('; ')}`,
      false,
      { violations: violations.length },
    ),
  };
}

/** Scope containment for the decision itself, exposed for the runtime trace. */
export function decisionWithinOwnership(scope: DecisionScope, ownership: BrainOwnership | null): boolean {
  return ownership ? isScopeContained(scope, ownershipScope(ownership)) : true;
}
