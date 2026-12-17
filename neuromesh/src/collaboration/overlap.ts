/**
 * Duplicate-work detection for collaborative plans (Mission step 2.8).
 *
 * Two units overlap when they run the same action for the same capability in
 * the same domain against the same task. A dependency edge is an intentional
 * hand-off (review, rework, pair contribution), so those pairs are
 * collaboration and stay executable. Everything else is the same work twice
 * and is reported here; the fabric refuses to execute the duplicate.
 */
import type { CollaborativeUnit } from './fabric.js';

export interface DuplicateWorkFinding {
  task_id: string;
  work_key: string;
  /** The unit that keeps the work. */
  kept_unit_id: string;
  /** The unit that repeats it. */
  duplicate_unit_id: string;
  owner_brain_id: string;
  duplicate_brain_id: string;
  reason: 'same_task_same_work';
}

export function workKeyOf(unit: CollaborativeUnit): string {
  return [unit.task_id, unit.domain, unit.capability_id, unit.action]
    .map((part) => part.trim().toLowerCase())
    .join('|');
}

export function findDuplicateWork(units: readonly CollaborativeUnit[]): DuplicateWorkFinding[] {
  const reachable = new Map<string, Set<string>>();
  const byId = new Map(units.map((unit) => [unit.unit_id, unit]));
  for (const unit of units) {
    const seen = new Set<string>();
    const queue = [...(unit.depends_on ?? [])];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (!byId.has(next) || seen.has(next)) continue;
      seen.add(next);
      queue.push(...(byId.get(next)?.depends_on ?? []));
    }
    reachable.set(unit.unit_id, seen);
  }

  const groups = new Map<string, CollaborativeUnit[]>();
  for (const unit of [...units].sort((left, right) => left.unit_id.localeCompare(right.unit_id))) {
    const key = workKeyOf(unit);
    const group = groups.get(key) ?? [];
    group.push(unit);
    groups.set(key, group);
  }

  const findings: DuplicateWorkFinding[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const keeper = group[0]!;
    for (const candidate of group.slice(1)) {
      const intentional =
        reachable.get(candidate.unit_id)?.has(keeper.unit_id) === true ||
        reachable.get(keeper.unit_id)?.has(candidate.unit_id) === true;
      if (intentional) continue;
      findings.push({
        task_id: keeper.task_id,
        work_key: key,
        kept_unit_id: keeper.unit_id,
        duplicate_unit_id: candidate.unit_id,
        owner_brain_id: keeper.brain_id,
        duplicate_brain_id: candidate.brain_id,
        reason: 'same_task_same_work',
      });
    }
  }
  return findings;
}
