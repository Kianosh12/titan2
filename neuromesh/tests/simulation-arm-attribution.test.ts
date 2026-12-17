/**
 * Stage 5 P3 — arm attribution.
 *
 * `collaborationOverhead(baseline, candidate)` returns a pair keyed by role.
 * The executor used to index that pair by its own arm label, so the baseline
 * arm reported the candidate organization's route fanout and every paired
 * delta collapsed to zero. These cases pin the corrected attribution where the
 * defect lived — the real executor and the comparison a run actually produces —
 * not only at the library helper.
 */
import { describe, expect, it } from 'vitest';
import { SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';
import {
  NeuromeshScenarioExecutor,
  benchmarkScenario,
  defineScenarioSet,
  runSimulation,
  validateRun,
  type EvaluationProtocol,
  type OrganizationArm,
  type ScenarioExecutor,
  type SimulationDimension,
  type SimulationRunDraft,
  type TrialOutcome,
} from '../src/simulation/index.js';

const AT = '2026-12-10T20:00:00.000Z';
const DECLARED = '2026-12-10T19:00:00.000Z';
const TEAM = TEAMS[0]!;

function protocol(dimensions: readonly SimulationDimension[]): EvaluationProtocol {
  return {
    protocol_id: 'test.arm-attribution',
    version: 1,
    contract_version: 'sim-v1',
    declared_at: DECLARED,
    dimensions: dimensions.map((dimension) => ({ dimension, primary: true, min_effect: 0, max_regression: 0 })),
    gates: {
      min_evaluation_scenarios: 1,
      max_regressions: 0,
      require_primary_measurable: true,
      allow_synthetic_only: false,
      holdout_required: false,
    },
    uncertainty: { bootstrap_samples: 64, confidence: 0.9 },
    judging_splits: ['evaluation'],
  };
}

/** Every team enabled; `route: null` is the parent's shape (one route per team). */
function payload(route: string | null): Record<string, unknown> {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: TEAMS.map((team) => ({ domain: team.domain, enabled: true, route, analysis_level: null })),
      },
    ],
  };
}

function arm(name: 'baseline' | 'candidate', route: string | null): OrganizationArm {
  return { arm: name, organization_version: `org_${name}`, digest: `${name}-digest`, payload: payload(route) };
}

async function draftFor(scenarioIds: readonly string[], chosen: EvaluationProtocol): Promise<SimulationRunDraft> {
  const required = SPECIALTIES.filter((profile) => profile.team === TEAM.key).flatMap((profile) =>
    profile.families.map((family) => ({ capability_id: `cap_${family}`, specialty_id: profile.id })),
  );
  const set = await defineScenarioSet({
    set_id: 'set_arm_attribution',
    version: 1,
    scenarios: scenarioIds.map((id) =>
      benchmarkScenario({
        scenario_id: id,
        title: `Catalog coverage — ${id}`,
        objective: 'Measure how many routes the organization fans a team capability set across.',
        required,
        split: 'evaluation',
        catalog_refs: SPECIALTIES.filter((profile) => profile.team === TEAM.key).map((profile) => profile.id),
        created_at: AT,
      }),
    ),
    created_at: AT,
  });
  return {
    run_id: 'sim_arm_attribution',
    proposal_id: 'prp_arm_attribution',
    proposal_version: 1,
    parent_organization_version: 'org_baseline',
    candidate_organization_version: 'org_candidate',
    candidate_digest: 'candidate-digest',
    candidate_document: payload('freepi:particle'),
    scenario_set: set,
    protocol: chosen,
    evaluator: { id: 'test.arm-attribution', version: '1.0.0' },
    seed: 11,
    concurrency: 2,
    retries: 0,
    timeout_ms: 1000,
    started_at: AT,
    revision: 0,
  };
}

function fanout(outcome: Awaited<ReturnType<typeof runSimulation>>, name: 'baseline' | 'candidate'): number | null {
  const trial = outcome.trials.find((entry) => entry.arm === name);
  if (!trial) throw new Error(`no ${name} trial`);
  const metric = trial.metrics.find((entry) => entry.metric === 'route_fanout');
  return metric?.value ?? null;
}

/** A scripted executor: emits declared metrics per arm, no organization read. */
class DeclaredExecutor implements ScenarioExecutor {
  readonly id = 'test.declared';
  readonly version = '1.0.0';

  constructor(private readonly values: (arm: 'baseline' | 'candidate') => Record<string, number>) {}

  supports(): boolean {
    return true;
  }

