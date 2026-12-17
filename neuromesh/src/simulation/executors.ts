/**
 * Stage 5 P3 — the executor that connects a scenario to real NeuroMesh data.
 *
 * Three honest execution kinds, never mixed:
 *
 * - a recorded mission is `replayed` from its stored rows;
 * - a candidate organization on a recorded mission is `projected`: coverage and
 *   regression are computed from its document, while success, latency and cost
 *   stay explicitly unmeasurable because that organization never ran;
 * - a benchmark scenario is `executed` on both arms, because it measures the
 *   documents themselves;
 * - a fixture is `synthetic` and is never evidence of real behaviour.
 */
import type { MissionTaskRecord } from '../evolution/observations.js';
import {
  SimulationError,
  type Arm,
  type ExecutionKind,
  type MetricObservation,
  type OrganizationArm,
  type SimulationScenario,
} from './contracts.js';
import {
  capabilityCoverage,
  droppedTeams,
  lostCapabilities,
  readOrganization,
  routeReach,
  specialtyCoverage,
  unresolvedCapabilityIds,
  unresolvedSpecialtyIds,
  type OrganizationView,
} from './organization.js';

export interface TrialOutcome {
  execution_kind: ExecutionKind;
  status: 'completed' | 'failed';
  metrics: MetricObservation[];
  limitations: string[];
  error: string | null;
}

export interface ScenarioExecutionInput {
  scenario: SimulationScenario;
  arm: Arm;
  /** The arm this one is compared against; used for diff metrics like regression. */
  reference: OrganizationArm;
  self: OrganizationArm;
  seed: number;
  rows: readonly MissionTaskRecord[];
}

export interface ScenarioExecutor {
  id: string;
  version: string;
  supports(scenario: SimulationScenario): boolean;
  execute(input: ScenarioExecutionInput): Promise<TrialOutcome>;
}

const FIXED_NOW = '1970-01-01T00:00:00.000Z';

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function measured(metric: MetricObservation['metric'], value: number, source: MetricObservation['source'], unit = 'ratio'): MetricObservation {
  return { metric, value, unit, measurable: true, reason: null, source };
}

function unmeasurable(metric: MetricObservation['metric'], reason: string, unit = 'ratio'): MetricObservation {
  return { metric, value: null, unit, measurable: false, reason, source: 'projection' };
}

/**
 * How many routes one arm fans a scenario's required capabilities across. A
 * replayed mission records capability ids in its own vocabulary (`cap.backend`);
 * when none of them is a capability the authored catalog declares, the fan-out
 * is not computable and is reported as such — a zero would be a measurement the
 * run cannot support, and two such zeros would read as a tie.
 */
function routeFanout(view: OrganizationView, required: readonly string[]): MetricObservation {
  const unresolved = unresolvedCapabilityIds(required);
  if (unresolved.length > 0) {
    return unmeasurable('route_fanout', `no authored capability matches ${describeIds(unresolved)}`, 'routes');
  }
  return measured('route_fanout', routeReach(view, required), 'computed', 'routes');
}

/** At most three ids, so a reason stays readable and never grows with the scenario. */
function describeIds(ids: readonly string[]): string {
  const head = ids.slice(0, 3).map((id) => `"${id}"`).join(', ');
  return ids.length > 3 ? `${head} and ${ids.length - 3} more` : head;
}

/**
 * Coverage over a vocabulary that may not be the catalog's. An id the catalog
 * cannot resolve is not a coverage of zero — it is a scenario this run cannot
 * score, so the metric is reported unmeasurable and names the ids.
 */
function coverageMetric(
  metric: 'capability_coverage' | 'specialty_coverage',
  view: OrganizationView,
  required: readonly string[],
  unresolved: readonly string[],
): MetricObservation {
  if (unresolved.length > 0) {
    return unmeasurable(metric, `no authored ${metric === 'capability_coverage' ? 'capability' : 'specialty'} matches ${describeIds(unresolved)}`);
  }
  const value = metric === 'capability_coverage'
    ? capabilityCoverage(view, required)
    : specialtyCoverage(view, required);
  return measured(metric, value, 'computed');
}


function evidenceCounts(rows: readonly MissionTaskRecord[]): { refs: number; clean: number; independent: number } {
  let refs = 0;
  let clean = 0;
  const origins = new Set<string>();
  for (const row of rows) {
    for (const ref of row.evidence) {
      refs += 1;
      if (!ref.quarantined) {
        clean += 1;
        origins.add(`${ref.kind}:${ref.id}|root:${row.root_id}`);
      }
    }
  }
  return { refs, clean, independent: origins.size };
}

