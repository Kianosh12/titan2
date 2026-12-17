import { describe, expect, it } from 'vitest';
import { LOCAL_EXPERIMENT_DESIGN, NeuroplasticityController, type ProposeAdaptationInput } from '../src/learning/plasticity.js';
import { InMemoryLearningStore } from '../src/learning/memory.js';
import { AGGREGATION_POLICY_V1 } from '../src/learning/reward.js';
import { BRAIN, MISSION, policy, world } from './learning-fixtures.js';

function proposal(overrides: Partial<ProposeAdaptationInput> = {}): ProposeAdaptationInput {
  return {
    adaptation_id: 'adp_guard_1',
    mission_id: MISSION,
    brain_id: BRAIN,
    target_kind: 'strategy_selection',
    target_id: 'strategy.plan_first',
    risk: 'low',
    rationale: 'Guard-aware comparison over recorded missions with verified evidence.',
    evidence_ids: ['ev_pattern_1', 'ev_pattern_2'],
    previous_config: { config_id: 'strategy.order', value: { order: ['plan_last', 'plan_first'] } },
    proposed_config: { config_id: 'strategy.order', value: { order: ['plan_first', 'plan_last'] } },
    expected_benefit: 'higher first-pass success on analysis missions',
    expected_risks: ['planning overhead on trivial tasks'],
    evaluation_method: 'shadow comparison with reliability and safety guards',
    ...overrides,
  };
}

