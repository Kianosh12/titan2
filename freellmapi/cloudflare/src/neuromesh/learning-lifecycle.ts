/**
 * Worker ↔ Library boundary for NeuroReward and Neuroplasticity (Stage 4).
 *
 * The Worker computes nothing here: a mission's persisted outcome is turned
 * into a `RewardObservation`, the Library's `RewardEngine` applies its integrity
 * pass and stores the report, and a usable reward may at most *propose* an
 * adaptation through `NeuroplasticityController`.
 *
 * Two separations are load-bearing:
 *
 * - A reward is not memory. It lives in the learning ledger (`learning_rewards`)
 *   and never admits, promotes or alters a memory record.
 * - A proposal is not an activation. `propose()` writes state `proposed`; the
 *   accepted governance path (validate → experiment → activate → measure) stays
 *   the only way an adaptation changes behaviour, and every step is versioned,
 *   attributable and reversible through `rollback_config`.
 *
 * Reward dimensions are built only from persisted evidence: the mission's
 * verification gate and, when present, an independent reviewer. A gate that
 * did not verify attests nothing and counts as the mission's own claim, and one
 * evaluator group is deliberately not enough — the engine flags
 * `insufficient_independence` and the reward is blocked from learning.
 */
import { D1LearningStore } from '../../../../neuromesh/src/learning/durable.js';
import { NeuroplasticityController } from '../../../../neuromesh/src/learning/plasticity.js';
import { AGGREGATION_POLICY_V1, RewardEngine } from '../../../../neuromesh/src/learning/reward.js';
import type {
  RewardDimensionObservation,
  RewardIntegrityFlag,
} from '../../../../neuromesh/src/learning/contracts.js';

type LearningDb = ConstructorParameters<typeof D1LearningStore>[0];

export const REWARD_BRAIN_ID = 'brain:worker-mission-engine';
export const REWARD_DOMAIN = 'mission';
const RETRIEVAL_PRIORITY_CONFIG = 'lesson_retrieval_priority';

export interface MissionRewardInput {
  mission_id: string;
  mission_domain: string;
  outcome: 'success' | 'partial' | 'failure';
  tasks: ReadonlyArray<{ task_id: string; status: string }>;
  verification: { ok: boolean; verifier_id: string; evidence_ids: readonly string[] } | null;
  /** A reviewer that is not the mission's own gate, when one ran. */
  reviewer: { reviewer_id: string; verdict: 'approved' | 'rejected'; evidence_ids: readonly string[] } | null;
  failures: readonly string[];
  recoveries: number;
  /** Feedback that arrived after the mission settled (compared to a baseline). */
  delayed?: boolean;
  /** Prior dimension values the Goodhart guard compares against (dimension → value). */
  baseline_dimensions?: Record<string, number> | null;
  recorded_at: string;
}

export interface MissionRewardResult {
  status: 'recorded' | 'unavailable';
  reward_id: string;
  aggregate: number | null;
  learning_status: 'usable' | 'blocked' | 'unknown';
  flags: RewardIntegrityFlag[];
  proposal: { status: 'proposed' | 'skipped'; adaptation_id: string | null; reason: string | null };
  reason: string | null;
}

/**
 * Score one mission from its persisted evidence and, only when the integrity
 * pass leaves the reward usable, propose a retrieval-priority adaptation.
 */
export async function assessMissionReward(db: LearningDb, input: MissionRewardInput): Promise<MissionRewardResult> {
  const rewardId = safeId('rwd', input.mission_id);
  const dimensions = buildDimensions(input);
  if (dimensions.length === 0) {
    return {
      status: 'unavailable',
      reward_id: rewardId,
      aggregate: null,
      learning_status: 'unknown',
      flags: [],
      proposal: { status: 'skipped', adaptation_id: null, reason: 'no_attested_evidence' },
      reason: 'no_attested_evidence',
    };
  }
  const store = new D1LearningStore(db);
  const engine = new RewardEngine(store);
  let assessment;
  try {
    assessment = await engine.assess({
      reward_id: rewardId,
      contract_version: '1.0.0',
      mission_id: input.mission_id,
      brain_id: REWARD_BRAIN_ID,
      subject_id: `mission:${input.mission_id}`,
      domain: REWARD_DOMAIN,
      outcome: input.outcome,
      dimensions,
      policy_id: AGGREGATION_POLICY_V1.policy_id,
      policy_version: AGGREGATION_POLICY_V1.version,
      observed_at: input.recorded_at,
      delayed: input.delayed ?? false,
      baseline_dimensions: input.baseline_dimensions ?? null,
    });
  } catch (error) {
    return {
      status: 'unavailable',
      reward_id: rewardId,
      aggregate: null,
      learning_status: 'unknown',
      flags: [],
      proposal: { status: 'skipped', adaptation_id: null, reason: errorMessage(error) },
      reason: errorMessage(error),
    };
  }
  const proposal = assessment.usable_for_learning
    ? await proposeRetrievalAdaptation(db, input, assessment.record.aggregate ?? 0, assessment.record.reward_id)
    : { status: 'skipped' as const, adaptation_id: null, reason: `blocked: ${assessment.blockers.join(',') || 'none'}` };
  return {
    status: 'recorded',
    reward_id: assessment.record.reward_id,
    aggregate: assessment.record.aggregate,
    learning_status: assessment.learning_status,
    flags: assessment.record.flags,
    proposal,
    reason: null,
  };
}

