/**
 * Phase 6 scoped cross-brain knowledge sharing.
 *
 * A brain sees only what its owner shared with it. Global sharing requires a
 * validated record; synchronization reports both sides of every conflict and
 * never picks a winner, so contradictions survive the exchange.
 */
import { HierarchyError } from '../hierarchy/errors.js';
import type { MemoryRecordV1 } from './contracts.js';
import type { MemoryFabric } from './fabric.js';

export interface ShareRequest {
  memory_id: string;
  by_brain_id: string;
  share: 'team' | 'global';
  team_ids?: string[];
  at: string;
}

export interface KnowledgeConflict {
  subject: string;
  a: { memory_id: string; statement: string; lifecycle: string };
  b: { memory_id: string; statement: string; lifecycle: string };
}

export interface SyncResult {
  shared: string[];
  conflicts: KnowledgeConflict[];
  linked: number;
}

export class CrossBrainSharing {
  readonly #fabric: MemoryFabric;

  constructor(fabric: MemoryFabric) {
    this.#fabric = fabric;
  }

  async publish(request: ShareRequest): Promise<MemoryRecordV1> {
    if (request.share === 'team' && (!request.team_ids || request.team_ids.length === 0)) {
      throw new HierarchyError('invalid_contract', 'team sharing needs at least one team id');
    }
    return this.#fabric.setShare(
      request.memory_id,
      { by_brain_id: request.by_brain_id, share: request.share, ...(request.team_ids ? { team_ids: request.team_ids } : {}) },
      request.at,
    );
  }

  /** True when `viewer` may read the record under its scope only. */
  visibleTo(record: MemoryRecordV1, viewer: { brain_id: string; mission_id: string; team_ids?: string[] }): boolean {
    if (record.category === 'working') return record.owner_brain_id === viewer.brain_id;
    switch (record.scope.share) {
      case 'global':
        return true;
      case 'mission':
        return record.mission_id === viewer.mission_id;
      case 'team':
        return record.owner_brain_id === viewer.brain_id || record.scope.team_ids.some((id) => viewer.team_ids?.includes(id));
      case 'brain':
      default:
        return record.owner_brain_id === viewer.brain_id;
    }
  }

  /**
   * Compare what two brains can both see. Conflicting statements are reported
   * with both sides and linked, never resolved by recency or by the caller.
   */
  async sync(
    a: { brain_id: string; mission_id: string; team_ids?: string[] },
    b: { brain_id: string; mission_id: string; team_ids?: string[] },
    at: string,
  ): Promise<SyncResult> {
    const all = await this.#fabric.list({});
    const visibleA = all.filter((record) => this.visibleTo(record, a));
    const visibleB = new Map(all.filter((record) => this.visibleTo(record, b)).map((record) => [record.memory_id, record]));
    const shared = visibleA.filter((record) => visibleB.has(record.memory_id)).map((record) => record.memory_id);
    const bySubject = new Map<string, MemoryRecordV1[]>();
    const seen = new Set<string>();
    for (const record of [...visibleA, ...visibleB.values()]) {
      if (record.lifecycle === 'archived' || record.lifecycle === 'rejected') continue;
      if (seen.has(record.memory_id)) continue;
      seen.add(record.memory_id);
      bySubject.set(record.subject, [...(bySubject.get(record.subject) ?? []), record]);
    }
    const conflicts: KnowledgeConflict[] = [];
    let linked = 0;
    for (const [subject, group] of [...bySubject.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const fromA = group.filter((record) => record.owner_brain_id === a.brain_id);
      const fromB = group.filter((record) => record.owner_brain_id === b.brain_id);
      for (const recordA of fromA) {
        for (const recordB of fromB) {
          if (recordA.statement === recordB.statement) continue;
          conflicts.push({
            subject,
            a: { memory_id: recordA.memory_id, statement: recordA.statement, lifecycle: recordA.lifecycle },
            b: { memory_id: recordB.memory_id, statement: recordB.statement, lifecycle: recordB.lifecycle },
          });
          const reconciled = await this.#fabric.reconcile(recordA.memory_id, at);
          linked += reconciled.conflicts.length > 0 ? 1 : 0;
        }
      }
    }
    return { shared, conflicts, linked };
  }
}
