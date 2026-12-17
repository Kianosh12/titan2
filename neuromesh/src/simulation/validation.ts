/**
 * Stage 5 P3 — validation.
 *
 * A validation reads a finished run and the protocol that was declared before
 * it and produces an auditable report plus a decision. The decision is advice:
 * `activates` is the literal `false`, so the accepted P2 authorization gate
 * stays the only path to a change of the active organization.
 *
 * Nothing here can turn a weak run into a pass. An incomplete run, a synthetic
 * only run, a missing holdout or an unmeasurable primary dimension all end in
 * `insufficient_evidence`, which is a `defer`, not a `validate`.
 */
import {
  SIMULATION_CONTRACT_VERSION,
  SIMULATION_NEVER_ACTIVATES,
  runSucceeded,
  type DimensionComparison,
  type EvaluationProtocol,
  type ExecutionKind,
  type PairedComparison,
  type SimulationDimension,
  type SimulationRun,
  type SimulationTrial,
  type ValidationDecision,
  type ValidationFinding,
  type ValidationReport,
} from './contracts.js';

export interface ValidateInput {
  run: SimulationRun;
  comparison: PairedComparison;
  protocol: EvaluationProtocol;
  trials: readonly SimulationTrial[];
  created_at: string;
  actor_id?: string;
}

export interface ValidationOutcome {
  report: ValidationReport;
  decision: ValidationDecision;
}

function finding(entry: DimensionComparison): ValidationFinding {
  const reason =
    entry.verdict === 'unmeasurable'
      ? 'no scenario measured this dimension on both arms'
      : entry.verdict === 'better'
        ? `paired improvement ${entry.mean_difference.toFixed(6)} over ${entry.paired_differences} scenarios (${entry.wins} better, ${entry.losses} worse)`
        : entry.verdict === 'worse'
          ? `paired regression ${entry.mean_difference.toFixed(6)} on ${entry.losses} of ${entry.paired_differences} scenarios`
          : `change ${entry.mean_difference.toFixed(6)} is inside the declared effect threshold`;
  return { dimension: entry.dimension, verdict: entry.verdict, effect: entry.effect, reason };
}

function executionMix(trials: readonly SimulationTrial[]): Record<ExecutionKind, number> {
  const mix: Record<ExecutionKind, number> = { executed: 0, replayed: 0, projected: 0, synthetic: 0, unsupported: 0 };
  for (const trial of trials) mix[trial.execution_kind] += 1;
  return mix;
}

/**
 * Judge a run. The order matters: a run that did not finish is never judged on
 * its partial numbers, and an unmeasurable primary dimension blocks a pass
 * before any improvement is considered.
 */
export function validateRun(input: ValidateInput): ValidationOutcome {
  const { run, comparison, protocol } = input;
  const mix = executionMix(input.trials);
  const findings = comparison.dimensions.map(finding);
  const regressions = findings.filter((entry) => entry.verdict === 'worse');
  const unmeasurable = comparison.unmeasurable;
  const primary = comparison.dimensions.filter((entry) => entry.primary);
  const realExecutions = mix.replayed + mix.executed + mix.projected;
  const limitations = [...new Set([...run.limitations, ...limitationNotes(mix)])].sort();
  const widestCi = comparison.dimensions.reduce((widest, entry) => Math.max(widest, entry.ci_high - entry.ci_low), 0);

  const blockers: string[] = [];
  if (!runSucceeded(run)) {
    blockers.push(`the run is ${run.status} (${run.results.failed} failed, ${run.results.skipped} skipped): partial results are not a validation`);
  }
  if (realExecutions === 0 && !protocol.gates.allow_synthetic_only) {
    blockers.push('every trial is synthetic; a fixture cannot validate real behaviour');
  }
  if (protocol.gates.require_primary_measurable) {
    for (const entry of primary) {
      if (entry.verdict === 'unmeasurable') blockers.push(`${entry.dimension} is a primary dimension with no paired measurement`);
    }
  }
  if (protocol.gates.holdout_required && !protocol.judging_splits.includes('holdout')) {
    blockers.push('the protocol requires holdout evidence but does not open the holdout split');
  }

  let verdict: ValidationReport['verdict'];
  if (blockers.length > 0) {
    verdict = 'insufficient_evidence';
  } else if (regressions.length > protocol.gates.max_regressions) {
    verdict = 'failed';
  } else {
    const improvedPrimary = primary.filter((entry) => entry.verdict === 'better' && entry.ci_low > 0);
    const stablePrimary = primary.every((entry) => entry.verdict === 'better' || entry.verdict === 'unchanged');
    verdict = improvedPrimary.length > 0 && stablePrimary ? 'passed' : 'failed';
  }

  const report: ValidationReport = {
    report_id: `vr_${run.run_id}`.replace(/[^A-Za-z0-9_.-]/g, '-'),
    contract_version: SIMULATION_CONTRACT_VERSION,
    run_id: run.run_id,
    proposal_id: run.proposal_id,
    verdict,
    findings,
    regressions,
    unmeasurable: unmeasurable as SimulationDimension[],
    uncertainty: {
      confidence: protocol.uncertainty.confidence,
      bootstrap_samples: protocol.uncertainty.bootstrap_samples,
      widest_ci: widestCi,
    },
    limitations,
    evidence_refs: run.evidence.filter((entry) => entry.independent).map((entry) => entry.evidence_id).sort(),
    execution_mix: mix,
    created_at: input.created_at,
  };

  const outcome: ValidationDecision['outcome'] = verdict === 'passed' ? 'validate' : verdict === 'failed' ? 'reject' : 'defer';
  const decision: ValidationDecision = {
    decision_id: `vd_${run.run_id}`.replace(/[^A-Za-z0-9_.-]/g, '-'),
    contract_version: SIMULATION_CONTRACT_VERSION,
    run_id: run.run_id,
    proposal_id: run.proposal_id,
    report_id: report.report_id,
    outcome,
    reason:
      verdict === 'passed'
        ? `primary dimensions improved within the declared protocol (${comparison.improved.join(', ') || 'none'}; ${regressions.length} regressions)`
        : verdict === 'failed'
          ? `validation refused: ${regressions.length} regression(s) [${regressions.map((entry) => entry.dimension).join(', ')}] against a limit of ${protocol.gates.max_regressions}`
          : `validation deferred: ${blockers.join('; ')}`,
    actor: { kind: 'system', id: input.actor_id ?? 'neuromesh.simulation.validator' },
    activates: SIMULATION_NEVER_ACTIVATES,
    created_at: input.created_at,
  };

  return { report, decision };
}

function limitationNotes(mix: Record<ExecutionKind, number>): string[] {
  const notes: string[] = [];
  if (mix.projected > 0) notes.push('the candidate arm is projected on replayed missions, so execution metrics are unmeasurable there');
  if (mix.synthetic > 0) notes.push('synthetic trials are present and are not evidence of real behaviour');
  if (mix.unsupported > 0) notes.push(`${mix.unsupported} trial(s) have no executor and are not counted as results`);
  return notes;
}
