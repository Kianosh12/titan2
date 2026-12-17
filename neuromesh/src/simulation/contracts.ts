/**
 * Stage 5 P3 — simulation and validation contracts.
 *
 * Data shapes plus pure validators, like every contract module here: no store,
 * no clock, no model call. The engine that walks them is `./engine.ts`; the
 * evaluator that judges a run is `./validation.ts`.
 *
 * Two rules are encoded in the types rather than checked at runtime:
 *
 * - a decision can never carry `activates: true`, so a validation result has no
 *   path to the organization pointer;
 * - a synthetic observation is a distinct `execution_kind`, so it can never be
 *   read back as a historical or executed result.
 */

/** The literal every decision carries: simulation never activates. */
export const SIMULATION_NEVER_ACTIVATES = false as const;

export const SIMULATION_CONTRACT_VERSION = 'sim-v1';
export const EVALUATION_PROTOCOL_VERSION = 1;
export const SCENARIO_CONTRACT_VERSION = 1;

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

export const SCENARIO_KINDS = ['historical_replay', 'benchmark', 'synthetic_fixture'] as const;
export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

/**
 * Calibration data may tune a candidate, evaluation data judges it, and holdout
 * data is opened only for a final protocol that declares it. The split is data,
 * so leakage is a detectable misuse rather than a convention.
 */
export const SCENARIO_SPLITS = ['calibration', 'evaluation', 'holdout'] as const;
export type ScenarioSplit = (typeof SCENARIO_SPLITS)[number];

export const SIMULATION_DIMENSIONS = [
  'mission_success',
  'verification',
  'coverage',
  'reliability',
  'latency',
  'cost',
  'collaboration_overhead',
  'provenance',
  'regression',
  'robustness',
] as const;
export type SimulationDimension = (typeof SIMULATION_DIMENSIONS)[number];

/** Which higher-level dimension each measured quantity belongs to. */
export const METRIC_DIMENSIONS: Readonly<Record<string, SimulationDimension>> = Object.freeze({
  success_rate: 'mission_success',
  completion_quality: 'mission_success',
  verified_evidence_rate: 'verification',
  verification_independence: 'verification',
  capability_coverage: 'coverage',
  specialty_coverage: 'coverage',
  error_rate: 'reliability',
  recovery_rate: 'reliability',
  latency_ms: 'latency',
  inference_cost_usd: 'cost',
  tool_cost_usd: 'cost',
  handoffs_per_task: 'collaboration_overhead',
  route_fanout: 'collaboration_overhead',
  provenance_quality: 'provenance',
  regression_count: 'regression',
  lost_capabilities: 'regression',
  robustness_score: 'robustness',
});

export type MetricId = keyof typeof METRIC_DIMENSIONS & string;

/** Where a number came from. `synthetic` is never evidence of real behaviour. */
export const OBSERVATION_SOURCES = ['replayed_evidence', 'computed', 'projection', 'synthetic'] as const;
export type ObservationSource = (typeof OBSERVATION_SOURCES)[number];

export interface ScenarioCriterion {
  criterion_id: string;
  description: string;
  metric: MetricId;
  comparator: 'at_least' | 'at_most';
  threshold: number;
}

export interface ScenarioRequirement {
  capability_id: string;
  specialty_id: string | null;
}

/** Recorded inputs a replay scenario is rebuilt from; never invented here. */
export interface ScenarioEvidenceSource {
  source: 'mission_evidence' | 'mission_task_state' | 'benchmark_catalog' | 'fixture';
  refs: string[];
  recorded_at: string;
}

export interface SyntheticFixture {
  metric: MetricId;
  baseline: number;
  candidate: number;
  unit: string;
}

export interface SimulationScenario {
  scenario_id: string;
  contract_version: number;
  version: number;
  kind: ScenarioKind;
  split: ScenarioSplit;
  title: string;
  objective: string;
  initial_conditions: string[];
  constraints: string[];
  success_criteria: ScenarioCriterion[];
  required: ScenarioRequirement[];
  verification: { mode: 'replay' | 'test' | 'artifact' | 'manual'; checks: string[] };
  evidence: ScenarioEvidenceSource | null;
  /** Synthetic inputs, present only on `synthetic_fixture` scenarios. */
  fixture: SyntheticFixture[] | null;
  seed: number;
}

