import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPERIMENT_LIMITS, experimentConfidence } from '../src/learning/plasticity.js';
import { classifyActivation } from '../src/learning/governance.js';
import type { ProposeAdaptationInput } from '../src/learning/plasticity.js';
import { BRAIN, MISSION, NOW, policy, world } from './learning-fixtures.js';

function proposal(overrides: Partial<ProposeAdaptationInput> = {}): ProposeAdaptationInput {
  return {
    adaptation_id: 'adp_strategy_1',
    mission_id: MISSION,
    brain_id: BRAIN,
    target_kind: 'strategy_selection',
    target_id: 'strategy.plan_first',
    risk: 'low',
    rationale: 'Three verified successes support planning first under low-risk analysis.',
    evidence_ids: ['ev_pattern_1', 'ev_pattern_2'],
    previous_config: { config_id: 'strategy.order', value: { order: ['plan_last', 'plan_first'] } },
    proposed_config: { config_id: 'strategy.order', value: { order: ['plan_first', 'plan_last'] } },
    expected_benefit: 'higher first-pass success on analysis missions',
    expected_risks: ['planning overhead on trivial tasks'],
    evaluation_method: 'shadow comparison over five missions',
    ...overrides,
  };
}

async function improve(plasticity: ReturnType<typeof world>['plasticity'], experimentId: string, baseline: number, candidate: number, samples = 5) {
  let latest = null;
  for (let index = 0; index < samples; index += 1) {
    latest = await plasticity.recordSample(experimentId, { baseline, candidate });
  }
  return latest;
}

