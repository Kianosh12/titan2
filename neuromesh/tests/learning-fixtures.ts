/**
 * Shared fixtures for the M2.6 suites. They build real records through the real
 * validators; nothing here bypasses a contract.
 */
import type { EvidenceAttestation, RewardDimensionObservation, RewardObservation } from '../src/learning/contracts.js';
import { DEFAULT_LEARNING_POLICY, type LearningPolicy } from '../src/learning/contracts.js';
import { InMemoryLearningStore, LearningMemory, type ExperienceInput, type MemoryScope } from '../src/learning/memory.js';
import { LearningEngine } from '../src/learning/learning.js';
import { RewardEngine } from '../src/learning/reward.js';
import { RetrievalEngine } from '../src/learning/retrieval.js';
import { NeuroplasticityController } from '../src/learning/plasticity.js';

export const NOW = '2026-12-05T12:00:00.000Z';
export const MISSION = 'msn_m26_learning';
export const BRAIN = 'brn_architect';
export const SCOPE: MemoryScope = { mission_id: MISSION, brain_id: BRAIN };

export function policy(overrides: Partial<LearningPolicy> = {}): LearningPolicy {
  return { ...DEFAULT_LEARNING_POLICY, ...overrides };
}

export function attestation(overrides: Partial<EvidenceAttestation> = {}): EvidenceAttestation {
  return {
    evidence_id: 'ev_runner_1',
    level: 'executed',
    producer_kind: 'evaluator',
    producer_id: 'eval_runner',
    producer_group: 'eval_runner',
    independent: true,
    observed_at: NOW,
    ...overrides,
  };
}

export function provenance(notes = 'captured by the runtime') {
  return { origin: 'generated' as const, sources: [], notes };
}

let counter = 0;

export function experience(overrides: Partial<ExperienceInput> = {}): ExperienceInput {
  counter += 1;
  return {
    experience_id: `exp_m26_${String(counter).padStart(4, '0')}`,
    mission_id: MISSION,
    brain_id: BRAIN,
    kind: 'mission',
    outcome: 'success',
    strategy_id: 'strategy.plan_first',
    capability_ids: ['analysis', 'planning'],
    plan_version: 1,
    summary: `mission outcome recorded for fixture ${counter}`,
    context: { domain: 'mission', task_type: 'analysis', risk: 'low' },
    evidence_ids: ['ev_runner_1'],
    attestations: [attestation()],
    provenance: provenance(),
    captured_at: NOW,
    ...overrides,
  };
}

export function dimension(dimensionId: string, value: number, overrides: Partial<RewardDimensionObservation> = {}): RewardDimensionObservation {
  return {
    dimension: dimensionId,
    value,
    confidence: 0.9,
    evidence_ids: [`ev_${dimensionId}`],
    evaluator_id: 'eval_primary',
    evaluator_group: 'eval_primary',
    producer_kind: 'evaluator',
    independent: true,
    supported_value: value,
    observed_at: NOW,
    ...overrides,
  };
}

export function rewardObservation(overrides: Partial<RewardObservation> = {}): RewardObservation {
  counter += 1;
  return {
    reward_id: `rwd_m26_${String(counter).padStart(4, '0')}`,
    contract_version: '1.0.0',
    mission_id: MISSION,
    brain_id: BRAIN,
    subject_id: 'subject.strategy.plan_first',
    domain: 'mission',
    outcome: 'success',
    dimensions: [
      dimension('task_correctness', 0.9, { evaluator_group: 'eval_primary' }),
      dimension('goal_completion', 0.8, { evaluator_group: 'eval_secondary', evaluator_id: 'eval_secondary' }),
      dimension('evidence_quality', 0.7, { evaluator_group: 'eval_primary' }),
      dimension('reliability', 0.85, { evaluator_group: 'eval_secondary', evaluator_id: 'eval_secondary' }),
    ],
    policy_id: 'neuroreward.default',
    policy_version: '1.0.0',
    observed_at: NOW,
    delayed: false,
    baseline_dimensions: null,
    ...overrides,
  };
}

export function world(overrides: Partial<LearningPolicy> = {}) {
  const store = new InMemoryLearningStore();
  const learningPolicy = policy(overrides);
  const memory = new LearningMemory(store, learningPolicy, () => NOW);
  const engine = new LearningEngine(memory, undefined, () => NOW);
  const rewards = new RewardEngine(store, undefined, () => NOW);
  const retrieval = new RetrievalEngine(memory);
  const plasticity = new NeuroplasticityController(store, learningPolicy, () => NOW);
  return { store, policy: learningPolicy, memory, engine, rewards, retrieval, plasticity };
}
