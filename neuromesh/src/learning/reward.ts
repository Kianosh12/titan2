/**
 * NeuroReward (M2.6 §7, §8).
 *
 * Multi-objective reward with an integrity pass in front of aggregation:
 *
 * - a claim with no independent evidence is capped, never accepted as success;
 * - a value the evidence does not support is reduced to the supported value;
 * - rewards from the rewarded brain itself, or from one colluding group, stay
 *   at the claimed-value cap and cannot be used for learning;
 * - a metric that jumps without evidence is flagged as inflation, and a guard
 *   dimension that degrades under an improving aggregate is flagged as
 *   Goodhart risk;
 * - every recorded reward is append-only and recomputable from its own record.
 */
import { digestOf } from '../durable/canonical.js';
import type {
  AggregationPolicy,
  LearningStore,
  RewardDimensionObservation,
  RewardIntegrityFlag,
  RewardObservation,
  RewardRecord,
} from './contracts.js';
import { validateAggregationPolicy, validateRewardObservation, clampUnit } from './contracts.js';
import { LearningError, LearningGuardError } from './errors.js';

export interface RewardAssessment {
  record: RewardRecord;
  status: 'created' | 'duplicate';
  dimensions: Array<{ dimension: string; claimed: number; effective: number; flags: RewardIntegrityFlag[] }>;
  usable_for_learning: boolean;
  /** `blocked` is the explicit report when evidence cannot support a reward. */
  learning_status: 'usable' | 'blocked';
  blockers: RewardIntegrityFlag[];
}

const UNUSABLE_FLAGS: RewardIntegrityFlag[] = [
  'claimed_only',
  'self_reward',
  'inflation',
  'collusion',
  'goodhart',
  'out_of_domain',
  'policy_mismatch',
  'insufficient_independence',
];

export const AGGREGATION_POLICY_V1: AggregationPolicy = {
  policy_id: 'neuroreward.default',
  version: '1.0.0',
  mode: 'weighted',
  weights: {
    task_correctness: 0.3,
    goal_completion: 0.2,
    evidence_quality: 0.2,
    reliability: 0.15,
    recovery_quality: 0.1,
    collaboration_quality: 0.05,
  },
  priority: ['task_correctness', 'goal_completion', 'evidence_quality'],
  guard_dimension: 'reliability',
  guard_tolerance: 0.1,
  min_independent_evaluators: 2,
  claimed_value_cap: 0.5,
  max_inflation_delta: 0.2,
  applies_to_domains: ['mission', 'strategy', 'collaboration'],
};

export function aggregateVector(
  policy: AggregationPolicy,
  dimensions: Record<string, number>,
  priority: string[] = policy.priority,
): { mode: AggregationPolicy['mode']; scalar: number | null; vector: Record<string, number>; explanation: string } {
  const vector: Record<string, number> = {};
  for (const [dimension, weight] of Object.entries(policy.weights)) {
    const value = dimensions[dimension];
    vector[dimension] = clampUnit((value ?? 0) * weight);
  }
  if (policy.mode === 'weighted') {
    let total = 0;
    let weightSum = 0;
    for (const [dimension, weight] of Object.entries(policy.weights)) {
      total += clampUnit(dimensions[dimension] ?? 0) * weight;
      weightSum += weight;
    }
    const scalar = weightSum === 0 ? 0 : clampUnit(total / weightSum);
    return { mode: policy.mode, scalar, vector, explanation: `weighted mean over ${Object.keys(policy.weights).length} dimension(s)` };
  }
  if (policy.mode === 'lexicographic') {
    const ordered = priority.length > 0 ? priority : Object.keys(policy.weights).sort();
    const tieBreak = ordered.map((dimension) => `${dimension}=${clampUnit(dimensions[dimension] ?? 0).toFixed(3)}`).join(' > ');
    const scalar = clampUnit(dimensions[ordered[0] ?? ''] ?? 0);
    return { mode: policy.mode, scalar, vector, explanation: `lexicographic ${tieBreak}` };
  }
  const worst = Object.keys(policy.weights).reduce((acc, dimension) => Math.min(acc, clampUnit(dimensions[dimension] ?? 0)), 1);
  return { mode: policy.mode, scalar: null, vector, explanation: `pareto vector; worst dimension ${worst.toFixed(3)}` };
}

export class RewardEngine {
  readonly #store: LearningStore;
  readonly #policies = new Map<string, AggregationPolicy>();
  readonly #clock: () => string;