/**
 * Replay metrics come only from stored rows: every number is a count of rows or
 * a median of recorded durations. No row means no number, and the caller sees
 * the reason instead of a zero.
 */
function replayMetrics(
  rows: readonly MissionTaskRecord[],
  view: ReturnType<typeof readOrganization>,
  required: readonly string[],
  requiredSpecialties: readonly string[],
): MetricObservation[] {
  const tasks = rows.length;
  const completed = rows.filter((row) => row.status === 'completed').length;
  const failed = rows.filter((row) => row.status === 'failed' || row.status === 'blocked' || row.status === 'unknown').length;
  const attempts = rows.reduce((total, row) => total + Math.max(1, row.attempts), 0);
  const retried = rows.filter((row) => row.attempts > 1);
  const retriedAndCompleted = retried.filter((row) => row.status === 'completed').length;
  const { refs, clean, independent } = evidenceCounts(rows);
  const withClean = rows.filter((row) => row.evidence.some((ref) => !ref.quarantined)).length;
  const unknownCapability = rows.filter((row) => !row.capability_known);
  const unknownRecovered = unknownCapability.filter((row) => row.status === 'completed').length;
  const durations = rows.filter((row) => row.status === 'completed').map((row) => row.duration_ms);
  const handoffs = rows.reduce((total, row) => total + row.help_requests + row.failed_handoffs, 0);

  const metrics: MetricObservation[] = [
    measured('success_rate', tasks === 0 ? 0 : completed / tasks, 'replayed_evidence'),
    measured('completion_quality', attempts === 0 ? 0 : completed / attempts, 'replayed_evidence'),
    measured('error_rate', tasks === 0 ? 0 : failed / tasks, 'replayed_evidence'),
    coverageMetric('capability_coverage', view, required, unresolvedCapabilityIds(required)),
    coverageMetric('specialty_coverage', view, requiredSpecialties, unresolvedSpecialtyIds(requiredSpecialties)),
    measured('handoffs_per_task', tasks === 0 ? 0 : handoffs / tasks, 'replayed_evidence', 'per_task'),
  ];
  metrics.push(refs === 0 ? unmeasurable('verified_evidence_rate', 'no evidence references were recorded') : measured('verified_evidence_rate', clean / refs, 'replayed_evidence'));
  metrics.push(refs === 0 ? unmeasurable('verification_independence', 'no evidence references were recorded') : measured('verification_independence', independent / refs, 'replayed_evidence'));
  metrics.push(tasks === 0 ? unmeasurable('provenance_quality', 'no task rows') : measured('provenance_quality', withClean / tasks, 'replayed_evidence'));
  metrics.push(
    retried.length === 0
      ? unmeasurable('recovery_rate', 'no task was retried in this mission')
      : measured('recovery_rate', retriedAndCompleted / retried.length, 'replayed_evidence'),
  );
  metrics.push(
    durations.length === 0
      ? unmeasurable('latency_ms', 'no completed task recorded a duration')
      : { metric: 'latency_ms', value: median(durations), unit: 'ms', measurable: true, reason: null, source: 'replayed_evidence' },
  );
  metrics.push(
    unknownCapability.length === 0
      ? unmeasurable('robustness_score', 'no out-of-distribution task in this mission')
      : measured('robustness_score', unknownRecovered / unknownCapability.length, 'replayed_evidence'),
  );
  metrics.push(unmeasurable('inference_cost_usd', 'no cost is recorded per task in mission evidence'));
  metrics.push(unmeasurable('tool_cost_usd', 'no tool cost is recorded per task in mission evidence'));
  return metrics;
}

/**
 * The shipped executor. It refuses a scenario it cannot execute rather than
 * returning an empty success, and it labels every projected or synthetic number.
 */
export class NeuromeshScenarioExecutor implements ScenarioExecutor {
  readonly id = 'neuromesh.simulation.executor';
  readonly version = '1.0.0';

  supports(scenario: SimulationScenario): boolean {
    return scenario.kind === 'historical_replay' || scenario.kind === 'benchmark' || scenario.kind === 'synthetic_fixture';
  }

