import type { SkillDefinition, SkillDependency } from '../contracts/skill.js';
import { skillDependenciesSatisfied, validateSkillDefinition } from '../contracts/skill.js';
import { CycleError, NotFoundError, ValidationError } from '../errors.js';
import { satisfiesVersion } from '../version.js';
import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import { Registry } from './registry.js';

export class SkillRegistry extends Registry<SkillDefinition> {
  constructor() {
    super({
      collection: 'SkillRegistry',
      idOf: (skill) => skill.skill_id,
      validate: validateSkillDefinition,
    });
  }

  /**
   * Dependency-first order for a requested set of skills. Cycles and unsatisfied
   * version ranges are hard errors; nothing is silently skipped.
   */
  resolveOrder(skillIds: readonly string[]): SkillDefinition[] {
    const ordered: SkillDefinition[] = [];
    const visited = new Set<string>();
    const stack: string[] = [];

    const visit = (id: string) => {
      if (visited.has(id)) return;
      const position = stack.indexOf(id);
      if (position !== -1) throw new CycleError('Skill dependency graph', [...stack.slice(position), id]);
      const skill = this.latest(id);
      if (!skill) throw new NotFoundError('SkillRegistry', id);
      stack.push(id);
      for (const dependency of skill.dependency_ids) {
        const resolved = this.latest(dependency.skill_id);
        if (!resolved) {
          throw new ValidationError('SkillRegistry', [
            { path: `${id}.dependency_ids`, message: `missing dependency ${dependency.skill_id}` },
          ]);
        }
        if (!satisfiesVersion(resolved.version, dependency.range)) {
          throw new ValidationError('SkillRegistry', [
            {
              path: `${id}.dependency_ids`,
              message: `${dependency.skill_id}@${resolved.version} does not satisfy ${dependency.range}`,
            },
          ]);
        }
        visit(dependency.skill_id);
      }
      stack.pop();
      visited.add(id);
      ordered.push(skill);
    };

    for (const id of skillIds) visit(id);
    return ordered;
  }

  /** Every registered skill must have satisfiable dependencies inside the registry. */
  validateAll(): void {
    const available = new Map<string, string>();
    for (const skill of this.list()) available.set(skill.skill_id, skill.version);
    const issues: IssueList = [];
    for (const skill of this.list()) {
      const result = skillDependenciesSatisfied(skill, available);
      for (const missing of result.missing) {
        issues.push({ path: `${skill.skill_id}.dependency_ids`, message: `missing dependency ${missing}` });
      }
      for (const mismatch of result.mismatched) {
        issues.push({ path: `${skill.skill_id}.dependency_ids`, message: `version mismatch ${mismatch}` });
      }
    }
    finish('SkillRegistry', issues);
  }

  compatibleWith(skill: SkillDefinition, agentId: string): boolean {
    return skill.compatible_agent_ids.length === 0 || skill.compatible_agent_ids.includes(agentId as never);
  }

  dependencyStatus(skill: SkillDefinition): { ok: boolean; missing: string[]; mismatched: string[] } {
    const available = new Map<string, string>();
    for (const known of this.list()) available.set(known.skill_id, known.version);
    return skillDependenciesSatisfied(skill, available);
  }

  ownDependencies(skill: SkillDefinition): SkillDependency[] {
    return skill.dependency_ids.slice();
  }
}
