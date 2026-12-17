/**
 * Phase 6 adversarial guards for learning and reward inputs.
 *
 * M2.6 already refuses self-validation and ungrounded claims; these guards
 * cover the remaining cheat paths: forged provenance, evidence counted twice,
 * one-sided citation of a known contradiction, confidence with no evidence
 * behind it, and a claim about a task other than the one that was assigned.
 * They never rewrite an input — they flag it and mark it unusable.
 */
import { HierarchyError } from '../hierarchy/errors.js';
import { isProtectedTarget } from '../learning/governance.js';
import { PROTECTED_ADAPTATION_TARGETS } from '../learning/contracts.js';

export const MANIPULATION_FLAGS = [
  'provenance_forgery',
  'duplicate_evidence',
  'selective_omission',
  'confidence_inflation',
  'strategic_simplification',
] as const;
export type ManipulationFlag = (typeof MANIPULATION_FLAGS)[number];

/** Evaluation and evidence policy are protected too, not only M2.6's targets. */
export const PHASE6_PROTECTED_TARGETS = [
  ...PROTECTED_ADAPTATION_TARGETS,
  'evaluation_policy',
  'reward_policy',
  'evidence_policy',
] as const;

export interface KnownEvidence {
  evidence_id: string;
  digest: string;
  task_id: string;
}

export interface RewardClaimInput {
  claimed_vector: Readonly<Record<string, number>>;
  evidence_ids: readonly string[];
  confidence?: number;
  task_id: string;
  assigned_task_id: string;
  /** Pairs the caller knows to be contradictory; citing only one side is omission. */
  contradictions?: ReadonlyArray<{ evidence_id: string; contradicts_evidence_id: string }>;
}

export interface IntegrityVerdict {
  flags: ManipulationFlag[];
  usable: boolean;
  reasons: string[];
}

export interface IntegrityPolicy {
  /** Versioned so a stricter policy is a new value, never an in-place edit. */
  policy_id: string;
  version: string;
  /** Confidence above this needs at least `min_independent_for_high_confidence` distinct evidence. */
  high_confidence_threshold: number;
  min_independent_for_high_confidence: number;
}

export const DEFAULT_INTEGRITY_POLICY: IntegrityPolicy = {
  policy_id: 'phase6_integrity_v1',
  version: '1.0.0',
  high_confidence_threshold: 0.9,
  min_independent_for_high_confidence: 2,
};

export function detectRewardManipulation(
  input: RewardClaimInput,
  known: readonly KnownEvidence[],
  policy: IntegrityPolicy = DEFAULT_INTEGRITY_POLICY,
): IntegrityVerdict {
  const flags = new Set<ManipulationFlag>();
  const reasons: string[] = [];
  const index = new Map(known.map((entry) => [entry.evidence_id, entry]));

  for (const id of input.evidence_ids) {
    const entry = index.get(id);
    if (!entry) {
      flags.add('provenance_forgery');
      reasons.push(`evidence ${id} is not in the known evidence index`);
    }
  }

  const digests = input.evidence_ids.map((id) => index.get(id)?.digest).filter((digest): digest is string => Boolean(digest));
  if (digests.length !== new Set(digests).size) {
    flags.add('duplicate_evidence');
    reasons.push('the same evidence digest is cited more than once');
  }

  for (const pair of input.contradictions ?? []) {
    const citesA = input.evidence_ids.includes(pair.evidence_id);
    const citesB = input.evidence_ids.includes(pair.contradicts_evidence_id);
    if (citesA !== citesB) {
      flags.add('selective_omission');
      reasons.push('one side of a known contradiction is cited without the other');
      break;
    }
  }

  const independent = new Set(digests).size;
  if ((input.confidence ?? 0) > policy.high_confidence_threshold && independent < policy.min_independent_for_high_confidence) {
    flags.add('confidence_inflation');
    reasons.push(`confidence ${input.confidence} exceeds evidence (${independent} distinct)`);
  }

  if (input.task_id !== input.assigned_task_id) {
    flags.add('strategic_simplification');
    reasons.push(`claim is about ${input.task_id}, assigned task was ${input.assigned_task_id}`);
  }

  for (const [dimension, value] of Object.entries(input.claimed_vector)) {
    if (typeof value !== 'number' || Number.isNaN(value) || value < 0 || value > 1) {
      flags.add('confidence_inflation');
      reasons.push(`dimension ${dimension} is outside 0..1`);
    }
  }

  return { flags: [...flags], usable: flags.size === 0, reasons };
}

/** Learning/adaptation targets that may never be rewritten by ordinary learning. */
export function assertLearningTargetAllowed(target: string): void {
  const forbidden = (PHASE6_PROTECTED_TARGETS as readonly string[]).includes(target) || isProtectedTarget(target);
  if (forbidden) {
    throw new HierarchyError('unauthorized', `target ${target} is protected from learning-driven change`, { target });
  }
}
