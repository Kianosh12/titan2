/**
 * Stage 5 P3 — the scenario system.
 *
 * A scenario is a re-runnable description of a run: its inputs, the criteria it
 * is judged against and where its evidence came from. Three kinds, kept apart
 * on purpose:
 *
 * - `historical_replay` rebuilds a mission from what was actually recorded;
 * - `benchmark` measures an organization against the authored catalog;
 * - `synthetic_fixture` exists to test the engine and is never evidence of how
 *   the organization behaves.
 *
 * Calibration, evaluation and holdout scenarios are separated by `split`, so
 * using tuned data to judge a candidate is a detectable error.
 */
import { canonicalJson, digestOf } from '../durable/canonical.js';
import type { MissionTaskRecord } from '../evolution/observations.js';
import {
  SCENARIO_CONTRACT_VERSION,
  SimulationError,
  assertScenario,
  type SimulationScenario,
  type ScenarioCriterion,
  type ScenarioRequirement,
  type ScenarioSet,
  type ScenarioSplit,
  type SyntheticFixture,
} from './contracts.js';

export interface MissionScenarioOptions {
  split: ScenarioSplit;
  version?: number;
  /** Mission ids to exclude: data the candidate was calibrated on. */
  exclude_roots?: readonly string[];
}

function uniqueRequirements(records: readonly MissionTaskRecord[]): ScenarioRequirement[] {
  const seen = new Map<string, ScenarioRequirement>();
  for (const record of records) {
    if (!record.capability) continue;
    const key = `${record.capability}|${record.specialty ?? ''}`;
    if (!seen.has(key)) seen.set(key, { capability_id: record.capability, specialty_id: record.specialty });
  }
  return [...seen.values()].sort((a, b) => `${a.capability_id}|${a.specialty_id}`.localeCompare(`${b.capability_id}|${b.specialty_id}`));
}

/**
 * One replay scenario per mission, built from its persisted task rows. The
 * scenario carries references to those rows; the executor replays them. Nothing
 * about the mission's outcome is invented here.
 */
export function missionScenario(
  missionId: string,
  records: readonly MissionTaskRecord[],
  options: MissionScenarioOptions,
): SimulationScenario {
  const rows = records.filter((record) => record.mission_id === missionId);
  if (rows.length === 0) throw new SimulationError('invalid_scenario', `no recorded rows for mission ${missionId}`);
  const excluded = new Set(options.exclude_roots ?? []);
  if (rows.some((row) => excluded.has(row.root_id))) {
    throw new SimulationError('holdout_leakage', `mission ${missionId} is calibration data and cannot be scored`);
  }
  const recordedAt = rows.map((row) => row.recorded_at).sort().at(-1) ?? new Date(0).toISOString();
  const criteria: ScenarioCriterion[] = [
    { criterion_id: 'success', description: 'tasks that reached completed', metric: 'success_rate', comparator: 'at_least', threshold: 0.8 },
    { criterion_id: 'verified', description: 'evidence that is not quarantined', metric: 'verified_evidence_rate', comparator: 'at_least', threshold: 0.5 },
    { criterion_id: 'coverage', description: 'recorded capabilities the enabled organization carries', metric: 'capability_coverage', comparator: 'at_least', threshold: 0.9 },
  ];
  return {
    scenario_id: `scn_replay_${missionId.replace(/[^A-Za-z0-9_.-]/g, '-')}`,
    contract_version: SCENARIO_CONTRACT_VERSION,
    version: options.version ?? 1,
    kind: 'historical_replay',
    split: options.split,
    title: `Replay of mission ${missionId}`,
    objective: 'Rebuild what this mission actually did and judge an organization against the work it required.',
    initial_conditions: [
      `mission ${missionId}`,
      `${rows.length} recorded task rows`,
      `${new Set(rows.map((row) => row.root_id)).size} attempt roots`,
    ],
    constraints: ['replayed from stored rows only', 'a candidate arm is projected from its organization document, never re-executed'],
    success_criteria: criteria,
    required: uniqueRequirements(rows),
    verification: { mode: 'replay', checks: ['mission_task_state rows exist', 'evidence references are recorded'] },
    evidence: { source: 'mission_evidence', refs: [...new Set(rows.map((row) => `${row.mission_id}/${row.task_id}`))].sort(), recorded_at: recordedAt },
    fixture: null,
    seed: 1,
  };
}

export interface BenchmarkScenarioInput {
  scenario_id: string;
  title: string;
  objective: string;
  required: ScenarioRequirement[];
  split: ScenarioSplit;
  version?: number;
  catalog_refs: string[];
  created_at: string;
}

