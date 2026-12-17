/**
 * Stage 5 P3 — simulation engine and validator behaviour.
 *
 * Every assertion here is about what a run may and may not claim: the same
 * inputs on both arms, a reproducible replay, holdout data kept out of judging,
 * regressions visible beside improvements, incomplete evidence named instead of
 * averaged away, and a decision that can never activate anything.
 */
import { describe, expect, it } from 'vitest';
import type { MissionTaskRecord } from '../src/evolution/observations.js';
import {
  SimulationControl,
  SimulationError,
  NeuromeshScenarioExecutor,
  assertNoHoldoutLeakage,
  assertProtocolDeclaredFirst,
  compareRun,
  defineScenarioSet,
  missionScenario,
  runSimulation,
  runSucceeded,
  summarize,
  syntheticScenario,
  validateRun,
  type EvaluationProtocol,
  type OrganizationArm,
  type ScenarioExecutor,
  type SimulationRunDraft,
  type SimulationTrial,
  type TrialOutcome,
} from '../src/simulation/index.js';

const AT = '2026-12-10T20:00:00.000Z';
const DECLARED = '2026-12-10T19:00:00.000Z';

function protocol(overrides: Partial<EvaluationProtocol> = {}): EvaluationProtocol {
  return {
    protocol_id: 'test.protocol',
    version: 1,
    contract_version: 'sim-v1',
    declared_at: DECLARED,
    dimensions: [
      { dimension: 'coverage', primary: true, min_effect: 0.01, max_regression: 0.02 },
      { dimension: 'regression', primary: true, min_effect: 0, max_regression: 0 },
      { dimension: 'latency', primary: false, min_effect: 0, max_regression: 0 },
    ],
    gates: {
      min_evaluation_scenarios: 1,
      max_regressions: 0,
      require_primary_measurable: true,
      allow_synthetic_only: false,
      holdout_required: false,
    },
    uncertainty: { bootstrap_samples: 64, confidence: 0.9 },
    judging_splits: ['evaluation'],
    ...overrides,
  };
}

function organization(input: { disable?: string[]; route?: string } = {}): Record<string, unknown> {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: ['network-engineering', 'backend-distributed-systems', 'quality-engineering'].map((domain) => ({
          domain,
          enabled: !(input.disable ?? []).includes(domain),
          route: input.route ?? 'freepi:particle',
          analysis_level: null,
        })),
      },
    ],
  };
}

function arm(name: 'baseline' | 'candidate', payload: Record<string, unknown>): OrganizationArm {
  return { arm: name, organization_version: `org_${name}`, digest: `${name}-digest`, payload };
}

function record(overrides: Partial<MissionTaskRecord> = {}): MissionTaskRecord {
  return {
    mission_id: 'msn_sim',
    task_id: 'tsk_1',
    plan_version: 1,
    agent_id: 'backend.api',
    team: 'backend-distributed-systems',
    specialty: 'backend.api-design',
    capability: 'cap_backend',
    status: 'completed',
    attempts: 1,
    duration_ms: 100,
    evidence: [{ kind: 'mission_evidence', id: 'ev_1', mission_id: 'msn_sim', task_id: 'tsk_1', level: 'verified', quarantined: false, recorded_at: AT }],
    specialty_known: true,
    capability_known: true,
    help_requests: 0,
    failed_handoffs: 0,
    root_id: 'root_1',
    recorded_at: AT,
    ...overrides,
  };
}

async function draftFor(input: {
  scenarios: Parameters<typeof defineScenarioSet>[0]['scenarios'];
  protocol?: EvaluationProtocol;
  seed?: number;
  concurrency?: number;
  retries?: number;
  runId?: string;
}): Promise<SimulationRunDraft> {
  const set = await defineScenarioSet({ set_id: 'set_test', version: 1, scenarios: input.scenarios, created_at: AT });
  return {
    run_id: input.runId ?? 'sim_test_run',
    proposal_id: 'prp_test',
    proposal_version: 1,
    parent_organization_version: 'org_baseline',
    candidate_organization_version: 'org_candidate',
    candidate_digest: 'candidate-digest',
    candidate_document: organization(),
    scenario_set: set,
    protocol: input.protocol ?? protocol(),
    evaluator: { id: 'test.executor', version: '1.0.0' },
    seed: input.seed ?? 42,
    concurrency: input.concurrency ?? 2,
    retries: input.retries ?? 0,
    timeout_ms: 1000,
    started_at: AT,
    revision: 0,
  };
}

