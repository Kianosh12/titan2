import type { BrainDecision } from '../contracts/decision.js';
import { validateBrainDecision } from '../contracts/decision.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import { validateBrainContractV2 } from '../contracts/local-brain.js';
import type { DecisionRight } from '../contracts/brain.js';
import { isScopeContained } from '../contracts/scope-relations.js';
import type { Provenance } from '../contracts/common.js';
import type { AuthorityArea } from './matrix.js';
import { AUTHORITY_AREAS, ruleFor, rulesForArea } from './matrix.js';
import type { AuthorityAction, AuthorityDecisionRecord, AuthorityEvaluationTarget, AuthorityReason } from './enforcer.js';
import { AuthorityEnforcer } from './enforcer.js';
import type { DelegationGrantContract, DelegationRevocationContract } from './delegation.js';

/**
 * Deterministic decision_type → (authority action, allowed areas) table.
 * A decision whose area is absent here can never be authorised by a record for
 * that area, no matter what the caller puts in `authority_context`.
 */
export const DECISION_TYPE_AUTHORITY: Readonly<
  Record<BrainDecision['decision_type'], { action: AuthorityAction; allowed_areas: readonly AuthorityArea[] }>
> = {
  planning: { action: 'decide', allowed_areas: ['local_planning', 'mission_governance'] },
  decomposition: { action: 'decide', allowed_areas: ['task_decomposition'] },
  delegation: { action: 'delegate', allowed_areas: ['delegation'] },
  assignment: { action: 'assign', allowed_areas: ['agent_assignment'] },
  execution_authorization: { action: 'decide', allowed_areas: ['local_execution_authorization'] },
  evidence_acceptance: { action: 'decide', allowed_areas: ['evidence_acceptance'] },
  escalation: { action: 'escalate', allowed_areas: ['escalation_handling'] },
  arbitration: { action: 'arbitrate', allowed_areas: ['global_resource_arbitration', 'cross_domain_coordination'] },
  evaluation: { action: 'decide', allowed_areas: ['mission_evaluation'] },
};

export interface DecisionAuthorityCrossCheck {
  ok: boolean;
  /** `requires_escalation` is only produced for a brain-type ownership gap with a parent to escalate to. */
  outcome: 'allowed' | 'requires_escalation' | 'denied';
  action: AuthorityAction | null;
  allowed_areas: readonly AuthorityArea[];
  expected_right: DecisionRight | null;
  reasons: AuthorityReason[];
}

/**
 * Cross-checks `decision_type`, `authority_context.area`, `authority_context.right`
 * and the matrix rule for the brain type. A mismatch is denied; the only
 * non-denied failure is a brain that does not own the area but has a parent to
 * escalate to, which the matrix already defines as the escalation path.
 */
export function crossCheckDecisionAuthority(
  decision: BrainDecision,
  brain: BrainContractV2,
): DecisionAuthorityCrossCheck {
  const entry = DECISION_TYPE_AUTHORITY[decision.decision_type];
  const area = decision.authority_context.area;
  if (!entry) {
    return {
      ok: false,
      outcome: 'denied',
      action: null,
      allowed_areas: [],
      expected_right: null,
      reasons: [{ code: 'invalid_decision', message: `unknown decision type "${String(decision.decision_type)}"` }],
    };
  }
  const reasons: AuthorityReason[] = [];
  if (!(AUTHORITY_AREAS as readonly string[]).includes(area)) {
    return {
      ok: false,
      outcome: 'denied',
      action: entry.action,
      allowed_areas: entry.allowed_areas,
      expected_right: null,
      reasons: [{ code: 'unknown_authority_area', message: `unknown authority area "${area}"` }],
    };
  }
  const knownArea = area as AuthorityArea;
  if (!entry.allowed_areas.includes(knownArea)) {
    return {
      ok: false,
      outcome: 'denied',
      action: entry.action,
      allowed_areas: entry.allowed_areas,
      expected_right: null,
      reasons: [
        {
          code: 'area_decision_type_mismatch',
          message: `"${decision.decision_type}" decisions may only be authorised in ${entry.allowed_areas.join(', ')}, not "${area}"`,
        },
      ],
    };
  }
  const rule = ruleFor(knownArea, brain.type);
  if (!rule) {
    const ruleSet = rulesForArea(knownArea);
    // Escalation is legal only where the matrix defines one: a parent hand-off
    // when the area is delegable, or a central hand-off when it escalates centrally.
    const escalatesToCentral = ruleSet.some((candidate) => candidate.escalation === 'central');
    const escalatesToParent = ruleSet.some((candidate) => candidate.escalation === 'parent' && candidate.delegable);
    const canEscalate =
      brain.type !== 'central' &&
      (escalatesToCentral || (escalatesToParent && Boolean(brain.governance.parent_brain_id)));
    reasons.push({
      code: 'brain_type_not_owner',
      message: `a ${brain.type} brain does not own "${area}"`,
    });
    return {
      ok: false,
      outcome: canEscalate ? 'requires_escalation' : 'denied',
      action: entry.action,
      allowed_areas: entry.allowed_areas,
      expected_right: null,
      reasons,
    };
  }
  if (decision.authority_context.right !== rule.right) {
    return {
      ok: false,
      outcome: 'denied',
      action: entry.action,
      allowed_areas: entry.allowed_areas,
      expected_right: rule.right,
      reasons: [
        {
          code: 'right_area_mismatch',
          message: `area "${area}" carries right "${rule.right}", not "${decision.authority_context.right}"`,
        },
      ],
    };
  }
  return {
    ok: true,
    outcome: 'allowed',
    action: entry.action,
    allowed_areas: entry.allowed_areas,
    expected_right: rule.right,
    reasons,
  };
}

