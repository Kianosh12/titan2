/**
 * Stage 5 P4 — post-activation health gate.
 *
 * Health is computed from real mission observations and compared with a policy
 * that was declared before exposure. Two rules carry the safety of this module:
 *
 * - insufficient data is its own status. It never counts as healthy and never
 *   lets a stage advance, so silence cannot be mistaken for success.
 * - thresholds come from the stored stage, never from the caller's current
 *   opinion; moving a goalpost is a new plan, not an evaluation.
 */
import {
  type CohortSummary,
  type DimensionEvidence,
  type HealthFinding,
  type HealthObservation,
  type RolloutDecision,
  type RolloutPolicy,
  type RolloutStage,
  type StageHealth,
} from './contracts.js';
import { CANARY_MEASURED_DIMENSIONS, type MandatoryDimension } from './eligibility.js';

/**
 * Wilson score lower bound for a binomial proportion. Reported next to the
 * mean so a 3-of-3 canary is visibly less certain than 300-of-300.
 */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number | null {
  if (total <= 0) return null;
  const phat = successes / total;
  const denominator = 1 + (z * z) / total;
  const centre = phat + (z * z) / (2 * total);
  const spread = z * Math.sqrt((phat * (1 - phat)) / total + (z * z) / (4 * total * total));
  return Math.max(0, (centre - spread) / denominator);
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function summarizeCohort(observations: readonly HealthObservation[]): CohortSummary {
  const samples = observations.length;
  const successes = observations.filter((observation) => observation.success).length;
  const verified = observations.filter((observation) => observation.verified).length;
  const regressed = observations.filter((observation) => observation.regression_severity !== 'none').length;
  const critical = observations.filter((observation) => observation.regression_severity === 'critical').length;
  const retried = observations.filter((observation) => observation.retries > 0).length;
  const latencies = observations
    .map((observation) => observation.latency_ms)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const costs = observations
    .map((observation) => observation.cost_usd)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  return {
    samples,
    success_rate: samples > 0 ? successes / samples : null,
    verification_rate: samples > 0 ? verified / samples : null,
    regression_rate: samples > 0 ? regressed / samples : null,
    critical_regressions: critical,
    retry_rate: samples > 0 ? retried / samples : null,
    mean_latency_ms: mean(latencies),
    mean_cost_usd: mean(costs),
    broken_evidence: observations.filter((observation) => observation.evidence_integrity === 'broken').length,
    success_rate_lower_bound: wilsonLowerBound(successes, samples),
  };
}

export interface StageHealthInput {
  stage: RolloutStage;
  candidateVersionId: string;
  /** Every observation recorded for this activation; the gate filters. */
  observations: readonly HealthObservation[];
  stageOpenedAt: string;
  now: string;
  /**
   * Mandatory dimensions the pre-activation gate deferred to this phase. Each
   * is measured here from candidate missions only; while any lacks the stage's
   * minimum sample the stage stays insufficient evidence and cannot advance.
   */
  required_dimensions?: readonly MandatoryDimension[];
}

/**
 * Measure each deferred mandatory dimension on the candidate cohort. The basis
 * is the observation field that carries the dimension, and a sample only counts
 * when that field was actually recorded — a mission with a broken evidence
 * chain is not provenance evidence, so it does not count towards provenance.
 */
function measureDimensions(
  observations: readonly HealthObservation[],
  dimensions: readonly MandatoryDimension[],
  minSamples: number,
): DimensionEvidence[] {
  const basis: Record<MandatoryDimension, { detail: string; counts: (observation: HealthObservation) => boolean }> = {
    mission_success: {
      detail: 'candidate missions with a recorded outcome',
      counts: (observation) => typeof observation.success === 'boolean',
    },
    verification: {
      detail: 'candidate missions with a recorded verification verdict',
      counts: (observation) => typeof observation.verified === 'boolean',
    },
    reliability: {
      detail: 'candidate missions with recorded retries and regression severity',
      counts: (observation) => Number.isFinite(observation.retries) && typeof observation.regression_severity === 'string',
    },
    provenance: {
      detail: 'candidate missions whose evidence chain is intact',
      counts: (observation) => observation.evidence_integrity === 'ok',
    },
  };
  return dimensions.map((dimension) => {
    const samples = observations.filter(basis[dimension].counts).length;
    return {
      dimension,
      samples,
      required: minSamples,
      status: samples >= minSamples ? 'measured' : 'insufficient_evidence',
      basis: basis[dimension].detail,
    };
  });
}

/**
 * Evaluate one stage. The candidate cohort is the missions the version router
 * actually sent to the candidate version, so an observation attributed to
 * another version can never pass a health gate.
 */
export function evaluateStageHealth(input: StageHealthInput): StageHealth {
  const { stage } = input;
  const inStage = input.observations.filter((observation) => observation.stage_index === stage.index);
  const candidateObservations = inStage.filter((observation) =>
    observation.cohort === 'candidate' && observation.organization_version_id === input.candidateVersionId);
  const baselineObservations = inStage.filter((observation) => observation.cohort === 'baseline');
  const candidate = summarizeCohort(candidateObservations);
  const baseline = summarizeCohort(baselineObservations);
  const findings: HealthFinding[] = [];
  const windowMs = Math.max(0, Date.parse(input.now) - Date.parse(input.stageOpenedAt));
  const dimensionEvidence = measureDimensions(
    candidateObservations,
    input.required_dimensions ?? CANARY_MEASURED_DIMENSIONS,
    stage.min_observations,
  );
  const outstandingDimensions = dimensionEvidence
    .filter((evidence) => evidence.status !== 'measured')
    .map((evidence) => evidence.dimension);

  if (candidate.samples < stage.min_observations) {
    findings.push({
      code: 'insufficient_observations',
      severity: 'warning',
      detail: `${candidate.samples} candidate observations; the stage needs ${stage.min_observations}`,
    });
  }
  if (windowMs < stage.min_window_ms) {
    findings.push({
      code: 'observation_window_short',
      severity: 'warning',
      detail: `${windowMs}ms open; the stage needs ${stage.min_window_ms}ms`,
    });
  }
  if (outstandingDimensions.length > 0) {
    findings.push({
      code: 'mandatory_dimension_insufficient_evidence',
      severity: 'warning',
      detail: `deferred to the canary and not yet measured on ${stage.min_observations} candidate missions: ${outstandingDimensions.join(', ')}`,
    });
  }
  // Only the two sample conditions return here. A deferred dimension short of
  // its sample must not short-circuit threshold evaluation: a real breach is
  // decided below and outranks it.
  if (findings.some((finding) => finding.code === 'insufficient_observations' || finding.code === 'observation_window_short')) {
    return {
      stage_index: stage.index,
      status: 'insufficient_observations',
      candidate,
      baseline,
      sample_size: candidate.samples,
      window_ms: windowMs,
      confidence: candidate.success_rate_lower_bound,
      findings,
      dimension_evidence: dimensionEvidence,
      outstanding_dimensions: outstandingDimensions,
    };
  }

  const t = stage.thresholds;
  const breach = (code: string, detail: string): void => {
    findings.push({ code, severity: 'critical', detail });
  };
  if (t.require_evidence_integrity && candidate.broken_evidence > 0) {
    breach('evidence_integrity', `${candidate.broken_evidence} candidate observations have broken evidence`);
  }
  if (candidate.critical_regressions > t.max_critical_regressions) {
    breach('critical_regression', `${candidate.critical_regressions} critical regressions; the limit is ${t.max_critical_regressions}`);
  }
  if ((candidate.regression_rate ?? 1) > t.max_regression_rate) {
    breach('regression_rate', `regression rate ${(candidate.regression_rate ?? 1).toFixed(3)} exceeds ${t.max_regression_rate}`);
  }
  if ((candidate.success_rate ?? 0) < t.min_success_rate) {
    breach('success_rate', `success rate ${(candidate.success_rate ?? 0).toFixed(3)} is below ${t.min_success_rate}`);
  }
  if ((candidate.verification_rate ?? 0) < t.min_verification_rate) {
    breach('verification_rate', `verification rate ${(candidate.verification_rate ?? 0).toFixed(3)} is below ${t.min_verification_rate}`);
  }
  if ((candidate.retry_rate ?? 1) > t.max_retry_rate) {
    breach('retry_rate', `retry rate ${(candidate.retry_rate ?? 1).toFixed(3)} exceeds ${t.max_retry_rate}`);
  }
  if (candidate.mean_latency_ms !== null && baseline.mean_latency_ms !== null && baseline.mean_latency_ms > 0) {
    const ratio = candidate.mean_latency_ms / baseline.mean_latency_ms;
    if (ratio > t.max_latency_multiplier) {
      breach('latency', `candidate latency is ${ratio.toFixed(2)}x baseline; the limit is ${t.max_latency_multiplier}x`);
    }
  } else if (candidate.mean_latency_ms !== null && baseline.mean_latency_ms === null) {
    findings.push({ code: 'latency_uncompared', severity: 'warning', detail: 'the baseline cohort recorded no latency, so latency was not compared' });
  }

  const breached = findings.some((finding) => finding.severity === 'critical');
  const measured: StageHealth['status'] = breached
    ? 'breached'
    : findings.length > 0
      ? 'degraded'
      : 'healthy';
  // A breach outranks incomplete dimension evidence: a threshold actually
  // violated is a reason to stop exposure, never a reason to keep it. Short of
  // a breach, a deferred mandatory dimension that has not reached the stage's
  // sample holds the stage instead of advancing on partial evidence.
  const status: StageHealth['status'] = measured !== 'breached' && outstandingDimensions.length > 0
    ? 'insufficient_observations'
    : measured;
  if (status === 'insufficient_observations' && outstandingDimensions.length > 0) {
    findings.push({
      code: 'mandatory_dimension_insufficient_evidence',
      severity: 'warning',
      detail: `deferred to the canary and not yet measured on ${stage.min_observations} candidate missions: ${outstandingDimensions.join(', ')}`,
    });
  }
  return {
    stage_index: stage.index,
    status,
    candidate,
    baseline,
    sample_size: candidate.samples,
    window_ms: windowMs,
    confidence: candidate.success_rate_lower_bound,
    findings,
    dimension_evidence: dimensionEvidence,
    outstanding_dimensions: outstandingDimensions,
  };
}

export interface RolloutDecisionInput {
  policy: RolloutPolicy;
  stageIndex: number;
  health: StageHealth;
  now: string;
  paused: boolean;
}

/**
 * Turn one health read into the next rollout move. Nothing here writes; the
 * plane applies the decision to the durable stage row.
 */
export function decideRollout(input: RolloutDecisionInput): RolloutDecision {
  const { policy, stageIndex, health } = input;
  const reasons: string[] = [];
  const stage = policy.stages.find((candidate) => candidate.index === stageIndex);
  if (!stage) {
    return { kind: 'hold', stage_index: stageIndex, reasons: [`stage ${stageIndex} is not in the stored policy`], automatic: false };
  }
  if (policy.expires_at && Date.parse(input.now) >= Date.parse(policy.expires_at)) {
    return { kind: 'expire', stage_index: stageIndex, reasons: [`the rollout expired at ${policy.expires_at}`], automatic: true };
  }
  if (input.paused) {
    return { kind: 'hold', stage_index: stageIndex, reasons: ['the rollout is paused'], automatic: false };
  }
  if (health.status === 'insufficient_observations') {
    return {
      kind: 'hold',
      stage_index: stageIndex,
      reasons: ['insufficient observations: a stage never advances on silence', ...health.findings.map((finding) => finding.code)],
      automatic: false,
    };
  }
  if (health.status === 'breached') {
    reasons.push(...health.findings.filter((finding) => finding.severity === 'critical').map((finding) => finding.code));
    if (policy.auto_rollback) {
      return { kind: 'rollback', stage_index: stageIndex, reasons, automatic: true };
    }
    return { kind: 'pause', stage_index: stageIndex, reasons: [...reasons, 'the policy does not authorize an automatic rollback'], automatic: true };
  }
  if (health.status === 'degraded') {
    return {
      kind: 'pause',
      stage_index: stageIndex,
      reasons: health.findings.map((finding) => finding.code),
      automatic: true,
    };
  }
  const last = policy.stages.reduce((highest, candidate) => (candidate.index > highest ? candidate.index : highest), stageIndex);
  if (stageIndex < last) {
    return { kind: 'advance', stage_index: stageIndex, reasons: [`stage "${stage.name}" passed every declared threshold`], automatic: true };
  }
  return { kind: 'retain', stage_index: stageIndex, reasons: ['the final stage passed every declared threshold'], automatic: true };
}