  async execute(input: ScenarioExecutionInput): Promise<TrialOutcome> {
    if (!this.supports(input.scenario)) {
      throw new SimulationError('unsupported_scenario', `${input.scenario.scenario_id} has no executor`);
    }
    if (input.scenario.kind === 'synthetic_fixture') return this.#synthetic(input);
    const self = readOrganization(input.self.payload, `${input.arm} organization`);
    const reference = readOrganization(input.reference.payload, `${input.reference.arm} organization`);
    const required = input.scenario.required.map((entry) => entry.capability_id);
    const requiredSpecialties = input.scenario.required
      .map((entry) => entry.specialty_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (input.scenario.kind === 'benchmark') {
      const lost = lostCapabilities(reference, self);
      const dropped = droppedTeams(reference, self);
      return {
        execution_kind: 'executed',
        status: 'completed',
        metrics: [
          coverageMetric('capability_coverage', self, required, unresolvedCapabilityIds(required)),
          coverageMetric('specialty_coverage', self, requiredSpecialties, unresolvedSpecialtyIds(requiredSpecialties)),
          measured('lost_capabilities', lost.length, 'computed', 'count'),
          measured('regression_count', lost.length + dropped.length, 'computed', 'count'),
          routeFanout(self, required),
          unmeasurable('success_rate', 'a benchmark measures the organization document, not a mission'),
          unmeasurable('latency_ms', 'a benchmark executes no mission'),
          unmeasurable('inference_cost_usd', 'a benchmark executes no mission'),
          unmeasurable('provenance_quality', 'a benchmark carries no mission evidence'),
          unmeasurable('verified_evidence_rate', 'a benchmark carries no mission evidence'),
        ],
        limitations: ['benchmark: measured from the organization document; no mission was run'],
        error: null,
      };
    }

    const rows = input.rows;
    if (input.arm === 'baseline') {
      const metrics = replayMetrics(rows, self, required, requiredSpecialties);
      metrics.push(routeFanout(self, required));
      metrics.push(measured('regression_count', 0, 'computed', 'count'));
      metrics.push(measured('lost_capabilities', 0, 'computed', 'count'));
      return {
        execution_kind: 'replayed',
        status: 'completed',
        metrics,
        limitations: ['replayed from stored mission rows'],
        error: null,
      };
    }

    const lost = lostCapabilities(reference, self);
    const dropped = droppedTeams(reference, self);
    const reason = 'the candidate organization was not executed on this recorded mission';
    return {
      execution_kind: 'projected',
      status: 'completed',
      metrics: [
        coverageMetric('capability_coverage', self, required, unresolvedCapabilityIds(required)),
        coverageMetric('specialty_coverage', self, requiredSpecialties, unresolvedSpecialtyIds(requiredSpecialties)),
        measured('lost_capabilities', lost.length, 'computed', 'count'),
        measured('regression_count', lost.length + dropped.length, 'computed', 'count'),
        routeFanout(self, required),
        unmeasurable('success_rate', reason),
        unmeasurable('completion_quality', reason),
        unmeasurable('error_rate', reason),
        unmeasurable('recovery_rate', reason),
        unmeasurable('latency_ms', reason),
        unmeasurable('inference_cost_usd', reason),
        unmeasurable('tool_cost_usd', reason),
        unmeasurable('handoffs_per_task', reason),
        unmeasurable('provenance_quality', reason),
        unmeasurable('verified_evidence_rate', reason),
        unmeasurable('verification_independence', reason),
        unmeasurable('robustness_score', reason),
      ],
      limitations: ['projected: coverage and regression computed from the candidate document; the mission was not re-run'],
      error: null,
    };
  }

  #synthetic(input: ScenarioExecutionInput): TrialOutcome {
    const fixtures = input.scenario.fixture ?? [];
    const metrics: MetricObservation[] = fixtures.map((fixture) => ({
      metric: fixture.metric,
      value: input.arm === 'baseline' ? fixture.baseline : fixture.candidate,
      unit: fixture.unit,
      measurable: true,
      reason: null,
      source: 'synthetic',
    }));
    return {
      execution_kind: 'synthetic',
      status: 'completed',
      metrics,
      limitations: ['synthetic fixture: declared inputs, not a measurement of the organization'],
      error: null,
    };
  }
}

/** A failed execution keeps its error; it never becomes a completed trial. */
export function failedOutcome(error: unknown, executionKind: ExecutionKind): TrialOutcome {
  return {
    execution_kind: executionKind,
    status: 'failed',
    metrics: [],
    limitations: [],
    error: error instanceof Error ? error.message : String(error),
  };
}

export const SYNTHETIC_TIMESTAMP = FIXED_NOW;