export interface DecisionAuthorityVerificationContext {
  /** Trusted, registered brain contracts. Caller-supplied brain data is never used. */
  brains: readonly BrainContractV2[];
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  /** When supplied, the decision's mission must be one of these ids. */
  known_mission_ids?: readonly string[];
  now: string;
}

export interface DecisionAuthorityVerification {
  decision_id: string;
  mission_id: string;
  brain_id: string;
  request_id: string | null;
  outcome: 'allowed' | 'denied';
  reasons: AuthorityReason[];
  record: AuthorityDecisionRecord | null;
  expected: { action: AuthorityAction | null; area: string; right: DecisionRight | null };
  /** Copied from the decision; the verification never rewrites the decision. */
  decision_provenance: Provenance | null;
  verified_at: string;
}

function deny(
  decision: BrainDecision | null,
  record: AuthorityDecisionRecord | null,
  context: DecisionAuthorityVerificationContext,
  reasons: AuthorityReason[],
  expected: DecisionAuthorityVerification['expected'],
): DecisionAuthorityVerification {
  return {
    decision_id: decision ? String(decision.decision_id) : 'unknown',
    mission_id: decision ? String(decision.mission_id) : 'unknown',
    brain_id: decision ? String(decision.brain_id) : 'unknown',
    request_id: record?.request_id ?? null,
    outcome: 'denied',
    reasons,
    record,
    expected,
    decision_provenance: decision?.provenance ?? null,
    verified_at: context.now,
  };
}

/**
 * Binds a BrainDecision to the AuthorityDecisionRecord that authorised it.
 *
 * Every fact is re-derived from trusted state: the brain comes from the
 * registered set, the right/action come from the matrix, the scope must be
 * contained in the record's normalized target, and the enforcer is re-run with
 * the trusted brains/grants/revocations. A record that does not name this
 * decision and mission (a "legacy" record) cannot authorise it.
 */