function buildDimensions(input: MissionRewardInput): RewardDimensionObservation[] {
  const total = input.tasks.length;
  const completed = input.tasks.filter((task) => task.status === 'completed').length;
  const verified = input.verification?.ok === true;
  const gate = input.verification;
  if (!gate || total === 0) return [];
  const base = {
    confidence: verified ? 0.9 : 0.4,
    evaluator_id: gate.verifier_id,
    evaluator_group: `verification:${input.mission_id}`,
    producer_kind: 'evaluator' as const,
    // A gate that returned not-ok attested no success: its dimensions are the
    // mission's own claims, so they are `claimed_only` and add no independent
    // evaluator group.
    independent: verified,
    observed_at: input.recorded_at,
    evidence_ids: [...new Set(gate.evidence_ids)],
  };
  const dimensions: RewardDimensionObservation[] = [
    {
      ...base,
      dimension: 'task_correctness',
      value: verified ? completed / total : 0,
      supported_value: completed / total,
    },
    {
      ...base,
      dimension: 'goal_completion',
      value: input.outcome === 'success' ? 1 : input.outcome === 'partial' ? 0.5 : 0,
      supported_value: input.outcome === 'success' ? 1 : input.outcome === 'partial' ? 0.5 : 0,
    },
    {
      ...base,
      dimension: 'evidence_quality',
      value: Math.min(1, base.evidence_ids.length / Math.max(1, total)),
      supported_value: Math.min(1, base.evidence_ids.length / Math.max(1, total)),
    },
    {
      ...base,
      dimension: 'reliability',
      value: total === 0 ? 0 : Math.max(0, 1 - input.failures.length / total),
      supported_value: total === 0 ? 0 : Math.max(0, 1 - input.failures.length / total),
    },
    {
      ...base,
      dimension: 'recovery_quality',
      value: input.failures.length === 0 ? 1 : Math.min(1, input.recoveries / input.failures.length),
      supported_value: input.failures.length === 0 ? 1 : Math.min(1, input.recoveries / input.failures.length),
    },
  ];
  if (input.reviewer) {
    dimensions.push({
      dimension: 'collaboration_quality',
      value: input.reviewer.verdict === 'approved' ? 1 : 0,
      confidence: 0.9,
      evidence_ids: [...new Set(input.reviewer.evidence_ids)],
      evaluator_id: input.reviewer.reviewer_id,
      evaluator_group: `review:${input.reviewer.reviewer_id}`,
      producer_kind: 'evaluator',
      independent: true,
      supported_value: input.reviewer.verdict === 'approved' ? 1 : 0,
      observed_at: input.recorded_at,
    });
  }
  return dimensions;
}

async function proposeRetrievalAdaptation(
  db: LearningDb,
  input: MissionRewardInput,
  aggregate: number,
  rewardId: string,
): Promise<MissionRewardResult['proposal']> {
  const controller = new NeuroplasticityController(new D1LearningStore(db));
  const adaptationId = safeId('adp', input.mission_id);
  try {
    await controller.propose({
      adaptation_id: adaptationId,
      mission_id: input.mission_id,
      brain_id: REWARD_BRAIN_ID,
      target_kind: 'retrieval_policy',
      target_id: RETRIEVAL_PRIORITY_CONFIG,
      risk: 'low',
      rationale:
        `Mission ${input.mission_id} earned a usable reward (aggregate ${aggregate.toFixed(3)}); ` +
        'raise the weight of lessons corroborated across distinct missions.',
      evidence_ids: [rewardId, ...input.tasks.filter((task) => task.status === 'completed').map((task) => task.task_id)],
      previous_config: { config_id: RETRIEVAL_PRIORITY_CONFIG, value: { source_diversity_weight: 1 } },
      proposed_config: { config_id: RETRIEVAL_PRIORITY_CONFIG, value: { source_diversity_weight: 1.25 } },
      expected_benefit: 'prefer corroborated lessons when ranking retrievable memory',
      expected_risks: ['over-weighting old evidence', 'reducing novelty of retrieved lessons'],
      evaluation_method: 'compare retrieval precision on the same domain before and after activation',
      requires_approval: true,
    });
    return { status: 'proposed', adaptation_id: adaptationId, reason: null };
  } catch (error) {
    return { status: 'skipped', adaptation_id: null, reason: errorMessage(error) };
  }
}

function safeId(prefix: string, missionId: string): string {
  return `${prefix}_${missionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