export interface ScenarioSet {
  set_id: string;
  contract_version: number;
  version: number;
  digest: string;
  scenarios: SimulationScenario[];
  splits: Record<ScenarioSplit, number>;
  created_at: string;
}

export function isScenarioKind(value: unknown): value is ScenarioKind {
  return typeof value === 'string' && (SCENARIO_KINDS as readonly string[]).includes(value);
}

export function isScenarioSplit(value: unknown): value is ScenarioSplit {
  return typeof value === 'string' && (SCENARIO_SPLITS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Arms, protocol
// ---------------------------------------------------------------------------

export type Arm = 'baseline' | 'candidate';

/** One organization under comparison. `payload` is bytes, never a pointer. */
export interface OrganizationArm {
  arm: Arm;
  organization_version: string;
  digest: string;
  payload: unknown;
}

export interface DimensionRule {
  dimension: SimulationDimension;
  primary: boolean;
  /** Minimum improvement (in metric units) that counts as better than noise. */
  min_effect: number;
  /** Largest tolerated regression; anything beyond it fails the gate. */
  max_regression: number;
}

/**
 * Declared before the run and hashed into its manifest. Weights live here so a
 * candidate cannot be re-weighted into a win after the numbers are visible.
 */
export interface EvaluationProtocol {
  protocol_id: string;
  version: number;
  contract_version: string;
  declared_at: string;
  dimensions: DimensionRule[];
  gates: {
    min_evaluation_scenarios: number;
    max_regressions: number;
    require_primary_measurable: boolean;
    allow_synthetic_only: boolean;
    holdout_required: boolean;
  };
  uncertainty: { bootstrap_samples: number; confidence: number };
  /** The set the protocol opens for the run: calibration is never a judge. */
  judging_splits: ScenarioSplit[];
}

export function protocolDigestInput(protocol: EvaluationProtocol): Record<string, unknown> {
  return {
    protocol_id: protocol.protocol_id,
    version: protocol.version,
    dimensions: protocol.dimensions,
    gates: protocol.gates,
    uncertainty: protocol.uncertainty,
    judging_splits: protocol.judging_splits,
  };
}

// ---------------------------------------------------------------------------
// Runs and trials
// ---------------------------------------------------------------------------

export const EXECUTION_KINDS = ['executed', 'replayed', 'projected', 'synthetic', 'unsupported'] as const;
export type ExecutionKind = (typeof EXECUTION_KINDS)[number];

export const RUN_STATUSES = ['queued', 'running', 'paused', 'completed', 'failed', 'cancelled'] as const;
export type SimulationRunStatus = (typeof RUN_STATUSES)[number];

export interface MetricObservation {
  metric: MetricId;
  value: number | null;
  unit: string;
  measurable: boolean;
  /** Why a value is absent; required whenever `measurable` is false. */
  reason: string | null;
  source: ObservationSource;
}

export interface SimulationTrial {
  trial_id: string;
  run_id: string;
  scenario_id: string;
  arm: Arm;
  execution_kind: ExecutionKind;
  status: 'completed' | 'failed' | 'skipped';
  metrics: MetricObservation[];
  limitations: string[];
  error: string | null;
  retries: number;
  started_at: string;
  finished_at: string | null;
}

export interface SimulationEvidence {
  evidence_id: string;
  source: 'replayed_mission' | 'computed_benchmark' | 'synthetic_fixture' | 'protocol';
  refs: string[];
  independent: boolean;
  notes: string[];
}

/** The complete, auditable manifest of one simulation run. */
export interface SimulationRun {
  run_id: string;
  contract_version: string;
  proposal_id: string;
  proposal_version: number;
  parent_organization_version: string;
  candidate_organization_version: string;
  candidate_digest: string;
  /** The exact candidate bytes the run judged, kept so a resume re-runs the same comparison. */
  candidate_document: unknown;
  scenario_set_id: string;
  scenario_set_version: number;
  scenario_set_digest: string;
  evaluation_protocol_id: string;
  evaluation_protocol_version: number;
  evaluation_protocol_digest: string;
  /** The protocol as declared, kept in the manifest so a report can always be re-derived. */
  evaluation_protocol: EvaluationProtocol;
  /** The exact scenario set the run used, kept so a re-run needs no live re-derivation. */
  scenario_set: ScenarioSet;
  evaluator: { id: string; version: string };
  seed: number;
  execution: { concurrency: number; retries: number; timeout_ms: number };
  status: SimulationRunStatus;
  started_at: string;
  finished_at: string | null;
  results: { trials: number; completed: number; failed: number; skipped: number; unmeasurable: number };
  evidence: SimulationEvidence[];
  limitations: string[];
  errors: string[];
  reproducible: boolean;
  revision: number;
}

export interface SimulationRunDraft {
  run_id: string;
  proposal_id: string;
  proposal_version: number;
  parent_organization_version: string;
  candidate_organization_version: string;
  candidate_digest: string;
  candidate_document: unknown;
  scenario_set: ScenarioSet;
  protocol: EvaluationProtocol;
  evaluator: { id: string; version: string };
  seed: number;
  concurrency: number;
  retries: number;
  timeout_ms: number;
  started_at: string;
  revision: number;
}

// ---------------------------------------------------------------------------
// Comparison and validation
// ---------------------------------------------------------------------------

export interface SeriesSummary {
  n: number;
  mean: number;
  median: number;
  p10: number;
  p90: number;
  stdev: number;
}

export interface DimensionComparison {
  dimension: SimulationDimension;
  primary: boolean;
  baseline: SeriesSummary | null;
  candidate: SeriesSummary | null;
  paired_differences: number;
  mean_difference: number;
  ci_low: number;
  ci_high: number;
  wins: number;
  losses: number;
  ties: number;
  unmeasurable: number;
  direction: 'higher_is_better' | 'lower_is_better';
  effect: number;
  verdict: 'better' | 'worse' | 'unchanged' | 'unmeasurable';
}

export interface PairedComparison {
  comparison_id: string;
  contract_version: string;
  run_id: string;
  scenario_set_digest: string;
  protocol_digest: string;
  pairs: number;
  dimensions: DimensionComparison[];
  regressions: SimulationDimension[];
  unmeasurable: SimulationDimension[];
  improved: SimulationDimension[];
  seed: number;
}

export interface ValidationFinding {
  dimension: SimulationDimension;
  verdict: DimensionComparison['verdict'];
  effect: number;
  reason: string;
}

export interface ValidationReport {
  report_id: string;
  contract_version: string;
  run_id: string;
  proposal_id: string;
  verdict: 'passed' | 'failed' | 'insufficient_evidence';
  findings: ValidationFinding[];
  regressions: ValidationFinding[];
  unmeasurable: SimulationDimension[];
  uncertainty: { confidence: number; bootstrap_samples: number; widest_ci: number };
  limitations: string[];
  evidence_refs: string[];
  execution_mix: Record<ExecutionKind, number>;
  created_at: string;
}

/**
 * The auditable output of validation. `activates` is the literal `false`, and
 * `outcome` is advice: the P2 authorization gate stays the only way forward.
 */
export interface ValidationDecision {
  decision_id: string;
  contract_version: string;
  run_id: string;
  proposal_id: string;
  report_id: string;
  outcome: 'validate' | 'reject' | 'defer';
  reason: string;
  actor: { kind: 'system'; id: string };
  activates: typeof SIMULATION_NEVER_ACTIVATES;
  created_at: string;
}

/** Which direction is better for a dimension, fixed by the contract. */
export const DIMENSION_DIRECTION: Readonly<Record<SimulationDimension, 'higher_is_better' | 'lower_is_better'>> = Object.freeze({
  mission_success: 'higher_is_better',
  verification: 'higher_is_better',
  coverage: 'higher_is_better',
  reliability: 'higher_is_better',
  latency: 'lower_is_better',
  cost: 'lower_is_better',
  collaboration_overhead: 'lower_is_better',
  provenance: 'higher_is_better',
  regression: 'lower_is_better',
  robustness: 'higher_is_better',
});

// ---------------------------------------------------------------------------
// Validation of inputs
// ---------------------------------------------------------------------------

export class SimulationError extends Error {
  constructor(
    readonly code:
      | 'invalid_request'
      | 'invalid_scenario'
      | 'holdout_leakage'
      | 'protocol_not_declared'
      | 'incomplete_run'
      | 'revision_conflict'
      | 'unsupported_scenario',
    message: string,
  ) {
    super(message);
    this.name = 'SimulationError';
  }
}

/**
 * A scenario that cannot be re-run from its declared inputs is not a scenario.
 * The checks are deliberately about evidence, not about prose.
 */
export function assertScenario(scenario: SimulationScenario): void {
  const fail = (why: string): never => {
    throw new SimulationError('invalid_scenario', `${scenario.scenario_id}: ${why}`);
  };
  if (!scenario.scenario_id.trim()) fail('has no id');
  if (!isScenarioKind(scenario.kind)) fail(`has unknown kind "${String(scenario.kind)}"`);
  if (!isScenarioSplit(scenario.split)) fail(`has unknown split "${String(scenario.split)}"`);
  if (!Number.isInteger(scenario.version) || scenario.version < 1) fail('has no version');
  if (!Number.isInteger(scenario.seed)) fail('has no seed, so a replay could not be repeated');
  if (scenario.success_criteria.length === 0) fail('declares no success criteria');
  for (const criterion of scenario.success_criteria) {
    if (!METRIC_DIMENSIONS[criterion.metric]) fail(`criterion "${criterion.criterion_id}" measures an unknown metric`);
    if (!Number.isFinite(criterion.threshold)) fail(`criterion "${criterion.criterion_id}" has no threshold`);
  }
  if (scenario.kind === 'historical_replay') {
    if (!scenario.evidence || scenario.evidence.source === 'fixture') fail('a historical replay needs recorded mission evidence');
    if (scenario.fixture) fail('a historical replay may not carry synthetic fixture data');
  }
  if (scenario.kind === 'synthetic_fixture' && !scenario.fixture) fail('a synthetic fixture needs its declared inputs');
  if (scenario.kind === 'benchmark' && !scenario.evidence) fail('a benchmark needs the catalog it measures');
}

/**
 * Holdout data may only appear in a run whose protocol declares it, and never
 * in a scenario the candidate was tuned on.
 */
export function assertNoHoldoutLeakage(input: {
  scenarios: readonly SimulationScenario[];
  protocol: Pick<EvaluationProtocol, 'judging_splits'>;
  tuned_scenario_ids?: readonly string[];
}): void {
  const tuned = new Set(input.tuned_scenario_ids ?? []);
  for (const scenario of input.scenarios) {
    if (tuned.has(scenario.scenario_id) && scenario.split === 'holdout') {
      throw new SimulationError('holdout_leakage', `${scenario.scenario_id} is holdout data the candidate was tuned on`);
    }
    if (scenario.split === 'holdout' && !input.protocol.judging_splits.includes('holdout')) {
      throw new SimulationError('holdout_leakage', `${scenario.scenario_id} is holdout data and the protocol does not open it`);
    }
  }
}

/**
 * A protocol is only a protocol if it was fixed before the run. `declared_at`
 * must precede `run_started_at`, so weights cannot be chosen after the result.
 */
export function assertProtocolDeclaredFirst(protocol: EvaluationProtocol, runStartedAt: string): void {
  const declared = Date.parse(protocol.declared_at);
  const started = Date.parse(runStartedAt);
  if (Number.isNaN(declared)) throw new SimulationError('protocol_not_declared', 'the protocol has no declaration time');
  if (Number.isNaN(started)) throw new SimulationError('invalid_request', 'the run has no start time');
  if (declared > started) {
    throw new SimulationError('protocol_not_declared', `the protocol was declared at ${protocol.declared_at}, after the run began`);
  }
}

/** A run that has not finished cleanly is never reported as a success. */
export function runSucceeded(run: Pick<SimulationRun, 'status' | 'results' | 'errors'>): boolean {
  return run.status === 'completed' && run.results.failed === 0 && run.results.skipped === 0 && run.errors.length === 0;
}
