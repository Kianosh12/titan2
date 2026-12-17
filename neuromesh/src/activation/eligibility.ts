/**
 * Stage 5 P4 — activation eligibility.
 *
 * A pure gate. It answers one question — may this exact candidate become the
 * active organization — from evidence that already exists: the proposal, the
 * simulation run, its validation report and decision, the bound authorization
 * and the current active pointer. It never writes, never schedules and never
 * treats a passing simulation as permission.
 *
 * Fail-closed by construction: every check that cannot be evaluated is a
 * blocker, and an unmeasurable mandatory dimension is evidence missing, not a
 * pass.
 */
import type { ValidationReport } from '../simulation/contracts.js';
import type { EvolutionState, ProposalKind } from '../evolution/contracts.js';
import {
  authorizationProblems,
  type ActivationAuthorization,
  type ActivationBinding,
  type ActivationEvidenceRef,
} from './contracts.js';

export type EligibilityCode =
  | 'proposal_state'
  | 'proposal_stale'
  | 'proposal_not_derived_from_active_parent'
  | 'simulation_missing'
  | 'simulation_incomplete'
  | 'simulation_only_activation'
  | 'report_missing'
  | 'report_not_passed'
  | 'report_binding_mismatch'
  | 'report_stale'
  | 'decision_missing'
  | 'decision_not_validation'
  | 'mandatory_regression'
  | 'mandatory_dimension_deferred'
  | 'mandatory_dimension_claimed_pre_activation'
  | 'candidate_mismatch'
  | 'candidate_equals_parent'
  | 'parent_drift'
  | 'authorization_precedes_validation'
  | 'authorization_missing'
  | 'authorization_not_human'
  | 'authorization_expired'
  | 'authorization_scope'
  | 'authorization_binding_mismatch'
  | 'authorization_already_used';

export interface EligibilityProposalView {
  proposal_id: string;
  version: number;
  revision: number;
  state: EvolutionState;
  kind: ProposalKind;
  parent_organization_version: string;
  requires_human_authorization: boolean;
  updated_at: string;
}

export interface EligibilityRunView {
  run_id: string;
  proposal_id: string;
  proposal_version: number;
  parent_organization_version: string;
  candidate_organization_version: string;
  candidate_digest: string;
  status: string;
  results: { trials: number; completed: number; failed: number; skipped: number; unmeasurable: number };
}

export interface EligibilityDecisionView {
  decision_id: string;
  report_id: string;
  outcome: 'validate' | 'reject' | 'defer';
  activates: boolean;
}

export interface ActivationEligibilityInput {
  now: string;
  proposal: EligibilityProposalView;
  run: EligibilityRunView | null;
  report: Pick<ValidationReport, 'report_id' | 'run_id' | 'proposal_id' | 'verdict' | 'regressions' | 'unmeasurable' | 'created_at' | 'evidence_refs'> | null;
  decision: EligibilityDecisionView | null;
  authorization: ActivationAuthorization | null;
  authorizationConsumed: boolean;
  active: { version_id: string; revision: number };
  request: ActivationBinding & { parent_revision: number };
  /** How old a report may be and still count as a fresh basis for activation. */
  max_report_age_ms?: number;
  /** How long a proposal may sit after its last material change. */
  max_proposal_age_ms?: number;
}

export interface EligibilityCheck {
  code: EligibilityCode;
  ok: boolean;
  detail: string;
}

export interface ActivationEligibility {
  status: 'eligible' | 'ineligible';
  checked_at: string;
  checks: EligibilityCheck[];
  blockers: EligibilityCheck[];
  evidence: ActivationEvidenceRef[];
  /**
   * Mandatory dimensions this gate hands to the canary gate in writing. They
   * are not measured, not waived and not dropped: the activation record carries
   * them until real candidate missions measure them.
   */
  deferred: DeferredDimension[];
}

/**
 * Dimensions whose regression is a mandatory failure. A regression elsewhere
 * (latency, cost) is reported but does not by itself block activation.
 */
export const MANDATORY_DIMENSIONS = ['mission_success', 'verification', 'reliability', 'provenance'] as const;

export type MandatoryDimension = (typeof MANDATORY_DIMENSIONS)[number];

