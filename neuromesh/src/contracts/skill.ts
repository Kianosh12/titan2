import type { IssueList } from '../validation.js';
import { check, expectArray, expectRecord, expectString, finish } from '../validation.js';
import { isVersion, satisfiesVersion } from '../version.js';
import type { AgentId, CapabilityId, SkillId, ToolId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance, SchemaRef } from './common.js';
import { validateProvenance, validateSchemaRef } from './common.js';

export interface SkillDependency {
  skill_id: SkillId;
  range: string;
}

export interface SkillValidationPlan {
  procedure: string[];
  checks: string[];
}

export interface SkillDefinition {
  skill_id: SkillId;
  contract_version: string;
  version: string;
  name: string;
  domain: string;
  description: string;
  instructions: string;
  required_capability_ids: CapabilityId[];
  dependency_ids: SkillDependency[];
  compatible_agent_ids: AgentId[];
  tool_ids: ToolId[];
  input_schema: SchemaRef;
  output_schema: SchemaRef;
  validation: SkillValidationPlan;
  provenance: Provenance;
}

function checkPrefixed(issues: IssueList, kind: Parameters<typeof assertIdOf>[0], value: unknown, path: string): void {
  expectString(issues, value, path);
  if (typeof value === 'string') {
    try {
      assertIdOf(kind, value);
    } catch (error) {
      issues.push({ path, message: (error as Error).message });
    }
  }
}

export function validateSkillDefinition(value: unknown): SkillDefinition {
  const issues: IssueList = [];
  const skill = (expectRecord(issues, value, '$') ? value : {}) as Partial<SkillDefinition>;
  try {
    checkPrefixed(issues, 'skill', skill.skill_id, '$.skill_id');
    expectString(issues, skill.contract_version, '$.contract_version');
    expectString(issues, skill.version, '$.version');
    if (typeof skill.version === 'string' && !isVersion(skill.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, skill.name, '$.name');
    expectString(issues, skill.domain, '$.domain');
    expectString(issues, skill.description, '$.description');
    expectString(issues, skill.instructions, '$.instructions', { minLength: 16 });
    if (expectArray(issues, skill.required_capability_ids, '$.required_capability_ids')) {
      skill.required_capability_ids!.forEach((id, index) =>
        checkPrefixed(issues, 'capability', id, `$.required_capability_ids[${index}]`),
      );
    }
    if (expectArray(issues, skill.dependency_ids, '$.dependency_ids')) {
      skill.dependency_ids!.forEach((dependency, index) => {
        const at = `$.dependency_ids[${index}]`;
        if (!expectRecord(issues, dependency, at)) return;
        checkPrefixed(issues, 'skill', dependency.skill_id, `${at}.skill_id`);
        expectString(issues, dependency.range, `${at}.range`);
        check(
          issues,
          typeof dependency.range === 'string' &&
            (dependency.range === '*' || ['^', '~'].includes(dependency.range[0] ?? '') || isVersion(dependency.range)),
          `${at}.range`,
          'must be "*", "^x.y.z", "~x.y.z" or an exact version',
        );
      });
    }
    if (expectArray(issues, skill.compatible_agent_ids, '$.compatible_agent_ids')) {
      skill.compatible_agent_ids!.forEach((id, index) =>
        checkPrefixed(issues, 'agent', id, `$.compatible_agent_ids[${index}]`),
      );
    }
    if (expectArray(issues, skill.tool_ids, '$.tool_ids')) {
      skill.tool_ids!.forEach((id, index) => checkPrefixed(issues, 'tool', id, `$.tool_ids[${index}]`));
    }
    validateSchemaRef(issues, skill.input_schema, '$.input_schema');
    validateSchemaRef(issues, skill.output_schema, '$.output_schema');
    if (expectRecord(issues, skill.validation, '$.validation')) {
      expectArray(issues, skill.validation.procedure, '$.validation.procedure', { minLength: 1 });
      expectArray(issues, skill.validation.checks, '$.validation.checks', { minLength: 1 });
    }
    validateProvenance(issues, skill.provenance, '$.provenance');
  } finally {
    finish('SkillDefinition', issues);
  }
  return skill as SkillDefinition;
}

/** A skill may only be attached to an agent when its dependency ranges are satisfiable. */
export function skillDependenciesSatisfied(
  skill: SkillDefinition,
  available: ReadonlyMap<string, string>,
): { ok: boolean; missing: string[]; mismatched: string[] } {
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const dependency of skill.dependency_ids) {
    const version = available.get(dependency.skill_id);
    if (!version) missing.push(dependency.skill_id);
    else if (!satisfiesVersion(version, dependency.range)) mismatched.push(`${dependency.skill_id}@${version} !${dependency.range}`);
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}