function fixtureScenario(id: string, coverage: { baseline: number; candidate: number }, regression = { baseline: 0, candidate: 0 }) {
  return syntheticScenario({
    scenario_id: id,
    title: `fixture ${id}`,
    split: 'evaluation',
    fixtures: [
      { metric: 'capability_coverage', baseline: coverage.baseline, candidate: coverage.candidate, unit: 'ratio' },
      { metric: 'regression_count', baseline: regression.baseline, candidate: regression.candidate, unit: 'count' },
    ],
  });
}

/** A scripted executor: deterministic, and able to fail on demand. */
class ScriptedExecutor implements ScenarioExecutor {
  readonly id = 'test.scripted';
  readonly version = '1.0.0';
  started = 0;
  peak = 0;
  #running = 0;
  calls: { scenario_id: string; arm: string; seed: number }[] = [];

  constructor(private readonly script: (input: { scenario_id: string; arm: string; attempt: number }) => TrialOutcome | 'throw') {}

  supports(): boolean {
    return true;
  }

  async execute(input: Parameters<ScenarioExecutor['execute']>[0]): Promise<TrialOutcome> {
    this.calls.push({ scenario_id: input.scenario.scenario_id, arm: input.arm, seed: input.seed });
    this.started += 1;
    this.#running += 1;
    this.peak = Math.max(this.peak, this.#running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    this.#running -= 1;
    const outcome = this.script({
      scenario_id: input.scenario.scenario_id,
      arm: input.arm,
      attempt: this.calls.filter((call) => call.scenario_id === input.scenario.scenario_id && call.arm === input.arm).length,
    });
    if (outcome === 'throw') throw new Error('scripted failure');
    return outcome;
  }
}

function outcome(metrics: { metric: Parameters<typeof measured>[0]; value: number }[]): TrialOutcome {
  return {
    execution_kind: 'executed',
    status: 'completed',
    metrics: metrics.map((entry) => measured(entry.metric, entry.value)),
    limitations: [],
    error: null,
  };
}

function measured(metric: 'capability_coverage' | 'regression_count' | 'latency_ms', value: number) {
  return { metric, value, unit: 'ratio', measurable: true, reason: null, source: 'computed' as const };
}

describe('simulation engine', () => {
  it('runs both arms on the identical scenario set with the same recorded seed', async () => {
    const scenarios = [fixtureScenario('scn_a', { baseline: 0.5, candidate: 0.9 })];
    const draft = await draftFor({ scenarios });
    const executor = new NeuromeshScenarioExecutor();
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor,
    });
    const perScenario = new Map<string, Set<string>>();
    for (const trial of result.trials) {
      const arms = perScenario.get(trial.scenario_id) ?? new Set<string>();
      arms.add(trial.arm);
      perScenario.set(trial.scenario_id, arms);
    }
    expect([...perScenario.values()].every((arms) => arms.size === 2)).toBe(true);
    expect(result.run.results.trials).toBe(2);
    expect(result.run.status).toBe('completed');
  });