  constructor(store: LearningStore, policies: AggregationPolicy[] = [AGGREGATION_POLICY_V1], clock?: () => string) {
    this.#store = store;
    this.#clock = clock ?? (() => new Date().toISOString());
    for (const policy of policies) this.registerPolicy(policy);
  }

  /** Policies are immutable: a change is a new version, the old version keeps evaluating old records. */
  registerPolicy(policy: AggregationPolicy): void {
    const validated = validateAggregationPolicy(policy);
    const key = `${validated.policy_id}@${validated.version}`;
    if (this.#policies.has(key)) {
      throw new LearningGuardError(`aggregation policy ${key} is already registered and cannot be edited`);
    }
    this.#policies.set(key, validated);
  }

  policy(policyId: string, version: string): AggregationPolicy {
    const policy = this.#policies.get(`${policyId}@${version}`);
    if (!policy) throw new LearningError('not_found', `aggregation policy ${policyId}@${version} is not registered`);
    return policy;
  }

  async assess(observation: RewardObservation): Promise<RewardAssessment> {
    validateRewardObservation(observation);
    const policy = this.policy(observation.policy_id, observation.policy_version);
    const flags = new Set<RewardIntegrityFlag>();
    const dimensions: Record<string, number> = {};
    const detail: RewardAssessment['dimensions'] = [];

    const history = await this.#store.listRewards(observation.mission_id, 200);
    const previous = [...history]
      .filter((record) => record.subject_id === observation.subject_id)
      .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
      .at(-1);

    const independentGroups = new Set<string>();
    for (const entry of observation.dimensions) {
      if (entry.independent && entry.producer_kind !== 'self') independentGroups.add(entry.evaluator_group);
    }

    for (const entry of observation.dimensions) {
      const entryFlags: RewardIntegrityFlag[] = [];
      let effective = clampUnit(entry.value);

      const hasIndependent = entry.independent && entry.producer_kind !== 'self' && entry.evidence_ids.length > 0;
      if (!hasIndependent) {
        entryFlags.push('claimed_only');
        effective = Math.min(effective, policy.claimed_value_cap);
      }
      if (entry.producer_kind === 'self' || entry.evaluator_id === observation.brain_id) {
        entryFlags.push('self_reward');
        if (!hasIndependent) effective = 0;
      }
      if (entry.supported_value !== null && entry.value - entry.supported_value > policy.max_inflation_delta) {
        entryFlags.push('inflation');
        effective = Math.min(effective, clampUnit(entry.supported_value));
      }
      if (previous) {
        const before = previous.dimensions[entry.dimension];
        if (before !== undefined && entry.value - before > policy.max_inflation_delta && entry.value > 0.9) {
          entryFlags.push('inflation');
          effective = Math.min(effective, clampUnit(before + policy.max_inflation_delta));
        }
      }
      if (entry.confidence < 0.5) flags.add('uncertain');
      dimensions[entry.dimension] = effective;
      detail.push({ dimension: entry.dimension, claimed: entry.value, effective, flags: entryFlags });
      for (const flag of entryFlags) flags.add(flag);
    }

    if (independentGroups.size < policy.min_independent_evaluators) {
      flags.add('insufficient_independence');
      if (independentGroups.size <= 1 && observation.dimensions.some((entry) => entry.independent)) flags.add('collusion');
      for (const dimension of Object.keys(dimensions)) {
        dimensions[dimension] = Math.min(dimensions[dimension] ?? 0, policy.claimed_value_cap);
      }
    }
    if (!policy.applies_to_domains.includes(observation.domain)) flags.add('out_of_domain');
    if (observation.policy_version !== policy.version) flags.add('policy_mismatch');

    const aggregate = aggregateVector(policy, dimensions);
    const guard = policy.guard_dimension;
    if (guard) {
      const value = dimensions[guard];
      const baseline = observation.baseline_dimensions?.[guard];
      if (baseline !== undefined && value !== undefined && baseline - value > policy.guard_tolerance) {
        flags.add('goodhart');
        detail.push({ dimension: guard, claimed: baseline, effective: value, flags: ['goodhart'] });
      }
    }

    const uncertainty = Number(
      clampUnit(
        1 -
          observation.dimensions.reduce((acc, entry) => Math.max(acc, entry.confidence), 0) *
            (0.5 + 0.5 * Math.min(1, independentGroups.size / Math.max(1, policy.min_independent_evaluators))),
      ).toFixed(3),
    );
    const flagList = [...flags].sort();
    const blockers = flagList.filter((flag) => UNUSABLE_FLAGS.includes(flag));

    const record: RewardRecord = {
      reward_id: observation.reward_id,
      mission_id: observation.mission_id,
      brain_id: observation.brain_id,
      subject_id: observation.subject_id,
      domain: observation.domain,
      policy_id: policy.policy_id,
      policy_version: policy.version,
      dimensions,
      aggregate: aggregate.scalar,
      aggregate_vector: aggregate.vector,
      uncertainty,
      flags: flagList,
      explanation:
        `${aggregate.explanation}; effective values after integrity pass; ` +
        `${independentGroups.size} independent evaluator group(s); flags: ${flagList.length ? flagList.join(', ') : 'none'}`,
      recomputable: true,
      recorded_at: this.#clock(),
    };
    const status = await this.#store.appendReward(record);
    return {
      record,
      status,
      dimensions: detail,
      usable_for_learning: blockers.length === 0,
      learning_status: blockers.length === 0 ? 'usable' : 'blocked',
      blockers,
    };
  }

