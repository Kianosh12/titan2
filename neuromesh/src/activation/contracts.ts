/**
 * Stage 5 P4 — controlled activation contracts.
 *
 * Data shapes plus pure validators, like every other contract module here: no
 * store, no clock, no model call. The eligibility gate (`./eligibility.ts`), the
 * rollout walker (`./rollout.ts`), the health gate (`./health.ts`) and the
 * rollback checks (`./rollback.ts`) all consume these shapes; persistence and
 * the active-version swap live in the Worker plane.
 *
 * Two lifecycles meet here and stay distinct:
 * - the proposal lifecycle (P2 `evolution/lifecycle.ts`) still owns
 *   `validated → authorized → activated → measuring → retained`;
 * - this module owns the activation record's own status, because an activation
 *   has states a proposal never has (canary, paused, rollback_pending).
 * There is no second proposal state machine.
 */

/** The four dimensions a pre-activation report can only hand to the canary. */
import type { MandatoryDimension } from './eligibility.js';

export const ACTIVATION_CONTRACT_VERSION = 1;

/** Bump when a persisted activation payload changes shape. */
export const ACTIVATION_SCHEMA_VERSION = 1;

export type ActivationActorKind = 'human' | 'system' | 'policy';

export interface ActivationActor {
  kind: ActivationActorKind;
  id: string;
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

/**
 * A grant bound to exactly one candidate. There is no way to express a grant
 * that covers "whatever is active" or a second candidate: the fields are the
 * binding, and `scope` is the literal `single_activation`.
 */
export interface ActivationAuthorization {
  authorization_id: string;
  contract_version: number;
  proposal_id: string;
  proposal_version: number;
  candidate_digest: string;
  candidate_version_id: string;
  parent_organization_version: string;
  validation_report_id: string;
  actor: ActivationActor;
  granted_at: string;
  /** Required: an authorization without a deadline is not a bounded grant. */
  expires_at: string;
  reason: string;
  scope: 'single_activation';
}

/** The binding a request claims; the authorization must match all of it. */
export interface ActivationBinding {
  proposal_id: string;
  proposal_version: number;
  candidate_digest: string;
  candidate_version_id: string;
  parent_organization_version: string;
  validation_report_id: string;
}

export type AuthorizationProblem =
  | 'authorization_missing'
  | 'authorization_not_human'
  | 'authorization_scope'
  | 'authorization_proposal_mismatch'
  | 'authorization_candidate_mismatch'
  | 'authorization_parent_mismatch'
  | 'authorization_report_mismatch'
  | 'authorization_expired'
  | 'authorization_undated';

/**
 * Every reason a grant cannot cover this binding. Empty means it can.
 *
 * The actor check is not decorative: a system or policy actor cannot authorize
 * its own candidate, so an approval produced by the same run never counts.
 */
export function authorizationProblems(
  authorization: ActivationAuthorization | null,
  binding: ActivationBinding,
  now: string,
): AuthorizationProblem[] {
  if (!authorization) return ['authorization_missing'];
  const problems: AuthorizationProblem[] = [];
  if (authorization.actor.kind !== 'human' || !authorization.actor.id.trim()) problems.push('authorization_not_human');
  if (authorization.scope !== 'single_activation') problems.push('authorization_scope');
  if (authorization.proposal_id !== binding.proposal_id || authorization.proposal_version !== binding.proposal_version) {
    problems.push('authorization_proposal_mismatch');
  }
  if (
    authorization.candidate_digest !== binding.candidate_digest
    || authorization.candidate_version_id !== binding.candidate_version_id
  ) {
    problems.push('authorization_candidate_mismatch');
  }
  if (authorization.parent_organization_version !== binding.parent_organization_version) {
    problems.push('authorization_parent_mismatch');
  }
  if (authorization.validation_report_id !== binding.validation_report_id) {
    problems.push('authorization_report_mismatch');
  }
  if (!authorization.expires_at) problems.push('authorization_undated');
  else if (now >= authorization.expires_at) problems.push('authorization_expired');
  return problems;
}

// ---------------------------------------------------------------------------
// Rollout policy
// ---------------------------------------------------------------------------

export interface RolloutThresholds {
  /** Minimum candidate success rate, 0..1. */
  min_success_rate: number;
  /** Minimum share of candidate results with an independent verification. */
  min_verification_rate: number;
  /** Largest tolerated share of candidate results with any regression. */
  max_regression_rate: number;
  /** Largest tolerated share of `critical` regressions; usually 0. */
  max_critical_regressions: number;
  /** Candidate latency may not exceed baseline by more than this factor. */
  max_latency_multiplier: number;
  /** Largest tolerated retry rate. */
  max_retry_rate: number;
  /** Broken evidence integrity blocks a stage outright when true. */
  require_evidence_integrity: boolean;
}

export interface RolloutStage {
  index: number;
  name: string;
  /** Share of new missions routed to the candidate at this stage. */
  cohort_percent: number;
  /** Fewer candidate observations than this is insufficient data, not health. */
  min_observations: number;
  /** The stage must have been open this long before it can pass. */
  min_window_ms: number;
  thresholds: RolloutThresholds;
}

/**
 * Thresholds and stages are declared with the request and stored with the plan;
 * the plane refuses to evaluate a stage against anything but the stored copy.
 * Changing a threshold after seeing results is a new plan, not an edit.
 */
export interface RolloutPolicy {
  contract_version: number;
  policy_id: string;
  stages: RolloutStage[];
  /** No stage may route more than this. */
  max_exposure_percent: number;
  /** When the whole rollout must stop waiting and escalate. */
  expires_at: string | null;
  /** Only inside this policy may a breach become an automatic rollback. */
  auto_rollback: boolean;
  escalation: { after_ms: number; actor: ActivationActor } | null;
}

export const DEFAULT_ROLLOUT_THRESHOLDS: RolloutThresholds = Object.freeze({
  min_success_rate: 0.9,
  min_verification_rate: 0.5,
  max_regression_rate: 0.1,
  max_critical_regressions: 0,
  max_latency_multiplier: 1.5,
  max_retry_rate: 0.2,
  require_evidence_integrity: true,
});

/** A conservative default: canary → quarter → half → full. */
export function defaultRolloutPolicy(declaredAt: string): RolloutPolicy {
  const stage = (index: number, name: string, cohort: number, minObs: number, minWindowMs: number): RolloutStage => ({
    index,
    name,
    cohort_percent: cohort,
    min_observations: minObs,
    min_window_ms: minWindowMs,
    thresholds: { ...DEFAULT_ROLLOUT_THRESHOLDS },
  });
  return {
    contract_version: ACTIVATION_CONTRACT_VERSION,
    // `declaredAt` is carried into the id so a plan derived at a different
    // moment is a different plan rather than a silent replacement.
    policy_id: `policy_default@${ACTIVATION_CONTRACT_VERSION}.${declaredAt}`,
    stages: [
      stage(0, 'canary', 5, 3, 0),
      stage(1, 'quarter', 25, 5, 15 * 60 * 1000),
      stage(2, 'half', 50, 5, 30 * 60 * 1000),
      stage(3, 'full', 100, 5, 30 * 60 * 1000),
    ],
    max_exposure_percent: 100,
    expires_at: null,
    auto_rollback: true,
    escalation: { after_ms: 60 * 60 * 1000, actor: { kind: 'human', id: 'on-call' } },
  };
}

export class ActivationError extends Error {
  constructor(
    readonly code:
      | 'invalid_request'
      | 'eligibility_failed'
      | 'authorization_required'
      | 'authorization_conflict'
      | 'candidate_mismatch'
      | 'parent_drift'
      | 'report_invalid'
      | 'insufficient_evidence'
      | 'active_version_conflict'
      | 'invalid_transition'
      | 'rollout_expired'
      | 'rollback_target_invalid'
      | 'recovery_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'ActivationError';
  }
}

function isPercent(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function isRate(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * A policy that cannot gate anything is refused when it is declared, not when
 * a rollout is already exposing missions to a candidate.
 */
export function assertRolloutPolicy(policy: RolloutPolicy): void {
  const fail = (why: string): never => {
    throw new ActivationError('invalid_request', `rollout policy: ${why}`);
  };
  if (policy.contract_version !== ACTIVATION_CONTRACT_VERSION) fail(`contract ${policy.contract_version} is not ${ACTIVATION_CONTRACT_VERSION}`);
  if (!policy.policy_id.trim()) fail('has no id');
  if (policy.stages.length === 0) fail('declares no stages');
  if (!isPercent(policy.max_exposure_percent)) fail('max_exposure_percent must be 0..100');
  let previous = -1;
  for (const stage of policy.stages) {
    if (!Number.isInteger(stage.index) || stage.index <= previous) fail('stages must have increasing integer indexes');
    previous = stage.index;
    if (!stage.name.trim()) fail(`stage ${stage.index} has no name`);
    if (!isPercent(stage.cohort_percent)) fail(`stage ${stage.index} cohort_percent must be 0..100`);
    if (stage.cohort_percent > policy.max_exposure_percent) fail(`stage ${stage.index} exceeds max_exposure_percent`);
    if (!Number.isInteger(stage.min_observations) || stage.min_observations < 1) fail(`stage ${stage.index} needs min_observations >= 1`);
    if (!Number.isFinite(stage.min_window_ms) || stage.min_window_ms < 0) fail(`stage ${stage.index} needs a non-negative window`);
    const t = stage.thresholds;
    if (!isRate(t.min_success_rate)) fail(`stage ${stage.index} min_success_rate must be 0..1`);
    if (!isRate(t.min_verification_rate)) fail(`stage ${stage.index} min_verification_rate must be 0..1`);
    if (!isRate(t.max_regression_rate)) fail(`stage ${stage.index} max_regression_rate must be 0..1`);
    if (!Number.isInteger(t.max_critical_regressions) || t.max_critical_regressions < 0) fail(`stage ${stage.index} max_critical_regressions must be >= 0`);
    if (!Number.isFinite(t.max_latency_multiplier) || t.max_latency_multiplier <= 0) fail(`stage ${stage.index} max_latency_multiplier must be > 0`);
    if (!isRate(t.max_retry_rate)) fail(`stage ${stage.index} max_retry_rate must be 0..1`);
  }
  if (policy.expires_at !== null && !Number.isFinite(Date.parse(policy.expires_at))) fail('expires_at must be an ISO timestamp');
  if (policy.escalation && (!Number.isFinite(policy.escalation.after_ms) || policy.escalation.after_ms < 0)) fail('escalation.after_ms must be >= 0');
}

// ---------------------------------------------------------------------------
// Request, plan, record
// ---------------------------------------------------------------------------

export interface ActivationRequest {
  activation_id: string;
  contract_version: number;
  idempotency_key: string;
  proposal_id: string;
  proposal_version: number;
  candidate_digest: string;
  candidate_version_id: string;
  parent_organization_version: string;
  parent_revision: number;
  validation_report_id: string;
  simulation_run_id: string;
  authorization_id: string;
  requested_by: ActivationActor;
  requested_at: string;
  policy: RolloutPolicy;
}

/** The plan is the thing that was declared before any exposure; it is immutable. */
export interface ActivationPlan {
  plan_id: string;
  activation_id: string;
  candidate_version_id: string;
  parent_version_id: string;
  policy: RolloutPolicy;
  /** Set only when the plan was built, never rewritten by an evaluation. */
  declared_at: string;
  /** SHA-256 over the canonical plan; the record stores it so drift is visible. */
  plan_digest: string;
}

export const ACTIVATION_STATUSES = [
  'pending',
  'active',
  'canary',
  'measuring',
  'rollout_progressing',
  'retained',
  'paused',
  'rollback_pending',
  'rolled_back',
  'cancelled',
  'blocked',
  'conflict',
  'expired',
] as const;
export type ActivationStatus = (typeof ACTIVATION_STATUSES)[number];

/**
 * The activation record's own state machine. `pending → active` is written by
 * the same guarded batch that moves the active pointer; every later status is
 * reachable only from the statuses below.
 */
export const ACTIVATION_TRANSITIONS: Readonly<Record<ActivationStatus, readonly ActivationStatus[]>> = Object.freeze({
  pending: ['active', 'blocked', 'conflict', 'cancelled'],
  active: ['canary', 'measuring', 'rollback_pending', 'paused'],
  canary: ['measuring', 'rollout_progressing', 'paused', 'rollback_pending', 'retained', 'expired'],
  measuring: ['rollout_progressing', 'paused', 'rollback_pending', 'retained', 'expired'],
  rollout_progressing: ['measuring', 'paused', 'rollback_pending', 'retained', 'expired'],
  paused: ['canary', 'measuring', 'rollout_progressing', 'rollback_pending', 'cancelled'],
  rollback_pending: ['rolled_back'],
  retained: ['rollback_pending'],
  rolled_back: [],
  cancelled: [],
  blocked: [],
  conflict: [],
  expired: [],
});

export function isActivationStatus(value: unknown): value is ActivationStatus {
  return typeof value === 'string' && (ACTIVATION_STATUSES as readonly string[]).includes(value);
}

export function assertActivationTransition(from: ActivationStatus, to: ActivationStatus): void {
  if (!ACTIVATION_TRANSITIONS[from].includes(to)) {
    throw new ActivationError('invalid_transition', `"${from}" cannot become "${to}"`);
  }
}

export interface ActivationTransition {
  transition_id: string;
  activation_id: string;
  from_status: ActivationStatus;
  to_status: ActivationStatus;
  actor: ActivationActor;
  at: string;
  reason: string;
  evidence: ActivationEvidenceRef[];
  /** Set on every write that can be retried, so a replay is detectable. */
  idempotency_key: string | null;
}

export interface ActivationEvidenceRef {
  kind: 'validation_report' | 'simulation_run' | 'authorization' | 'health_window' | 'rollback_decision' | 'mission';
  id: string;
  recorded_at: string;
}

export interface ActivationRecord {
  activation_id: string;
  contract_version: number;
  status: ActivationStatus;
  revision: number;
  proposal_id: string;
  proposal_version: number;
  candidate_version_id: string;
  candidate_revision: number;
  candidate_digest: string;
  parent_version_id: string;
  parent_revision: number;
  validation_report_id: string;
  simulation_run_id: string;
  authorization_id: string;
  approved_by: ActivationActor;
  plan_id: string;
  plan_digest: string;
  /** Index into `plan.policy.stages`; 0 while the activation is being applied. */
  stage_index: number;
  activated_at: string | null;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const REGRESSION_SEVERITIES = ['none', 'minor', 'major', 'critical'] as const;
export type RegressionSeverity = (typeof REGRESSION_SEVERITIES)[number];

export interface HealthObservation {
  observation_id: string;
  activation_id: string;
  stage_index: number;
  mission_id: string;
  /** The version the mission actually ran with — never the current pointer. */
  organization_version_id: string;
  cohort: 'baseline' | 'candidate';
  success: boolean;
  verified: boolean;
  latency_ms: number | null;
  /** Only present when the runtime recorded real cost; never estimated. */
  cost_usd: number | null;
  retries: number;
  regression_severity: RegressionSeverity;
  evidence_integrity: 'ok' | 'broken';
  observed_at: string;
}

export interface CohortSummary {
  samples: number;
  success_rate: number | null;
  verification_rate: number | null;
  regression_rate: number | null;
  critical_regressions: number;
  retry_rate: number | null;
  mean_latency_ms: number | null;
  mean_cost_usd: number | null;
  broken_evidence: number;
  /** Wilson lower bound on the success rate; the honesty term next to the mean. */
  success_rate_lower_bound: number | null;
}

export interface HealthFinding {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  detail: string;
}

export interface StageHealth {
  stage_index: number;
  status: 'healthy' | 'degraded' | 'breached' | 'insufficient_observations';
  candidate: CohortSummary;
  baseline: CohortSummary;
  sample_size: number;
  window_ms: number;
  confidence: number | null;
  findings: HealthFinding[];
  /**
   * Per mandatory dimension the pre-activation gate deferred, measured here on
   * candidate missions. `insufficient_evidence` is never a pass: it holds the
   * stage and names itself in `outstanding_dimensions`.
   */
  dimension_evidence: DimensionEvidence[];
  outstanding_dimensions: MandatoryDimension[];
}

export interface DimensionEvidence {
  dimension: MandatoryDimension;
  samples: number;
  required: number;
  status: 'measured' | 'insufficient_evidence';
  basis: string;
}

export type RolloutDecisionKind = 'hold' | 'advance' | 'retain' | 'pause' | 'rollback' | 'expire';

export interface RolloutDecision {
  kind: RolloutDecisionKind;
  stage_index: number;
  reasons: string[];
  /** True only when a human or policy gate was actually satisfied. */
  automatic: boolean;
}

// ---------------------------------------------------------------------------
// Rollback
// ---------------------------------------------------------------------------

export interface RollbackDecision {
  decision_id: string;
  activation_id: string;
  target_version_id: string;
  target_revision: number;
  reason_code: 'health_threshold' | 'operator' | 'escalation' | 'retention_failed';
  actor: ActivationActor;
  automatic: boolean;
  /** False when the target falls outside the activation's own plan scope. */
  within_policy_scope: boolean;
  decided_at: string;
  rationale: string;
}

export interface RollbackRecord {
  rollback_id: string;
  activation_id: string;
  from_version_id: string;
  to_version_id: string;
  decision_id: string;
  applied_revision: number;
  applied_at: string;
  idempotency_key: string;
}

export interface RetainedVersionRef {
  version_id: string;
  revision: number;
  digest: string;
  shape_ok: boolean;
  retained: boolean;
}

export interface ActivationLineage {
  activation_id: string;
  proposal_id: string;
  proposal_version: number;
  parent_version_id: string;
  candidate_version_id: string;
  validation_report_id: string;
  authorization_id: string;
  rollback: { rollback_id: string; to_version_id: string } | null;
}

// ---------------------------------------------------------------------------
// Policy composition with P2
// ---------------------------------------------------------------------------

/**
 * The P4 activation policy is passed to the P2 aggregate's transition, so the
 * accepted default (`allow_activation: false`) is untouched and activation is
 * still a policy decision, not a new code path around the gate. Structural
 * changes remain refused here: they need a governed change, not a canary.
 */
export const ACTIVATION_POLICY_V1 = Object.freeze({
  allow_activation: true,
  allow_structural_activation: false,
});

export function isTerminalActivation(status: ActivationStatus): boolean {
  return ACTIVATION_TRANSITIONS[status].length === 0;
}

/** Deterministic id helper: same inputs, same id, so a retry is the same act. */
export function activationId(parts: readonly string[]): string {
  return `act_${fnv1a(parts.join(':'))}`;
}

/** A small deterministic hash for ids and cohort buckets (FNV-1a, 32-bit). */
export function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