/**
 * A benchmark scenario is judged on the catalog, not on a mission: both arms are
 * measured by the same computation over their own organization document.
 */
export function benchmarkScenario(input: BenchmarkScenarioInput): SimulationScenario {
  return {
    scenario_id: input.scenario_id,
    contract_version: SCENARIO_CONTRACT_VERSION,
    version: input.version ?? 1,
    kind: 'benchmark',
    split: input.split,
    title: input.title,
    objective: input.objective,
    initial_conditions: ['canonical engineering catalog', `${input.required.length} declared requirements`],
    constraints: ['measured from the organization document', 'no mission is executed'],
    success_criteria: [
      { criterion_id: 'coverage', description: 'required capabilities carried by enabled teams', metric: 'capability_coverage', comparator: 'at_least', threshold: 1 },
      { criterion_id: 'regression', description: 'capabilities lost against the parent organization', metric: 'lost_capabilities', comparator: 'at_most', threshold: 0 },
    ],
    required: [...input.required],
    verification: { mode: 'artifact', checks: ['organization document parses', 'catalog carries every declared capability'] },
    evidence: { source: 'benchmark_catalog', refs: [...input.catalog_refs], recorded_at: input.created_at },
    fixture: null,
    seed: 7,
  };
}

export interface SyntheticScenarioInput {
  scenario_id: string;
  title: string;
  split: ScenarioSplit;
  fixtures: SyntheticFixture[];
  version?: number;
}

/**
 * A fixture for testing the engine's arithmetic and its refusal paths. It is
 * labelled synthetic everywhere it appears and cannot be the only evidence a
 * validation decision rests on.
 */
export function syntheticScenario(input: SyntheticScenarioInput): SimulationScenario {
  return {
    scenario_id: input.scenario_id,
    contract_version: SCENARIO_CONTRACT_VERSION,
    version: input.version ?? 1,
    kind: 'synthetic_fixture',
    split: input.split,
    title: input.title,
    objective: 'Exercise the simulation engine with declared inputs.',
    initial_conditions: ['declared fixture, no mission'],
    constraints: ['synthetic: not evidence of real behaviour'],
    success_criteria: input.fixtures.map((fixture, index) => ({
      criterion_id: `fixture_${index}`,
      description: `declared ${fixture.metric}`,
      metric: fixture.metric,
      comparator: 'at_least',
      threshold: fixture.baseline,
    })),
    required: [],
    verification: { mode: 'manual', checks: ['declared fixture values'] },
    evidence: { source: 'fixture', refs: [input.scenario_id], recorded_at: new Date(0).toISOString() },
    fixture: [...input.fixtures],
    seed: 3,
  };
}

/** Group mission rows by mission id, sorted for a stable scenario order. */
export function groupByMission(records: readonly MissionTaskRecord[]): Map<string, MissionTaskRecord[]> {
  const grouped = new Map<string, MissionTaskRecord[]>();
  for (const record of records) {
    grouped.set(record.mission_id, [...(grouped.get(record.mission_id) ?? []), record]);
  }
  return new Map([...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Freeze a set of scenarios into one versioned, digested artifact. Every run
 * names this digest, so a comparison can be reproduced from the exact scenarios
 * it used.
 */
export async function defineScenarioSet(input: {
  set_id: string;
  version: number;
  scenarios: readonly SimulationScenario[];
  created_at: string;
}): Promise<ScenarioSet> {
  for (const scenario of input.scenarios) assertScenario(scenario);
  const ids = new Set<string>();
  for (const scenario of input.scenarios) {
    if (ids.has(scenario.scenario_id)) throw new SimulationError('invalid_scenario', `duplicate scenario id ${scenario.scenario_id}`);
    ids.add(scenario.scenario_id);
  }
  const splits: Record<ScenarioSplit, number> = { calibration: 0, evaluation: 0, holdout: 0 };
  for (const scenario of input.scenarios) splits[scenario.split] += 1;
  const digest = await digestOf(canonicalJson({
    set_id: input.set_id,
    version: input.version,
    scenarios: input.scenarios,
  }));
  return {
    set_id: input.set_id,
    contract_version: SCENARIO_CONTRACT_VERSION,
    version: input.version,
    digest,
    scenarios: [...input.scenarios],
    splits,
    created_at: input.created_at,
  };
}

/** The scenarios a judging run may open, in a stable order. */
export function judgingScenarios(set: ScenarioSet, splits: readonly ScenarioSplit[]): SimulationScenario[] {
  return set.scenarios
    .filter((scenario) => splits.includes(scenario.split))
    .sort((a, b) => a.scenario_id.localeCompare(b.scenario_id));
}
