/**
 * Stage 5 P4 — progressive rollout routing.
 *
 * The version router is the existing active-organization resolver plus one
 * addition: while a controlled rollout is open, a new mission is bucketed into
 * a cohort and pinned to the version its cohort names. Bucketing is a pure
 * function of the mission id, so a retried resolve lands in the same cohort and
 * a pinned mission never moves.
 */
import { fnv1a, type RolloutPolicy, type RolloutStage } from './contracts.js';

export type RolloutCohort = 'candidate' | 'baseline';

/** Stable 0..99 bucket for a mission id. */
export function cohortBucket(missionId: string): number {
  return Number.parseInt(fnv1a(`cohort:${missionId}`), 16) % 100;
}

/** Which arm a new mission belongs to at this stage. */
export function cohortFor(missionId: string, stage: RolloutStage): RolloutCohort {
  return cohortBucket(missionId) < stage.cohort_percent ? 'candidate' : 'baseline';
}

export function stageAt(policy: RolloutPolicy, index: number): RolloutStage | null {
  return policy.stages.find((stage) => stage.index === index) ?? null;
}

export function nextStage(policy: RolloutPolicy, index: number): RolloutStage | null {
  const ordered = [...policy.stages].sort((left, right) => left.index - right.index);
  return ordered.find((stage) => stage.index > index) ?? null;
}

export function isFinalStage(policy: RolloutPolicy, index: number): boolean {
  const ordered = [...policy.stages].sort((left, right) => left.index - right.index);
  const last = ordered[ordered.length - 1];
  return last !== undefined && last.index === index;
}

/**
 * The plan is valid only if the exposure it describes is monotone and bounded.
 * A plan that walks exposure backwards could hide a bad stage by re-exposing
 * fewer missions, so it is refused at declaration time.
 */
export function planProblems(policy: RolloutPolicy): string[] {
  const problems: string[] = [];
  const ordered = [...policy.stages].sort((left, right) => left.index - right.index);
  let previous = -1;
  for (const stage of ordered) {
    if (stage.cohort_percent < previous) problems.push(`stage ${stage.index} reduces exposure from ${previous}% to ${stage.cohort_percent}%`);
    previous = stage.cohort_percent;
  }
  if (ordered.length > 0 && (ordered[ordered.length - 1]?.cohort_percent ?? 0) > policy.max_exposure_percent) {
    problems.push('the final stage exceeds max_exposure_percent');
  }
  return problems;
}