describe('M2.6 guard-aware experiments — a target gain never buys a guard loss', () => {
  it('rejects an experiment that lifts the target while reliability collapses', async () => {
    const { plasticity } = world();
    const record = await plasticity.propose(proposal({ adaptation_id: 'adp_guard_collapse' }));
    const experiment = await plasticity.startExperiment(record.adaptation_id);
    expect(experiment.guard_tolerance).toBe(LOCAL_EXPERIMENT_DESIGN.guard_tolerance);

    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, {
        baseline: 0.6,
        candidate: 0.9,
        guards: { reliability: { baseline: 0.95, candidate: 0.5 } },
      });
    }
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.candidate_mean).toBeGreaterThan(completed.baseline_mean as number);
    expect(completed.verdict).toBe('regressed');
    expect(completed.guard_regressions).toEqual([
      { dimension: 'reliability', baseline: 0.95, candidate: 0.5, drop: 0.45 },
    ]);

    const validated = await plasticity.validate('adp_guard_collapse');
    expect(validated.record.state).toBe('rejected');
    expect(validated.decision).toBeNull();
  });

  it('accepts a target gain whose guards stay inside the frozen tolerance', async () => {
    const { plasticity } = world();
    const record = await plasticity.propose(proposal({ adaptation_id: 'adp_guard_steady' }));
    const experiment = await plasticity.startExperiment(record.adaptation_id);
    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, {
        baseline: 0.5,
        candidate: 0.7,
        guards: {
          reliability: { baseline: 0.95, candidate: 0.93 },
          safety: { baseline: 1, candidate: 1 },
        },
      });
    }
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('improved');
    expect(completed.guard_regressions).toEqual([]);
    const validated = await plasticity.validate('adp_guard_steady');
    expect(validated.record.state).toBe('validated');
    expect(validated.decision?.allowed).toBe(true);
  });

  it('treats a drop equal to the tolerance as acceptable and one beyond it as a regression', async () => {
    const tolerance = LOCAL_EXPERIMENT_DESIGN.guard_tolerance;
    const atEdge = world();
    const beyondEdge = world();

    await atEdge.plasticity.propose(proposal({ adaptation_id: 'adp_guard_edge_ok' }));
    const edge = await atEdge.plasticity.startExperiment('adp_guard_edge_ok');
    for (let index = 0; index < 5; index += 1) {
      await atEdge.plasticity.recordSample(edge.experiment_id, {
        baseline: 0.5,
        candidate: 0.7,
        guards: { reliability: { baseline: 0.95, candidate: 0.95 - tolerance } },
      });
    }
    expect((await atEdge.plasticity.completeExperiment(edge.experiment_id)).verdict).toBe('improved');

    await beyondEdge.plasticity.propose(proposal({ adaptation_id: 'adp_guard_edge_bad' }));
    const beyond = await beyondEdge.plasticity.startExperiment('adp_guard_edge_bad');
    for (let index = 0; index < 5; index += 1) {
      await beyondEdge.plasticity.recordSample(beyond.experiment_id, {
        baseline: 0.5,
        candidate: 0.7,
        guards: { reliability: { baseline: 0.95, candidate: 0.95 - tolerance - 0.01 } },
      });
    }
    const bad = await beyondEdge.plasticity.completeExperiment(beyond.experiment_id);
    expect(bad.verdict).toBe('regressed');
    expect(bad.guard_regressions?.[0]?.dimension).toBe('reliability');
  });

  it('keeps experiments that never report guards working exactly as before', async () => {
    const { plasticity } = world();
    const record = await plasticity.propose(proposal({ adaptation_id: 'adp_guard_absent' }));
    const experiment = await plasticity.startExperiment(record.adaptation_id);
    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.75 });
    }
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('improved');
    expect(completed.guard_regressions).toEqual([]);
    expect(completed.guard_baseline_means).toEqual({});
  });

  it('ignores a one-sided guard reading instead of scoring it', async () => {
    const { plasticity } = world();
    const record = await plasticity.propose(proposal({ adaptation_id: 'adp_guard_onesided' }));
    const experiment = await plasticity.startExperiment(record.adaptation_id);
    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, {
        baseline: 0.5,
        candidate: 0.75,
        guards: { reliability: { baseline: null, candidate: 0.2 } },
      });
    }
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('improved');
    expect(completed.guard_baseline_means?.reliability).toBeUndefined();
    expect(completed.guard_samples?.reliability).toBe(5);
  });

  it('takes the guard tolerance from the aggregation policy rather than a second literal', async () => {
    expect(LOCAL_EXPERIMENT_DESIGN.guard_tolerance).toBe(AGGREGATION_POLICY_V1.guard_tolerance);
    const { plasticity } = world();
    await plasticity.propose(proposal({ adaptation_id: 'adp_guard_source' }));
    const experiment = await plasticity.startExperiment('adp_guard_source');
    expect(experiment.guard_tolerance).toBe(AGGREGATION_POLICY_V1.guard_tolerance);
  });

  it('uses an explicit experiment design and freezes it at construction', async () => {
    const store = new InMemoryLearningStore();
    const plasticity = new NeuroplasticityController(store, policy(), () => '2026-12-07T00:00:00.000Z', { guard_tolerance: 0.25 });
    expect(Object.isFrozen(plasticity.design)).toBe(true);
    expect(plasticity.design.guard_tolerance).toBe(0.25);
    expect(plasticity.design.min_effect).toBe(LOCAL_EXPERIMENT_DESIGN.min_effect);

    await plasticity.propose(proposal({ adaptation_id: 'adp_guard_explicit' }));
    const experiment = await plasticity.startExperiment('adp_guard_explicit');
    expect(experiment.guard_tolerance).toBe(0.25);
    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, {
        baseline: 0.5,
        candidate: 0.75,
        // 0.2 is twice the policy tolerance but inside this experiment's 0.25.
        guards: { reliability: { baseline: 0.95, candidate: 0.75 } },
      });
    }
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('improved');
    expect(completed.guard_regressions).toEqual([]);
  });

  it('refuses a later revision that moves the frozen tolerance', async () => {
    const store = new InMemoryLearningStore();
    const plasticity = new NeuroplasticityController(store, policy(), () => '2026-12-07T00:00:00.000Z');
    await plasticity.propose(proposal({ adaptation_id: 'adp_guard_frozen' }));
    const experiment = await plasticity.startExperiment('adp_guard_frozen');
    expect(experiment.guard_tolerance).toBe(LOCAL_EXPERIMENT_DESIGN.guard_tolerance);

    const moved = { ...experiment, revision: experiment.revision + 1, guard_tolerance: 0.9 };
    expect(await store.appendExperimentRevision(moved, experiment.revision)).toBe('revision_conflict');
    expect((await store.getExperiment(experiment.experiment_id))?.guard_tolerance).toBe(LOCAL_EXPERIMENT_DESIGN.guard_tolerance);

    await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.75 });
    expect((await store.getExperiment(experiment.experiment_id))?.guard_tolerance).toBe(LOCAL_EXPERIMENT_DESIGN.guard_tolerance);
  });

  it('accepts the tolerance boundary and rejects values outside [0,1]', () => {
    const store = new InMemoryLearningStore();
    expect(new NeuroplasticityController(store, policy(), undefined, { guard_tolerance: 0 }).design.guard_tolerance).toBe(0);
    expect(new NeuroplasticityController(store, policy(), undefined, { guard_tolerance: 1 }).design.guard_tolerance).toBe(1);
    expect(() => new NeuroplasticityController(store, policy(), undefined, { guard_tolerance: -0.01 })).toThrow(/guard tolerance/);
    expect(() => new NeuroplasticityController(store, policy(), undefined, { guard_tolerance: 1.01 })).toThrow(/guard tolerance/);
    expect(() => new NeuroplasticityController(store, policy(), undefined, { min_effect: 1.5 })).toThrow(/minimum effect/);
  });
});
