/**
 * Stage 5 P3 — paired comparison.
 *
 * Baseline and candidate are matched scenario by scenario, never pooled: a
 * candidate that is better on the hard scenarios but worse on the easy ones is
 * visible here, and a regression cannot be averaged away. Uncertainty is a
 * seeded bootstrap so a rerun of the same numbers gives the same interval.
 */
import {
  DIMENSION_DIRECTION,
  METRIC_DIMENSIONS,
  SIMULATION_CONTRACT_VERSION,
  type DimensionComparison,
  type DimensionRule,
  type EvaluationProtocol,
  type PairedComparison,
  type SeriesSummary,
  type SimulationDimension,
  type SimulationRun,
  type SimulationTrial,
} from './contracts.js';

/** Deterministic PRNG (mulberry32) so bootstrap intervals are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let result = state;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

export function summarize(values: readonly number[]): SeriesSummary | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((total, value) => total + value, 0) / n;
  const variance = sorted.reduce((total, value) => total + (value - mean) ** 2, 0) / n;
  const quantile = (q: number): number => {
    if (n === 1) return sorted[0]!;
    const position = (n - 1) * q;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) return sorted[lower]!;
    return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
  };
  return {
    n,
    mean,
    median: quantile(0.5),
    p10: quantile(0.1),
    p90: quantile(0.9),
    stdev: Math.sqrt(variance),
  };
}

function bootstrapCi(values: readonly number[], samples: number, confidence: number, seed: number): { low: number; high: number } {
  if (values.length === 0) return { low: 0, high: 0 };
  if (values.length === 1) return { low: values[0]!, high: values[0]! };
  const random = mulberry32(seed);
  const means: number[] = [];
  for (let sample = 0; sample < samples; sample += 1) {
    let total = 0;
    for (let index = 0; index < values.length; index += 1) {
      total += values[Math.floor(random() * values.length)]!;
    }
    means.push(total / values.length);
  }
  means.sort((a, b) => a - b);
  const alpha = (1 - confidence) / 2;
  const at = (q: number): number => means[Math.min(means.length - 1, Math.max(0, Math.round((means.length - 1) * q)))]!;
  return { low: at(alpha), high: at(1 - alpha) };
}

/** Dimension aggregate for one arm on one scenario: the mean of its metrics. */
function dimensionValue(trial: SimulationTrial | undefined, dimension: SimulationDimension): number | null {
  if (!trial || trial.status !== 'completed') return null;
  const values = trial.metrics
    .filter((metric) => metric.measurable && metric.value !== null && (METRIC_DIMENSIONS[metric.metric] ?? null) === dimension)
    .map((metric) => metric.value as number);
  if (values.length === 0) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function ruleFor(protocol: EvaluationProtocol, dimension: SimulationDimension): DimensionRule {
  return (
    protocol.dimensions.find((rule) => rule.dimension === dimension) ?? {
      dimension,
      primary: false,
      min_effect: 0,
      max_regression: 0,
    }
  );
}

/** Every dimension the protocol judges, plus any the trials measured. */
function dimensionsUnderTest(protocol: EvaluationProtocol, trials: readonly SimulationTrial[]): SimulationDimension[] {
  const dimensions = new Set<SimulationDimension>(protocol.dimensions.map((rule) => rule.dimension));
  for (const trial of trials) {
    for (const metric of trial.metrics) {
      const dimension = METRIC_DIMENSIONS[metric.metric];
      if (dimension) dimensions.add(dimension);
    }
  }
  return [...dimensions].sort();
}

export interface CompareInput {
  run: SimulationRun;
  trials: readonly SimulationTrial[];
  protocol: EvaluationProtocol;
}

/**
 * Match every scenario's baseline trial with its candidate trial. A scenario
 * that only one arm completed counts as unmeasurable, not as a win.
 */
export async function compareRun(input: CompareInput): Promise<PairedComparison> {
  const baseline = new Map<string, SimulationTrial>();
  const candidate = new Map<string, SimulationTrial>();
  for (const trial of input.trials) {
    if (trial.arm === 'baseline') baseline.set(trial.scenario_id, trial);
    else candidate.set(trial.scenario_id, trial);
  }
  const scenarioIds = [...new Set([...baseline.keys(), ...candidate.keys()])].sort();
  const dimensions: DimensionComparison[] = [];

  for (const dimension of dimensionsUnderTest(input.protocol, input.trials)) {
    const rule = ruleFor(input.protocol, dimension);
    const direction = DIMENSION_DIRECTION[dimension];
    const sign = direction === 'higher_is_better' ? 1 : -1;
    const baselineValues: number[] = [];
    const candidateValues: number[] = [];
    const deltas: number[] = [];
    let unmeasurable = 0;

    for (const scenarioId of scenarioIds) {
      const base = dimensionValue(baseline.get(scenarioId), dimension);
      const cand = dimensionValue(candidate.get(scenarioId), dimension);
      if (base === null || cand === null) {
        unmeasurable += 1;
        continue;
      }
      baselineValues.push(base);
      candidateValues.push(cand);
      deltas.push(sign * (cand - base));
    }

    const wins = deltas.filter((delta) => delta > 1e-12).length;
    const losses = deltas.filter((delta) => delta < -1e-12).length;
    const ties = deltas.length - wins - losses;
    const meanDifference = deltas.length === 0 ? 0 : deltas.reduce((total, delta) => total + delta, 0) / deltas.length;
    const ci = bootstrapCi(
      deltas,
      input.protocol.uncertainty.bootstrap_samples,
      input.protocol.uncertainty.confidence,
      `${input.run.seed}:${dimension}`.split('').reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7),
    );
    const regressed = deltas.length > 0 && deltas.some((delta) => delta < -Math.abs(rule.max_regression));
    const improved = deltas.length > 0 && deltas.every((delta) => delta > rule.min_effect);
    const verdict: DimensionComparison['verdict'] =
      deltas.length === 0 ? 'unmeasurable' : regressed ? 'worse' : improved && meanDifference > rule.min_effect ? 'better' : 'unchanged';

    dimensions.push({
      dimension,
      primary: rule.primary,
      baseline: summarize(baselineValues),
      candidate: summarize(candidateValues),
      paired_differences: deltas.length,
      mean_difference: meanDifference,
      ci_low: ci.low,
      ci_high: ci.high,
      wins,
      losses,
      ties,
      unmeasurable,
      direction,
      effect: meanDifference,
      verdict,
    });
  }

  const regressions = dimensions.filter((entry) => entry.verdict === 'worse').map((entry) => entry.dimension);
  const unmeasurableDimensions = dimensions.filter((entry) => entry.verdict === 'unmeasurable').map((entry) => entry.dimension);
  const improved = dimensions.filter((entry) => entry.verdict === 'better').map((entry) => entry.dimension);

  return {
    comparison_id: `cmp_${input.run.run_id}`.replace(/[^A-Za-z0-9_.-]/g, '-'),
    contract_version: SIMULATION_CONTRACT_VERSION,
    run_id: input.run.run_id,
    scenario_set_digest: input.run.scenario_set_digest,
    protocol_digest: input.run.evaluation_protocol_digest,
    pairs: scenarioIds.length,
    dimensions,
    regressions,
    unmeasurable: unmeasurableDimensions,
    improved,
    seed: input.run.seed,
  };
}