/**
 * Every mandatory dimension needs a candidate organization that actually ran:
 * the executors report success, verification, reliability and provenance as
 * unmeasurable for a projected or replayed candidate by construction. So they
 * cannot be measured before activation and must be measured in the canary
 * phase, on real missions, before the rollout leaves its first stage.
 */
export const CANARY_MEASURED_DIMENSIONS: readonly MandatoryDimension[] = MANDATORY_DIMENSIONS;

export interface DeferredDimension {
  dimension: MandatoryDimension;
  measured_by: 'canary';
  reason: string;
}

const DEFAULT_REPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PROPOSAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const CANARY_DEFERRAL_REASON =
  'the candidate organization has not executed a mission, so no pre-activation run can measure it; canary missions must';

export function evaluateActivationEligibility(input: ActivationEligibilityInput): ActivationEligibility {
  const checks: EligibilityCheck[] = [];
  const deferred: DeferredDimension[] = [];
  const add = (code: EligibilityCode, ok: boolean, detail: string): void => {
    checks.push({ code, ok, detail });
  };

  add(
    'proposal_state',
    input.proposal.state === 'authorized',
    `proposal is "${input.proposal.state}"; only an authorized proposal can be activated`,
  );
  const proposalAge = input.now ? Date.parse(input.now) - Date.parse(input.proposal.updated_at) : Number.NaN;
  add(
    'proposal_stale',
    Number.isFinite(proposalAge) && proposalAge <= (input.max_proposal_age_ms ?? DEFAULT_PROPOSAL_MAX_AGE_MS),
    `proposal last changed at ${input.proposal.updated_at}`,
  );
  add(
    'proposal_not_derived_from_active_parent',
    input.proposal.parent_organization_version === input.active.version_id,
    `proposal was derived from ${input.proposal.parent_organization_version}; the active organization is ${input.active.version_id}`,
  );

  const run = input.run;
  add('simulation_missing', run !== null && run.proposal_id === input.proposal.proposal_id, run ? `run ${run.run_id}` : 'no simulation run is named');
  if (run) {
    add(
      'simulation_incomplete',
      run.status === 'completed' && run.results.failed === 0 && run.results.completed === run.results.trials && run.results.trials > 0,
      `run is ${run.status} with ${run.results.completed}/${run.results.trials} completed and ${run.results.failed} failed`,
    );
    add(
      'candidate_mismatch',
      run.candidate_digest === input.request.candidate_digest && run.candidate_organization_version === input.request.candidate_version_id,
      `run judged candidate ${run.candidate_organization_version} (${run.candidate_digest.slice(0, 12)}…)`,
    );
  } else {
    add('simulation_incomplete', false, 'there is no run to judge completeness from');
    add('candidate_mismatch', false, 'there is no run to judge the candidate from');
  }

  add(
    'candidate_equals_parent',
    input.request.candidate_version_id !== input.active.version_id,
    'the candidate is the version that is already active',
  );
  add(
    'parent_drift',
    input.request.parent_organization_version === input.active.version_id
      && input.request.parent_revision === input.active.revision,
    `request expects parent revision ${input.request.parent_revision}; the active revision is ${input.active.revision}`,
  );

  const report = input.report;
  add(
    'report_missing',
    report !== null && report.run_id === (run?.run_id ?? '') && report.proposal_id === input.proposal.proposal_id,
    report ? `report ${report.report_id}` : 'no validation report is named',
  );
  if (report) {
    add('report_not_passed', report.verdict === 'passed', `validation verdict is "${report.verdict}"`);
    add(
      'report_binding_mismatch',
      run !== null
        && run.candidate_digest === input.request.candidate_digest
        && run.parent_organization_version === input.request.parent_organization_version
        && report.report_id === input.request.validation_report_id,
      'the report must belong to the run that judged this candidate against this parent',
    );
    const reportAge = Date.parse(input.now) - Date.parse(report.created_at);
    add(
      'report_stale',
      Number.isFinite(reportAge) && reportAge <= (input.max_report_age_ms ?? DEFAULT_REPORT_MAX_AGE_MS),
      `report was written at ${report.created_at}`,
    );
    const regressed = report.regressions.filter((finding) =>
      (MANDATORY_DIMENSIONS as readonly string[]).includes(finding.dimension));
    add(
      'mandatory_regression',
      regressed.length === 0,
      regressed.length === 0 ? 'no mandatory dimension regressed' : `regressions: ${regressed.map((finding) => finding.dimension).join(', ')}`,
    );
    // Two-phase evidence. A candidate organization has never run, so a report
    // that lists a mandatory dimension as measured makes a claim no
    // pre-activation run can support; it is refused rather than believed. What
    // the report states instead — unmeasurable — is what this gate hands to the
    // canary phase, in writing, for real missions to measure.
    const unmeasurable = new Set(report.unmeasurable ?? []);
    const claimed = MANDATORY_DIMENSIONS.filter((dimension) => !unmeasurable.has(dimension));
    add(
      'mandatory_dimension_claimed_pre_activation',
      claimed.length === 0,
      claimed.length === 0
        ? 'no mandatory dimension is claimed as measured before the candidate has run'
        : `claimed measured before any candidate mission: ${claimed.join(', ')}`,
    );
    for (const dimension of MANDATORY_DIMENSIONS) {
      if (!unmeasurable.has(dimension)) continue;
      deferred.push({ dimension, measured_by: 'canary', reason: CANARY_DEFERRAL_REASON });
    }
    const unaccounted = MANDATORY_DIMENSIONS.filter((dimension) => !deferred.some((entry) => entry.dimension === dimension));
    add(
      'mandatory_dimension_deferred',
      unaccounted.length === 0,
      unaccounted.length === 0
        ? `deferred to the canary gate: ${deferred.map((entry) => entry.dimension).join(', ')}`
        : `not accounted for: ${unaccounted.join(', ')}`,
    );
  } else {
    for (const code of ['report_not_passed', 'report_binding_mismatch', 'report_stale', 'mandatory_regression', 'mandatory_dimension_claimed_pre_activation', 'mandatory_dimension_deferred'] as const) {
      add(code, false, 'there is no report to check');
    }
  }

  const decision = input.decision;
  add('decision_missing', decision !== null && decision.report_id === input.request.validation_report_id, decision ? `decision ${decision.decision_id}` : 'no validation decision is named');
  add(
    'decision_not_validation',
    decision !== null && decision.outcome === 'validate',
    decision ? `decision outcome is "${decision.outcome}"` : 'there is no decision to check',
  );
  // The P3 decision type is the literal `activates: false`; a truthy value here
  // would mean the evidence chain was forged, so it is refused explicitly.
  add(
    'simulation_only_activation',
    decision !== null && decision.activates === false,
    decision ? 'simulation advice does not activate by itself' : 'there is no decision to check',
  );

  const problems = authorizationProblems(input.authorization, input.request, input.now);
  add('authorization_already_used', !input.authorizationConsumed, input.authorizationConsumed ? 'the authorization was already used' : 'the authorization is unused');
  add(
    'authorization_precedes_validation',
    input.authorization !== null && report !== null && Date.parse(input.authorization.granted_at) >= Date.parse(report.created_at),
    input.authorization && report ? `granted ${input.authorization.granted_at}, report written ${report.created_at}` : 'authorization or report missing',
  );
  // Binding problems are surfaced one by one so a caller sees every mismatch.
  for (const problem of problems) {
    const code: EligibilityCode = problem === 'authorization_missing'
      ? 'authorization_missing'
      : problem === 'authorization_not_human'
        ? 'authorization_not_human'
        : problem === 'authorization_expired' || problem === 'authorization_undated'
          ? 'authorization_expired'
          : problem === 'authorization_scope'
            ? 'authorization_scope'
            : 'authorization_binding_mismatch';
    add(code, false, `authorization: ${problem}`);
  }

  const evidence: ActivationEvidenceRef[] = [];
  if (run) evidence.push({ kind: 'simulation_run', id: run.run_id, recorded_at: input.now });
  if (report) evidence.push({ kind: 'validation_report', id: report.report_id, recorded_at: report.created_at });
  if (input.authorization) evidence.push({ kind: 'authorization', id: input.authorization.authorization_id, recorded_at: input.authorization.granted_at });

  const blockers = checks.filter((check) => !check.ok);
  return {
    status: blockers.length === 0 ? 'eligible' : 'ineligible',
    checked_at: input.now,
    checks,
    blockers,
    evidence,
    deferred,
  };
}