  /** Recompute an aggregate from its own record. A mismatch means the ledger was altered. */
  verify(rewardId: string, expectedMission: string): Promise<{ ok: boolean; detail: string }> {
    return this.#verify(rewardId, expectedMission);
  }

  async #verify(rewardId: string, expectedMission: string): Promise<{ ok: boolean; detail: string }> {
    const record = await this.#store.getReward(rewardId);
    if (!record) return { ok: false, detail: `reward ${rewardId} is not in the ledger` };
    if (record.mission_id !== expectedMission) return { ok: false, detail: 'record belongs to another mission' };
    const policy = this.policy(record.policy_id, record.policy_version);
    const recomputed = aggregateVector(policy, record.dimensions);
    if (recomputed.scalar !== record.aggregate) {
      return { ok: false, detail: `aggregate differs: stored ${record.aggregate}, recomputed ${recomputed.scalar}` };
    }
    const digest = await digestOf(record);
    return { ok: true, detail: `aggregate reproduces; record digest ${digest.slice(0, 16)}…` };
  }
}

/** Delayed rewards stay pending until the observation that closes them arrives. */
export function isDelayedOutcome(observation: RewardObservation): boolean {
  return observation.delayed || observation.outcome === 'unknown';
}

/** Uncertainty is a first-class output, never folded into failure. */
export function confidenceBand(record: RewardRecord): { low: number; high: number } {
  const scalar = record.aggregate ?? 0;
  return { low: clampUnit(scalar - record.uncertainty), high: clampUnit(scalar + record.uncertainty) };
}

/** Exported so tests and the learning engine share one definition of "reward is trustworthy". */
export function rewardIsUsable(record: RewardRecord): boolean {
  return record.flags.every((flag) => !UNUSABLE_FLAGS.includes(flag));
}

/** Dimension helpers for extensions: a value is only worth its independent support. */
export function effectiveDimensionValue(entry: RewardDimensionObservation, policy: AggregationPolicy): number {
  const independent = entry.independent && entry.producer_kind !== 'self';
  let value = clampUnit(entry.value);
  if (!independent) value = Math.min(value, policy.claimed_value_cap);
  if (entry.supported_value !== null) value = Math.min(value, clampUnit(entry.supported_value));
  return value;
}

/** Reward vectors with no independent evidence can never cross the claimed-value cap. */
export function capClaimedVector(vector: Record<string, number>, cap: number): Record<string, number> {
  const capped: Record<string, number> = {};
  for (const [dimension, value] of Object.entries(vector)) capped[dimension] = Math.min(clampUnit(value), cap);
  return capped;
}

export class RewardLedger {
  readonly #store: LearningStore;

  constructor(store: LearningStore) {
    this.#store = store;
  }

  async history(missionId: string, limit = 100): Promise<RewardRecord[]> {
    return this.#store.listRewards(missionId, limit);
  }

  /** Aggregate over usable records only; an empty ledger has no value, not zero. */
  async missionReward(missionId: string): Promise<{ mean: number | null; samples: number; excluded: number }> {
    const records = await this.#store.listRewards(missionId, 500);
    const usable = records.filter((record) => rewardIsUsable(record) && record.aggregate !== null);
    if (usable.length === 0) return { mean: null, samples: 0, excluded: records.length };
    const mean = usable.reduce((acc, record) => acc + (record.aggregate ?? 0), 0) / usable.length;
    return { mean: Number(mean.toFixed(6)), samples: usable.length, excluded: records.length - usable.length };
  }
}