  async execute(input: Parameters<ScenarioExecutor['execute']>[0]): Promise<TrialOutcome> {
    const values = this.values(input.arm);
    return {
      execution_kind: 'executed',
      status: 'completed',
      metrics: Object.entries(values).map(([metric, value]) => ({
        metric: metric as never,
        value,
        unit: 'ratio',
        measurable: true,
        reason: null,
        source: 'computed',
      })),
      limitations: [],
      error: null,
    };
  }
}

describe('P3 arm attribution', () => {
  it('reports each arm route fanout from that arm own organization', async () => {
    const chosen = protocol(['coverage', 'regression', 'collaboration_overhead']);
    const outcome = await runSimulation({
      draft: await draftFor(['scn_fanout'], chosen),
      baseline: arm('baseline', null),
      candidate: arm('candidate', 'freepi:particle'),
      executor: new NeuromeshScenarioExecutor(),
    });

    expect(TEAMS.length).toBeGreaterThanOrEqual(10);
    expect(fanout(outcome, 'baseline')).toBe(TEAMS.length);
    expect(fanout(outcome, 'candidate')).toBe(1);
    const coverage = outcome.trials.map((trial) => trial.metrics.find((entry) => entry.metric === 'capability_coverage')?.value);
    expect(coverage).toEqual([1, 1]);
    expect(outcome.run.status).toBe('completed');
  });

  it('carries the directional effect into the paired comparison and the verdict', async () => {
    const chosen = protocol(['coverage', 'regression', 'collaboration_overhead']);
    const outcome = await runSimulation({
      draft: await draftFor(['scn_fanout'], chosen),
      baseline: arm('baseline', null),
      candidate: arm('candidate', 'freepi:particle'),
      executor: new NeuromeshScenarioExecutor(),
    });

    const dimension = outcome.comparison.dimensions.find((entry) => entry.dimension === 'collaboration_overhead');
    expect(dimension?.verdict).toBe('better');
    expect(dimension?.mean_difference).toBe(TEAMS.length - 1);
    expect(dimension?.ci_low).toBeGreaterThan(0);
    expect(dimension?.wins).toBe(1);
    expect(dimension?.losses).toBe(0);

    const verdict = validateRun({ run: outcome.run, comparison: outcome.comparison, protocol: chosen, trials: outcome.trials, created_at: AT });
    expect(verdict.report.verdict).toBe('passed');
    expect(verdict.decision.outcome).toBe('validate');
    expect(verdict.report.regressions).toEqual([]);
  });

  it('leaves a genuine tie unchanged', async () => {
    const chosen = protocol(['coverage', 'regression', 'collaboration_overhead']);
    const outcome = await runSimulation({
      draft: await draftFor(['scn_fanout'], chosen),
      baseline: arm('baseline', null),
      candidate: arm('candidate', null),
      executor: new NeuromeshScenarioExecutor(),
    });

    const dimension = outcome.comparison.dimensions.find((entry) => entry.dimension === 'collaboration_overhead');
    expect(dimension?.verdict).toBe('unchanged');
    expect(dimension?.mean_difference).toBe(0);
    expect(dimension?.effect).toBe(0);

    const verdict = validateRun({ run: outcome.run, comparison: outcome.comparison, protocol: chosen, trials: outcome.trials, created_at: AT });
    expect(verdict.report.verdict).toBe('failed');
    expect(verdict.decision.outcome).toBe('reject');
  });

  it('still refuses acceptance when another mandatory dimension regresses', async () => {
    const chosen = protocol(['mission_success', 'coverage', 'regression', 'collaboration_overhead']);
    const outcome = await runSimulation({
      draft: await draftFor(['scn_fanout'], chosen),
      baseline: arm('baseline', null),
      candidate: arm('candidate', 'freepi:particle'),
      executor: new DeclaredExecutor((name) => ({
        success_rate: name === 'baseline' ? 1 : 0.5,
        capability_coverage: 1,
        lost_capabilities: 0,
        route_fanout: name === 'baseline' ? 10 : 1,
      })),
    });

    const overhead = outcome.comparison.dimensions.find((entry) => entry.dimension === 'collaboration_overhead');
    expect(overhead?.verdict).toBe('better');
    const success = outcome.comparison.dimensions.find((entry) => entry.dimension === 'mission_success');
    expect(success?.verdict).toBe('worse');

    const verdict = validateRun({ run: outcome.run, comparison: outcome.comparison, protocol: chosen, trials: outcome.trials, created_at: AT });
    expect(verdict.report.verdict).toBe('failed');
    expect(verdict.decision.outcome).toBe('reject');
    expect(verdict.report.regressions.map((entry) => entry.dimension)).toEqual(['mission_success']);
  });
});
