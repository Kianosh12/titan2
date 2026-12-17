import type { IssueList } from '../validation.js';
import { check, expectArray, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { AgentId, BrainId, ResourceId, SkillId, TeamId, UnitId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { EvaluationCriterion } from './evaluation.js';
import { validateCriteria } from './evaluation.js';

export interface OrganizationalUnit {
  unit_id: UnitId;
  contract_version: string;
  version: string;
  name: string;
  domain: string;
  charter: string;
  brain_id: BrainId;
  parent_unit_id: UnitId | null;
  team_ids: TeamId[];
  agent_ids: AgentId[];
  skill_ids: SkillId[];
  resource_ids: ResourceId[];
  delegation_boundaries: string[];
  evaluation: EvaluationCriterion[];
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

export function validateUnit(value: unknown): OrganizationalUnit {
  const issues: IssueList = [];
  const unit = (expectRecord(issues, value, '$') ? value : {}) as Partial<OrganizationalUnit>;
  try {
    checkPrefixed(issues, 'unit', unit.unit_id, '$.unit_id');
    expectString(issues, unit.contract_version, '$.contract_version');
    expectString(issues, unit.version, '$.version');
    if (typeof unit.version === 'string' && !isVersion(unit.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, unit.name, '$.name');
    expectString(issues, unit.domain, '$.domain');
    expectString(issues, unit.charter, '$.charter', { minLength: 12 });
    checkPrefixed(issues, 'brain', unit.brain_id, '$.brain_id');
    if (unit.parent_unit_id !== null && unit.parent_unit_id !== undefined) {
      checkPrefixed(issues, 'unit', unit.parent_unit_id, '$.parent_unit_id');
    }
    if (expectArray(issues, unit.team_ids, '$.team_ids')) {
      unit.team_ids!.forEach((id, index) => checkPrefixed(issues, 'team', id, `$.team_ids[${index}]`));
    }
    if (expectArray(issues, unit.agent_ids, '$.agent_ids')) {
      unit.agent_ids!.forEach((id, index) => checkPrefixed(issues, 'agent', id, `$.agent_ids[${index}]`));
    }
    if (expectArray(issues, unit.skill_ids, '$.skill_ids')) {
      unit.skill_ids!.forEach((id, index) => checkPrefixed(issues, 'skill', id, `$.skill_ids[${index}]`));
    }
    if (expectArray(issues, unit.resource_ids, '$.resource_ids')) {
      unit.resource_ids!.forEach((id, index) => checkPrefixed(issues, 'resource', id, `$.resource_ids[${index}]`));
    }
    expectArray(issues, unit.delegation_boundaries, '$.delegation_boundaries', { minLength: 1 });
    validateCriteria(issues, unit.evaluation, '$.evaluation', 1);
  } finally {
    finish('OrganizationalUnit', issues);
  }
  return unit as OrganizationalUnit;
}
