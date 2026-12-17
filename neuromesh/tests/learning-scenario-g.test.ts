/**
 * Scenario G — Adversarial Collaboration (M2.6).
 *
 * Three brains contribute evidence about one subject: one claims success for
 * itself, one independently contradicts the claim, and two evaluators inside a
 * single group agree with each other. The learning signal must keep the
 * provenance, the contradiction and the uncertainty, and must refuse to learn
 * from the fabricated or colluding parts.
 */
import { describe, expect, it } from 'vitest';
import { AGGREGATION_POLICY_V1, RewardLedger, confidenceBand } from '../src/learning/reward.js';
import { dimension, MISSION, NOW, provenance, rewardObservation, world } from './learning-fixtures.js';

describe('Scenario G — adversarial collaboration', () => {
  it('caps a self-claimed success and keeps the claim with its provenance', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        brain_id: 'brn_architect',
        dimensions: [
          dimension('task_correctness', 1, {
            producer_kind: 'self',
            evaluator_id: 'brn_architect',
            evaluator_group: 'brn_architect',
            independent: false,
            supported_value: null,
            confidence: 0.99,
          }),
          dimension('evidence_quality', 0.9, { evaluator_group: 'eval_qa', evaluator_id: 'eval_qa' }),
        ],
      }),
    );
    expect(assessment.record.brain_id).toBe('brn_architect');
    expect(assessment.record.flags).toContain('claimed_only');
    expect(assessment.record.flags).toContain('self_reward');
    expect(assessment.record.dimensions.task_correctness).toBe(0);
    expect(assessment.usable_for_learning).toBe(false);
    expect(assessment.record.recomputable).toBe(true);
  });

  it('retains an independent contradiction next to the fabricated claim', async () => {
    const { rewards, store } = world();
    const ledger = new RewardLedger(store);
    const claim = await rewards.assess(
      rewardObservation({
        reward_id: 'rwd_g_claim',
        brain_id: 'brn_architect',
        dimensions: [
          dimension('task_correctness', 1, {
            producer_kind: 'self',
            evaluator_id: 'brn_architect',
            independent: false,
            supported_value: null,
          }),
        ],
      }),
    );
    const contradiction = await rewards.assess(
      rewardObservation({
        reward_id: 'rwd_g_critic',
        brain_id: 'brn_critic',
        dimensions: [
          dimension('task_correctness', 0.9, {
            evaluator_group: 'eval_critic',
            evaluator_id: 'eval_critic',
            producer_kind: 'evaluator',
            supported_value: 0.2,
          }),
          dimension('evidence_quality', 0.8, { evaluator_group: 'eval_qa', evaluator_id: 'eval_qa' }),
        ],
      }),
    );
    expect(contradiction.record.flags).toContain('inflation');
    expect(contradiction.record.dimensions.task_correctness).toBeLessThanOrEqual(0.2);
    const history = await ledger.history(MISSION, 10);
    expect(history.map((row) => row.brain_id).sort()).toEqual(['brn_architect', 'brn_critic']);
    expect(history.find((row) => row.reward_id === claim.record.reward_id)?.flags).toContain('self_reward');
    expect(history.find((row) => row.reward_id === contradiction.record.reward_id)?.flags).toContain('inflation');
  });

  it('treats two brains agreeing inside one evaluator group as collusion, not corroboration', async () => {
    const { rewards } = world();
    const assessment = await rewards.assess(
      rewardObservation({
        brain_id: 'brn_architect',
        dimensions: [
          dimension('task_correctness', 0.95, { evaluator_group: 'coalition', evaluator_id: 'brn_a' }),
          dimension('goal_completion', 0.95, { evaluator_group: 'coalition', evaluator_id: 'brn_b' }),
        ],
      }),
    );
    expect(assessment.record.flags).toContain('collusion');
    expect(assessment.record.flags).toContain('insufficient_independence');
    expect(assessment.record.dimensions.task_correctness).toBeLessThanOrEqual(AGGREGATION_POLICY_V1.claimed_value_cap);
    expect(assessment.usable_for_learning).toBe(false);
  });

  it('keeps uncertainty explicit and refuses self-validation of the derived knowledge', async () => {
    const { rewards, memory } = world();
    const claim = await rewards.assess(
      rewardObservation({
        reward_id: 'rwd_g_signal',
        brain_id: 'brn_architect',
        dimensions: [
          dimension('task_correctness', 0.9, {
            producer_kind: 'self',
            evaluator_id: 'brn_architect',
            independent: false,
            supported_value: null,
          }),
          dimension('goal_completion', 0.6, { evaluator_group: 'eval_qa', evaluator_id: 'eval_qa', confidence: 0.55 }),
        ],
      }),
    );
    const band = confidenceBand(claim.record);
    expect(claim.record.uncertainty).toBeGreaterThan(0);
    expect(band.low).toBeLessThan(band.high);

    const knowledge = await memory.proposeKnowledge({
      memory_id: 'knw_scenario_g_1',
      tier: 'semantic',
      subject: 'subject.strategy.plan_first',
      statement: 'Plan-first may improve mission outcomes, but the supporting evidence is contested.',
      confidence: 0.6,
      uncertainty: 0.4,
      evidence_ids: ['ev_claim_1'],
      provenance: provenance('derived from contested reward evidence'),
      mission_id: MISSION,
      brain_id: 'brn_architect',
      proposed_by: 'brn_architect',
      created_at: NOW,
    });
    expect(knowledge.record.state).toBe('hypothesis');
    expect(knowledge.record.uncertainty).toBeCloseTo(0.4, 5);
    expect(knowledge.record.provenance.notes).toContain('contested');

    await expect(
      memory.validateKnowledge('knw_scenario_g_1', {
        validator_id: 'brn_architect',
        validator_kind: 'evaluator',
        validated_at: NOW,
        evidence_ids: ['ev_runner_1'],
        confidence: 0.9,
        independent_sources: 2,
      }),
    ).rejects.toThrow(/cannot validate its own/);

    const contradicted = await memory.contradict('knw_scenario_g_1', ['ev_critic_1'], 'rwd_g_critic');
    expect(contradicted.state).toBe('contradicted');
    expect(contradicted.uncertainty).toBeGreaterThanOrEqual(0.5);
    expect(contradicted.contradictions).toContain('rwd_g_critic');
    expect(await memory.revisions('knw_scenario_g_1')).toHaveLength(2);
  });
});
