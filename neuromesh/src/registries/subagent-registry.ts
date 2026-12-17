import type { SubAgentContract } from '../contracts/subagent.js';
import { validateSubAgent } from '../contracts/subagent.js';
import { CycleError, ValidationError } from '../errors.js';
import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import { Registry } from './registry.js';

export class SubAgentRegistry extends Registry<SubAgentContract> {
  constructor() {
    super({
      collection: 'SubAgentRegistry',
      idOf: (subagent) => subagent.subagent_id,
      validate: validateSubAgent,
    });
  }

  childrenOf(parentId: string): SubAgentContract[] {
    return this.list().filter((subagent) => subagent.parent.id === parentId);
  }

  /**
   * Delegation invariants: no cycles, no subagent deeper than the delegation
   * depth allows, and no parent with more children than it permits.
   */
  validateTree(): void {
    const issues: IssueList = [];
    const byParent = new Map<string, SubAgentContract[]>();
    for (const subagent of this.list()) {
      const siblings = byParent.get(subagent.parent.id) ?? [];
      siblings.push(subagent);
      byParent.set(subagent.parent.id, siblings);
    }
    for (const [parentId, children] of byParent) {
      const parent = this.latest(parentId);
      if (parent && children.length > parent.delegation.max_children) {
        issues.push({
          path: parentId,
          message: `${children.length} children exceed max_children ${parent.delegation.max_children}`,
        });
      }
    }
    for (const subagent of this.list()) {
      const seen = new Set<string>([subagent.subagent_id]);
      let current: SubAgentContract | undefined = subagent;
      let depth = 0;
      while (current && current.parent.kind === 'subagent') {
        const parent = this.latest(current.parent.id);
        if (!parent) break;
        if (seen.has(parent.subagent_id)) {
          throw new CycleError('SubAgent tree', [...seen]);
        }
        seen.add(parent.subagent_id);
        depth += 1;
        if (depth > parent.delegation.max_depth) {
          issues.push({ path: parent.subagent_id, message: 'delegation depth exceeded' });
        }
        current = parent;
      }
    }
    finish('SubAgentRegistry', issues);
  }
}

/** Kept explicit: a subagent may never be its own parent. */
export function assertNotSelfParent(subagent: SubAgentContract): void {
  if ((subagent.parent.id as string) === (subagent.subagent_id as string)) {
    throw new ValidationError('SubAgentContract', [{ path: '$.parent.id', message: 'a subagent cannot parent itself' }]);
  }
}
