import { describe, expect, it } from 'vitest';
import { AGGREGATION_POLICY_V1, RewardLedger, aggregateVector, confidenceBand } from '../src/learning/reward.js';
import { dimension, MISSION, rewardObservation, world } from './learning-fixtures.js';

describe('M2.6 NeuroReward and integrity', () => {
  it('aggregates a clean multi-evaluator observation into a usable reward', async () => {
    const { rewards, store } = world();
    const assessment = await rewards.assess(rewardObservation());
    expect(assessment.record.flags).toEqual([]);
    expect(assessment.usable_for_learning).toBe(true);
    expect(assessment.record.aggregate).toBeGreaterThan(0);
    expect(assessment.record.aggregate).toBeLessThanOrEqual(1);
    expect(assessment.record.aggregate_vector.task_correctness).toBeCloseTo(0.27, 5);
    expect(await rewards.verify(assessment.record.reward_id, MISSION)).toMatchObject({ ok: true });
    const ledger = new RewardLedger(store);
    expect(await ledger.missionReward(MISSION)).toMatchObject({ samples: 1, excluded: 0 });
  });

  it('caps a claim with no independent evidence instead of accepting it', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 1, { independent: false, producer_kind: 'self', evaluator_id: 'brn_architect', supported_value: null }),
        ],
      }),
    );
    expect(assessment.record.flags).toContain('claimed_only');
    expect(assessment.record.dimensions.task_correctness).toBeLessThanOrEqual(AGGREGATION_POLICY_V1.claimed_value_cap);
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('refuses self-reward from the rewarded brain', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 1, {
            producer_kind: 'self',
            evaluator_id: 'brn_architect',
            evaluator_group: 'brn_architect',
            independent: false,
            supported_value: null,
          }),
        ],
      }),
    );
    expect(assessment.record.flags).toContain('self_reward');
    expect(assessment.record.dimensions.task_correctness).toBe(0);
    expect(assessment.blockers).toContain('self_reward');
  });

  it('reduces an unsupported value to the value the evidence supports', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 0.95, { supported_value: 0.3 }),
          dimension('goal_completion', 0.8, { evaluator_group: 'eval_secondary', evaluator_id: 'eval_secondary' }),
        ],
      }),
    );
    expect(assessment.record.flags).toContain('inflation');
    expect(assessment.record.dimensions.task_correctness).toBeCloseTo(0.3, 5);
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('detects a historical jump without fresh support', async () => {
    const { rewards } = world();
    await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 0.2, { evaluator_group: 'a', evaluator_id: 'a' }),
          dimension('goal_completion', 0.3, { evaluator_group: 'b', evaluator_id: 'b' }),
        ],
      }),
    );
    const jumped = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 0.97, { evaluator_group: 'a', evaluator_id: 'a' }),
          dimension('goal_completion', 0.3, { evaluator_group: 'b', evaluator_id: 'b' }),
        ],
      }),
    );
    expect(jumped.record.flags).toContain('inflation');
    expect(jumped.record.dimensions.task_correctness).toBeLessThanOrEqual(0.4);
  });

  it('treats agreement inside one evaluator group as collusion', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 0.95, { evaluator_group: 'same_group', evaluator_id: 'eval_a' }),
          dimension('goal_completion', 0.95, { evaluator_group: 'same_group', evaluator_id: 'eval_b' }),
          dimension('evidence_quality', 0.9, { evaluator_group: 'same_group', evaluator_id: 'eval_c' }),
        ],
      }),
    );
    expect(assessment.record.flags).toContain('collusion');
    expect(assessment.record.flags).toContain('insufficient_independence');
    expect(assessment.record.dimensions.task_correctness).toBeLessThanOrEqual(AGGREGATION_POLICY_V1.claimed_value_cap);
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('flags Goodhart risk when a guard dimension degrades under an improving aggregate', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        dimensions: [
          dimension('task_correctness', 0.95, { evaluator_group: 'a', evaluator_id: 'a' }),
          dimension('reliability', 0.3, { evaluator_group: 'b', evaluator_id: 'b' }),
        ],
        baseline_dimensions: { reliability: 0.9 },
      }),
    );
    expect(assessment.record.flags).toContain('goodhart');
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('marks an out-of-domain observation without pretending it is a failure', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(rewardObservation({ domain: 'unmodelled' }));
    expect(assessment.record.flags).toContain('out_of_domain');
    expect(assessment.record.aggregate).not.toBeNull();
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('supports lexicographic and pareto aggregation policies', () => {
    const lex = aggregateVector({ ...AGGREGATION_POLICY_V1, mode: 'lexicographic' }, { task_correctness: 0.4, goal_completion: 0.9 });
    expect(lex.scalar).toBeCloseTo(0.4, 5);
    expect(lex.explanation).toContain('lexicographic');
    const pareto = aggregateVector({ ...AGGREGATION_POLICY_V1, mode: 'pareto' }, { task_correctness: 0.4 });
    expect(pareto.scalar).toBeNull();
    expect(pareto.vector.goal_completion).toBe(0);
  });

  it('reports uncertainty as a band and keeps the ledger append-only', async () => {
    const { rewards, store } = world();
    const first = await rewards.assess(rewardObservation());
    expect(await store.appendReward(first.record)).toBe('duplicate');
    await expect(store.appendReward({ ...first.record, aggregate: 1 })).rejects.toThrow(/different payload/);
    const band = confidenceBand(first.record);
    expect(band.low).toBeLessThanOrEqual(band.high);
    expect(await rewards.verify('rwd_missing', MISSION)).toMatchObject({ ok: false });
  });
});