  it('reproduces a replay with the same seed and withholds a success when the run did not finish', async () => {
    const rows = [
      record({ task_id: 'tsk_1' }),
      record({ task_id: 'tsk_2', status: 'failed', capability_known: false, root_id: 'root_2' }),
    ];
    const scenario = missionScenario('msn_sim', rows, { split: 'evaluation' });
    const set = await defineScenarioSet({ set_id: 'set_replay', version: 1, scenarios: [scenario], created_at: AT });
    const draft: SimulationRunDraft = { ...(await draftFor({ scenarios: [scenario] })), scenario_set: set, run_id: 'sim_replay' };

    const first = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new NeuromeshScenarioExecutor(),
      rows,
    });
    const second = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new NeuromeshScenarioExecutor(),
      rows,
    });
    expect(second.trials.map((trial) => trial.trial_id)).toEqual(first.trials.map((trial) => trial.trial_id));
    expect(second.trials.map((trial) => trial.metrics)).toEqual(first.trials.map((trial) => trial.metrics));

    const baselineTrial = first.trials.find((trial) => trial.arm === 'baseline')!;
    expect(baselineTrial.execution_kind).toBe('replayed');
    expect(baselineTrial.metrics.find((metric) => metric.metric === 'success_rate')?.value).toBe(0.5);

    const failing = new ScriptedExecutor(() => 'throw');
    const failed = await runSimulation({
      draft: { ...draft, run_id: 'sim_failed', retries: 0 },
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: failing,
      rows,
    });
    expect(failed.run.status).toBe('failed');
    expect(runSucceeded(failed.run)).toBe(false);
  });

  it('keeps holdout and calibration data out of judging and refuses a protocol declared after the run', async () => {
    const rows = [record()];
    const holdout = missionScenario('msn_sim', rows, { split: 'holdout' });
    expect(() => assertNoHoldoutLeakage({ scenarios: [holdout], protocol: { judging_splits: ['evaluation'] } })).toThrow(SimulationError);
    expect(() =>
      assertNoHoldoutLeakage({ scenarios: [holdout], protocol: { judging_splits: ['evaluation', 'holdout'] }, tuned_scenario_ids: [holdout.scenario_id] }),
    ).toThrow(/holdout data the candidate was tuned on/);

    const draft = await draftFor({ scenarios: [holdout] });
    await expect(
      runSimulation({
        draft,
        baseline: arm('baseline', organization()),
        candidate: arm('candidate', organization()),
        executor: new NeuromeshScenarioExecutor(),
        rows,
      }),
    ).rejects.toThrow(/holdout/);

    expect(() => assertProtocolDeclaredFirst(protocol({ declared_at: '2026-12-10T21:00:00.000Z' }), AT)).toThrow(/after the run began/);
  });

  it('reports a better, a worse and an unchanged candidate rather than a single average', async () => {
    const scenarios = [
      fixtureScenario('scn_up', { baseline: 0.4, candidate: 0.9 }),
      fixtureScenario('scn_flat', { baseline: 0.7, candidate: 0.7 }),
      fixtureScenario('scn_down', { baseline: 0.9, candidate: 0.4 }),
    ];
    const perScenario: Record<string, { baseline: number; candidate: number }> = {
      scn_up: { baseline: 0.4, candidate: 0.9 },
      scn_flat: { baseline: 0.7, candidate: 0.7 },
      scn_down: { baseline: 0.9, candidate: 0.4 },
    };
    const executor = new ScriptedExecutor((input) =>
      outcome([{ metric: 'capability_coverage', value: perScenario[input.scenario_id]![input.arm as 'baseline' | 'candidate'] }]),
    );
    const draft = await draftFor({ scenarios });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor,
    });
    const coverage = result.comparison.dimensions.find((entry) => entry.dimension === 'coverage')!;
    expect(coverage.wins).toBe(1);
    expect(coverage.losses).toBe(1);
    expect(coverage.ties).toBe(1);
    expect(coverage.verdict).toBe('worse');
    expect(result.comparison.regressions).toContain('coverage');
  });

  it('shows a regression in one dimension beside an improvement in another', async () => {
    const scenarios = [fixtureScenario('scn_mix', { baseline: 0.5, candidate: 0.95 }, { baseline: 0, candidate: 2 })];
    const executor = new ScriptedExecutor((input) =>
      outcome([
        { metric: 'capability_coverage', value: input.arm === 'baseline' ? 0.5 : 0.95 },
        { metric: 'regression_count', value: input.arm === 'baseline' ? 0 : 2 },
      ]),
    );
    const draft = await draftFor({ scenarios });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor,
    });
    const coverage = result.comparison.dimensions.find((entry) => entry.dimension === 'coverage')!;
    const regression = result.comparison.dimensions.find((entry) => entry.dimension === 'regression')!;
    expect(coverage.verdict).toBe('better');
    expect(regression.verdict).toBe('worse');
    expect(result.comparison.improved).toContain('coverage');
    expect(result.comparison.regressions).toContain('regression');

    const { report, decision } = validateRun({
      run: result.run,
      comparison: result.comparison,
      protocol: draft.protocol,
      trials: result.trials,
      created_at: AT,
    });
    expect(report.verdict).toBe('failed');
    expect(decision.outcome).toBe('reject');
    expect(decision.activates).toBe(false);
    expect(report.regressions.map((entry) => entry.dimension)).toContain('regression');
  });

  it('names incomplete evidence and shows the uncertainty instead of a point estimate', async () => {
    const rows = [record({ task_id: 'tsk_1', evidence: [] }), record({ task_id: 'tsk_2', evidence: [] })];
    const scenario = missionScenario('msn_sim', rows, { split: 'evaluation' });
    const draft = await draftFor({ scenarios: [scenario] });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new NeuromeshScenarioExecutor(),
      rows,
    });
    const candidateTrial = result.trials.find((trial) => trial.arm === 'candidate')!;
    expect(candidateTrial.metrics.find((metric) => metric.metric === 'success_rate')?.measurable).toBe(false);
    const verification = result.comparison.dimensions.find((entry) => entry.dimension === 'verification')!;
    expect(verification.verdict).toBe('unmeasurable');
    expect(result.comparison.unmeasurable).toContain('verification');

    const { report, decision } = validateRun({
      run: result.run,
      comparison: result.comparison,
      protocol: draft.protocol,
      trials: result.trials,
      created_at: AT,
    });
    expect(report.uncertainty.confidence).toBe(0.9);
    expect(report.uncertainty.widest_ci).toBeGreaterThanOrEqual(0);
    expect(report.limitations.join(' ')).toMatch(/projected|unmeasurable/);
    expect(['defer', 'reject']).toContain(decision.outcome);
  });

  it('does not count dependent evidence or a shared root as independent', async () => {
    const sharedRoot = [
      record({
        task_id: 'tsk_1',
        evidence: [
          { kind: 'mission_evidence', id: 'ev_same', mission_id: 'msn_sim', task_id: 'tsk_1', level: 'verified', quarantined: false, recorded_at: AT },
          { kind: 'mission_evidence', id: 'ev_dirty', mission_id: 'msn_sim', task_id: 'tsk_1', level: 'claimed', quarantined: true, recorded_at: AT },
        ],
      }),
      record({
        task_id: 'tsk_2',
        evidence: [
          { kind: 'mission_evidence', id: 'ev_same', mission_id: 'msn_sim', task_id: 'tsk_2', level: 'verified', quarantined: false, recorded_at: AT },
        ],
      }),
    ];
    const scenario = missionScenario('msn_sim', sharedRoot, { split: 'evaluation' });
    const draft = await draftFor({ scenarios: [scenario] });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new NeuromeshScenarioExecutor(),
      rows: sharedRoot,
    });
    const trial = result.trials.find((entry) => entry.arm === 'baseline')!;
    const verified = trial.metrics.find((metric) => metric.metric === 'verified_evidence_rate')!.value!;
    const independence = trial.metrics.find((metric) => metric.metric === 'verification_independence')!.value!;
    expect(verified).toBeCloseTo(2 / 3, 6);
    expect(independence).toBeCloseTo(1 / 3, 6);
    expect(independence).toBeLessThan(verified);
  });

  it('labels a synthetic run as synthetic and refuses to validate on fixtures alone', async () => {
    const scenario = syntheticScenario({
      scenario_id: 'scn_fixture',
      title: 'fixture',
      split: 'evaluation',
      fixtures: [{ metric: 'capability_coverage', baseline: 0.2, candidate: 0.8, unit: 'ratio' }],
    });
    const draft = await draftFor({ scenarios: [scenario], protocol: protocol({ dimensions: [{ dimension: 'coverage', primary: true, min_effect: 0.01, max_regression: 0 }] }) });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new NeuromeshScenarioExecutor(),
    });
    expect(result.trials.every((trial) => trial.execution_kind === 'synthetic')).toBe(true);
    const { report, decision } = validateRun({
      run: result.run,
      comparison: result.comparison,
      protocol: draft.protocol,
      trials: result.trials,
      created_at: AT,
    });
    expect(report.verdict).toBe('insufficient_evidence');
    expect(decision.outcome).toBe('defer');
  });

  it('runs scenarios in parallel without their results interfering', async () => {
    const scenarios = [1, 2, 3, 4, 5, 6].map((index) => fixtureScenario(`scn_${index}`, { baseline: index / 10, candidate: index / 10 }));
    const executor = new ScriptedExecutor((input) => {
      const index = Number(input.scenario_id.split('_')[1]);
      const value = input.arm === 'baseline' ? index / 10 : index / 10;
      return outcome([{ metric: 'capability_coverage', value }]);
    });
    const draft = await draftFor({ scenarios, concurrency: 3 });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor,
    });
    expect(executor.peak).toBeGreaterThan(1);
    expect(result.trials).toHaveLength(12);
    for (const trial of result.trials) {
      const index = Number(trial.scenario_id.split('_')[1]);
      expect(trial.metrics.find((metric) => metric.metric === 'capability_coverage')?.value).toBeCloseTo(index / 10, 6);
    }
    const sequential = await runSimulation({
      draft: { ...draft, run_id: 'sim_seq', concurrency: 1 },
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new ScriptedExecutor((input) => outcome([{ metric: 'capability_coverage', value: Number(input.scenario_id.split('_')[1]) / 10 }])),
    });
    expect(sequential.trials.map((trial) => trial.metrics)).toEqual(result.trials.map((trial) => trial.metrics));
  });

  it('retries a failed trial, then reuses the stored result instead of duplicating it', async () => {
    const scenarios = [fixtureScenario('scn_retry', { baseline: 0.3, candidate: 0.9 })];
    const flaky = new ScriptedExecutor((input) =>
      input.attempt === 1 && input.arm === 'baseline' ? 'throw' : outcome([{ metric: 'capability_coverage', value: input.arm === 'baseline' ? 0.3 : 0.9 }]),
    );
    const draft = await draftFor({ scenarios, retries: 1 });
    const first = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: flaky,
    });
    expect(first.run.status).toBe('completed');
    const retried = first.trials.find((trial) => trial.arm === 'baseline')!;
    expect(retried.retries).toBe(1);

    const stored: SimulationTrial[] = [...first.trials];
    const replayed = new ScriptedExecutor(() => outcome([{ metric: 'capability_coverage', value: 0.9 }]));
    const second = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: replayed,
      resumeTrials: stored,
    });
    expect(replayed.calls).toHaveLength(0);
    expect(second.trials.map((trial) => trial.trial_id)).toEqual(first.trials.map((trial) => trial.trial_id));
  });

  it('cancels a run without counting the unrun trials as results', async () => {
    const scenarios = [1, 2, 3, 4].map((index) => fixtureScenario(`scn_${index}`, { baseline: 0.5, candidate: 0.5 }));
    const control = new SimulationControl();
    let seen = 0;
    const executor = new ScriptedExecutor(() => {
      seen += 1;
      if (seen === 1) control.cancel();
      return outcome([{ metric: 'capability_coverage', value: 0.5 }]);
    });
    const draft = await draftFor({ scenarios, concurrency: 1 });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor,
      control,
    });
    expect(result.run.status).toBe('cancelled');
    expect(result.run.results.skipped).toBeGreaterThan(0);
    expect(runSucceeded(result.run)).toBe(false);
    expect(result.trials.every((trial) => trial.status === 'skipped' ? trial.error !== null : true)).toBe(true);
  });

  it('never touches the active organization and never activates through a decision', async () => {
    const baselinePayload = organization();
    const snapshot = JSON.stringify(baselinePayload);
    const scenarios = [fixtureScenario('scn_safe', { baseline: 0.3, candidate: 0.9 })];
    const executor = new ScriptedExecutor((input) =>
      outcome([
        { metric: 'capability_coverage', value: input.arm === 'baseline' ? 0.3 : 0.9 },
        { metric: 'regression_count', value: 0 },
      ]),
    );
    const draft = await draftFor({ scenarios });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', baselinePayload),
      candidate: arm('candidate', organization({ disable: ['quality-engineering'] })),
      executor,
    });
    expect(JSON.stringify(baselinePayload)).toBe(snapshot);
    const { report, decision } = validateRun({
      run: result.run,
      comparison: result.comparison,
      protocol: draft.protocol,
      trials: result.trials,
      created_at: AT,
    });
    expect(report.verdict).toBe('passed');
    expect(decision.outcome).toBe('validate');
    expect(decision.activates).toBe(false);
    expect(Object.keys(decision)).not.toContain('activation_grant');
  });
});

describe('paired statistics', () => {
  it('summarizes a distribution rather than only its mean', () => {
    const summary = summarize([1, 2, 3, 4, 100]);
    expect(summary?.n).toBe(5);
    expect(summary?.median).toBe(3);
    expect(summary!.p90).toBeGreaterThan(summary!.median);
    expect(summary!.stdev).toBeGreaterThan(0);
  });

  it('keeps a paired comparison stable across repeated evaluation of the same trials', async () => {
    const scenarios = [fixtureScenario('scn_a', { baseline: 0.4, candidate: 0.8 })];
    const draft = await draftFor({ scenarios });
    const result = await runSimulation({
      draft,
      baseline: arm('baseline', organization()),
      candidate: arm('candidate', organization()),
      executor: new ScriptedExecutor((input) => outcome([{ metric: 'capability_coverage', value: input.arm === 'baseline' ? 0.4 : 0.8 }])),
    });
    const again = await compareRun({ run: result.run, trials: result.trials, protocol: draft.protocol });
    expect(again.dimensions).toEqual(result.comparison.dimensions);
  });
});