describe('M2.6 neuroplasticity — adaptation is evidential and reversible', () => {
  it('Scenario D: a low-risk improvement walks proposal → experiment → validation → activation → rollback', async () => {
    const { plasticity } = world();
    const record = await plasticity.propose(proposal());
    expect(record.state).toBe('proposed');
    expect(record.requires_approval).toBe(false);

    const experiment = await plasticity.startExperiment(record.adaptation_id);
    expect(experiment.state).toBe('running');
    expect(experiment.min_samples).toBe(5);

    await improve(plasticity, experiment.experiment_id, 0.5, 0.7);
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('improved');
    expect(completed.confidence).toBeGreaterThanOrEqual(0.6);

    const validated = await plasticity.validate(record.adaptation_id);
    expect(validated.record.state).toBe('validated');
    expect(validated.decision?.allowed).toBe(true);
    expect(validated.decision?.requires_approval).toBe(false);

    const activated = await plasticity.activate(record.adaptation_id);
    expect(activated.record.state).toBe('active');

    const reverted = await plasticity.rollback(record.adaptation_id, 'benefit did not hold in production');
    expect(reverted.state).toBe('reverted');
    expect(reverted.rollback_config.digest).toBe(reverted.previous_config.digest);
    expect(reverted.rollback_config.value).toEqual({ order: ['plan_last', 'plan_first'] });

    const history = await plasticity.history(record.adaptation_id);
    expect(history.map((entry) => entry.state)).toEqual(['proposed', 'experimental', 'validated', 'active', 'reverted']);
  });

  it('refuses a medium-risk activation until a governance approval exists', async () => {
    const { plasticity } = world();
    await plasticity.propose(proposal({ adaptation_id: 'adp_medium_1', risk: 'medium' }));
    const experiment = await plasticity.startExperiment('adp_medium_1');
    expect(experiment.shadow).toBe(true);
    await improve(plasticity, experiment.experiment_id, 0.4, 0.75);
    await plasticity.completeExperiment(experiment.experiment_id);
    const validated = await plasticity.validate('adp_medium_1');
    expect(validated.decision?.allowed).toBe(false);
    expect(validated.decision?.requires_approval).toBe(true);

    const denied = await plasticity.activate('adp_medium_1');
    expect(denied.record.state).toBe('validated');

    const approved = await plasticity.activate('adp_medium_1', {
      granted_by: 'human_operator',
      scope: 'activation',
      reason: 'reviewed shadow results',
      granted_at: NOW,
    });
    expect(approved.record.state).toBe('active');
    expect(approved.record.approved_by).toBe('human_operator');
  });

  it('never activates a high-risk change, even with an approval', async () => {
    const { plasticity } = world();
    await plasticity.propose(proposal({ adaptation_id: 'adp_high_1', risk: 'high' }));
    const experiment = await plasticity.startExperiment('adp_high_1');
    await improve(plasticity, experiment.experiment_id, 0.4, 0.9);
    await plasticity.completeExperiment(experiment.experiment_id);
    await plasticity.validate('adp_high_1');
    const result = await plasticity.activate('adp_high_1', {
      granted_by: 'human_operator',
      scope: 'high_risk',
      reason: 'attempt',
      granted_at: NOW,
    });
    expect(result.record.state).toBe('validated');
    expect(result.decision?.allowed).toBe(false);
    expect(result.decision?.reasons.join(' ')).toContain('high-risk');
  });

  it('an exhausted experiment budget ends as insufficient_sample, not failure', async () => {
    const { plasticity } = world();
    await plasticity.propose(proposal({ adaptation_id: 'adp_budget_1' }));
    const experiment = await plasticity.startExperiment('adp_budget_1', { ...DEFAULT_EXPERIMENT_LIMITS, max_iterations: 2 });
    await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.6 });
    await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.6 });
    const exhausted = await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.6 });
    expect(exhausted.state).toBe('budget_exhausted');
    expect(exhausted.verdict).toBe('insufficient_sample');
    const closed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(closed.verdict).toBe('insufficient_sample');
    expect(closed.state).toBe('completed');
  });

  it('rejects a regressed experiment instead of activating it', async () => {
    const { plasticity } = world();
    await plasticity.propose(proposal({ adaptation_id: 'adp_regress_1' }));
    const experiment = await plasticity.startExperiment('adp_regress_1');
    await improve(plasticity, experiment.experiment_id, 0.8, 0.5);
    const completed = await plasticity.completeExperiment(experiment.experiment_id);
    expect(completed.verdict).toBe('regressed');
    const outcome = await plasticity.validate('adp_regress_1');
    expect(outcome.record.state).toBe('rejected');
  });

  it('blocks a protected target and a proposal without evidence', async () => {
    const { plasticity } = world();
    await expect(
      plasticity.propose(proposal({ adaptation_id: 'adp_authority_1', target_kind: 'authority' as never })),
    ).rejects.toThrow(/cannot modify "authority"/);
    await expect(plasticity.propose(proposal({ adaptation_id: 'adp_empty_1', evidence_ids: [] }))).rejects.toThrow(/without evidence/);
  });

  it('prevents adaptation loops and honours the per-mission cap', async () => {
    const { plasticity } = world(policy({ max_adaptations_per_mission: 2 }));
    await plasticity.propose(proposal({ adaptation_id: 'adp_loop_1' }));
    await expect(plasticity.propose(proposal({ adaptation_id: 'adp_loop_2' }))).rejects.toThrow(/identical adaptation/);
    await plasticity.propose(proposal({ adaptation_id: 'adp_loop_3', proposed_config: { config_id: 'strategy.order', value: { order: ['x'] } } }));
    await expect(
      plasticity.propose(proposal({ adaptation_id: 'adp_loop_4', proposed_config: { config_id: 'strategy.order', value: { order: ['y'] } } })),
    ).rejects.toThrow(/2 adaptations/);
  });

  it('blocks a no-op proposal and a second experiment on the same change', async () => {
    const { plasticity } = world();
    await expect(
      plasticity.propose(
        proposal({
          adaptation_id: 'adp_noop_1',
          proposed_config: { config_id: 'strategy.order', value: { order: ['plan_last', 'plan_first'] } },
        }),
      ),
    ).rejects.toThrow(/identical to the current one/);
    await plasticity.propose(proposal({ adaptation_id: 'adp_twice_1' }));
    await plasticity.startExperiment('adp_twice_1');
    await expect(plasticity.startExperiment('adp_twice_1')).rejects.toThrow(/experimental/);
  });

  it('classifies activation from the record and the experiment only', () => {
    const base = {
      adaptation_id: 'adp_class_1',
      contract_version: '1.0.0',
      revision: 1,
      state: 'validated' as const,
      mission_id: MISSION,
      brain_id: BRAIN,
      target_kind: 'retrieval_policy' as const,
      target_id: 'retrieval.default',
      risk: 'low' as const,
      rationale: 'evidence',
      evidence_ids: ['ev_1'],
      previous_config: { config_id: 'a', revision: 1, digest: 'a', value: {} },
      proposed_config: { config_id: 'a', revision: 2, digest: 'b', value: {} },
      rollback_config: { config_id: 'a', revision: 1, digest: 'a', value: {} },
      expected_benefit: 'recall',
      expected_risks: [],
      evaluation_method: 'shadow',
      resource_impact: {},
      compatibility: { core_range: '^1.0.0', extension_ids: [] },
      requires_approval: false,
      approved_by: null,
      experiment_id: 'xpr_1',
      created_at: NOW,
      updated_at: NOW,
    };
    const learningPolicy = policy();
    expect(classifyActivation(base, learningPolicy, { verdict: 'improved', confidence: 0.8 }).allowed).toBe(true);
    expect(classifyActivation(base, learningPolicy, { verdict: 'inconclusive', confidence: 0.8 }).allowed).toBe(false);
    expect(classifyActivation(base, learningPolicy, { verdict: 'improved', confidence: 0.4 }).allowed).toBe(false);
    expect(classifyActivation(base, policy({ allow_low_risk_auto_activation: false }), { verdict: 'improved', confidence: 0.8 }).requires_approval).toBe(true);
  });

  it('publishes a bounded experiment confidence', () => {
    expect(experimentConfidence(null, 0.6, 3, 5)).toBe(0);
    expect(experimentConfidence(0.5, 0.6, 2, 5)).toBeLessThanOrEqual(0.45);
    expect(experimentConfidence(0.5, 0.9, 100, 5)).toBeLessThanOrEqual(0.95);
    expect(experimentConfidence(0.5, 0.9, 100, 5)).toBeGreaterThan(experimentConfidence(0.5, 0.51, 100, 5));
  });
});