export function verifyDecisionAuthority(
  decisionValue: unknown,
  record: AuthorityDecisionRecord | null | undefined,
  context: DecisionAuthorityVerificationContext,
): DecisionAuthorityVerification {
  let decision: BrainDecision;
  try {
    decision = validateBrainDecision(decisionValue);
  } catch (error) {
    const issue = (error as { issues?: { path: string; message: string }[] }).issues?.[0];
    return deny(null, record ?? null, context, [
      {
        code: 'invalid_decision',
        message: issue ? `${issue.path}: ${issue.message}` : 'decision contract is invalid',
      },
    ], { action: null, area: 'unknown', right: null });
  }

  const entry = DECISION_TYPE_AUTHORITY[decision.decision_type];
  const area = decision.authority_context.area;
  const expected: DecisionAuthorityVerification['expected'] = { action: entry?.action ?? null, area, right: null };

  if (!record) {
    return deny(decision, null, context, [
      { code: 'unbound_record', message: 'no authority record exists for this decision' },
    ], expected);
  }
  if (record.outcome !== 'allowed') {
    return deny(decision, record, context, [
      {
        code: 'record_outcome_not_allowed',
        message: `the authority record outcome is "${record.outcome}"`,
      },
    ], expected);
  }
  if (record.decision_id === null || record.decision_id !== String(decision.decision_id)) {
    return deny(decision, record, context, [
      {
        code: 'decision_identity_mismatch',
        message: `the authority record is not bound to decision "${String(decision.decision_id)}" (record: ${record.decision_id ?? 'none'})`,
      },
    ], expected);
  }
  if (record.mission_id === null || record.mission_id !== String(decision.mission_id)) {
    return deny(decision, record, context, [
      {
        code: 'mission_identity_mismatch',
        message: `the authority record names mission ${record.mission_id ?? 'none'}, not "${String(decision.mission_id)}"`,
      },
    ], expected);
  }
  if (context.known_mission_ids && !context.known_mission_ids.includes(String(decision.mission_id))) {
    return deny(decision, record, context, [
      { code: 'mission_identity_mismatch', message: `mission "${String(decision.mission_id)}" is not registered` },
    ], expected);
  }

  const brainId = String(decision.brain_id);
  const registered = context.brains.find((candidate) => String(candidate.brain_id) === brainId);
  if (!registered) {
    return deny(decision, record, context, [
      { code: 'brain_identity_mismatch', message: `brain "${brainId}" is not registered` },
    ], expected);
  }
  let brain: BrainContractV2;
  try {
    brain = validateBrainContractV2(registered);
  } catch (error) {
    const issue = (error as { issues?: { path: string; message: string }[] }).issues?.[0];
    return deny(decision, record, context, [
      {
        code: 'brain_identity_mismatch',
        message: `registered brain "${brainId}" is invalid${issue ? `: ${issue.path}: ${issue.message}` : ''}`,
      },
    ], expected);
  }
  if (record.brain_id !== brain.brain_id || record.brain_type !== brain.type) {
    return deny(decision, record, context, [
      {
        code: 'brain_identity_mismatch',
        message: `the authority record names ${record.brain_id} (${record.brain_type}), not ${brain.brain_id} (${brain.type})`,
      },
    ], expected);
  }

  const crossCheck = crossCheckDecisionAuthority(decision, brain);
  if (!crossCheck.ok) {
    return deny(decision, record, context, crossCheck.reasons, {
      action: crossCheck.action,
      area,
      right: crossCheck.expected_right,
    });
  }
  const expectedAction = crossCheck.action as AuthorityAction;
  const expectedRight = crossCheck.expected_right as DecisionRight;

  const recordReasons: AuthorityReason[] = [];
  if (record.area !== area) {
    recordReasons.push({
      code: 'area_decision_type_mismatch',
      message: `the authority record evaluated area "${record.area}", not "${area}"`,
    });
  }
  if (record.right !== expectedRight) {
    recordReasons.push({
      code: 'right_area_mismatch',
      message: `the authority record authorised right "${record.right ?? 'none'}", not "${expectedRight}"`,
    });
  }
  if (record.action !== expectedAction) {
    recordReasons.push({
      code: 'stale_authority_record',
      message: `the authority record evaluated action "${record.action}", not "${expectedAction}"`,
    });
  }
  const grantId = decision.authority_context.grant_id ?? null;
  if ((record.grant_id ?? null) !== grantId) {
    recordReasons.push({
      code: 'grant_mismatch',
      message: `the authority record used grant ${record.grant_id ?? 'none'}, the decision names ${grantId ?? 'none'}`,
    });
  }
  if (recordReasons.length > 0) return deny(decision, record, context, recordReasons, { action: expectedAction, area, right: expectedRight });

  const scope: AuthorityEvaluationTarget = {
    domains: decision.scope.domains,
    mission_ids: decision.scope.mission_ids.map(String),
    unit_ids: decision.scope.unit_ids,
    team_ids: decision.scope.team_ids,
  };
  if (!isScopeContained(scope, record.target)) {
    return deny(decision, record, context, [
      {
        code: 'decision_scope_exceeds_target',
        message: `decision scope is not contained in the evaluated target ${JSON.stringify(record.target)}`,
      },
    ], { action: expectedAction, area, right: expectedRight });
  }

  // Re-evaluation with trusted state. Nothing from `authority_context` is trusted
  // beyond the grant reference the trusted grant store must confirm.
  const reevaluated = new AuthorityEnforcer({
    brains: context.brains,
    grants: context.grants ?? [],
    revocations: context.revocations ?? [],
  }).check({
    request_id: record.request_id,
    mission_id: String(decision.mission_id),
    decision_id: String(decision.decision_id),
    brain,
    area: area as AuthorityArea,
    action: expectedAction,
    target: scope,
    ...(grantId ? { delegated_via: grantId } : {}),
    evidence_ids: decision.evidence_references.map(String),
    now: context.now,
  });
  if (reevaluated.outcome !== 'allowed') {
    return deny(decision, record, context, [
      {
        code: 'stale_authority_record',
        message: `re-evaluation against trusted state produced "${reevaluated.outcome}"`,
      },
      ...reevaluated.reasons,
    ], { action: expectedAction, area, right: expectedRight });
  }
  if (reevaluated.right !== expectedRight) {
    return deny(decision, record, context, [
      {
        code: 'stale_authority_record',
        message: `re-evaluation authorised "${reevaluated.right ?? 'none'}", not "${expectedRight}"`,
      },
    ], { action: expectedAction, area, right: expectedRight });
  }

  return {
    decision_id: String(decision.decision_id),
    mission_id: String(decision.mission_id),
    brain_id: brain.brain_id,
    request_id: reevaluated.request_id,
    outcome: 'allowed',
    reasons: reevaluated.reasons.filter((reason) => reason.code === 'delegated_authority'),
    record,
    expected: { action: expectedAction, area, right: expectedRight },
    decision_provenance: decision.provenance,
    verified_at: context.now,
  };
}
