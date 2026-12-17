import type { IssueList } from '../validation.js';
import { check, expectArray, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { AgentId, BrainId, SkillId, TeamId, ToolId, UnitId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { EvaluationCriterion } from './evaluation.js';
import { validateCriteria } from './evaluation.js';
import type { SchemaRef } from './common.js';
import { validateSchemaRef } from './common.js';

export interface TeamRole {
  role: string;
  agent_ids: AgentId[];
}

export interface Team {
  team_id: TeamId;
  contract_version: string;
  version: string;
  name: string;
  purpose: string;
  unit_id: UnitId;
  brain_id: BrainId;
  member_agent_ids: AgentId[];
  roles: TeamRole[];
  shared_skill_ids: SkillId[];
  shared_tool_ids: ToolId[];
  shared_context_refs: string[];
  comms_channel: string;
  output_schema: SchemaRef;
  quality_criteria: EvaluationCriterion[];
  escalation_path: string[];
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

export function validateTeam(value: unknown): Team {
  const issues: IssueList = [];
  const team = (expectRecord(issues, value, '$') ? value : {}) as Partial<Team>;
  try {
    checkPrefixed(issues, 'team', team.team_id, '$.team_id');
    expectString(issues, team.contract_version, '$.contract_version');
    expectString(issues, team.version, '$.version');
    if (typeof team.version === 'string' && !isVersion(team.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, team.name, '$.name');
    expectString(issues, team.purpose, '$.purpose', { minLength: 12 });
    checkPrefixed(issues, 'unit', team.unit_id, '$.unit_id');
    checkPrefixed(issues, 'brain', team.brain_id, '$.brain_id');
    if (expectArray(issues, team.member_agent_ids, '$.member_agent_ids', { minLength: 1 })) {
      team.member_agent_ids!.forEach((id, index) => checkPrefixed(issues, 'agent', id, `$.member_agent_ids[${index}]`));
    }
    if (expectArray(issues, team.roles, '$.roles', { minLength: 1 })) {
      const members = new Set<string>(team.member_agent_ids ?? []);
      team.roles!.forEach((role, index) => {
        const at = `$.roles[${index}]`;
        if (!expectRecord(issues, role, at)) return;
        expectString(issues, role.role, `${at}.role`);
        if (expectArray(issues, role.agent_ids, `${at}.agent_ids`, { minLength: 1 })) {
          role.agent_ids!.forEach((id, agentIndex) => {
            checkPrefixed(issues, 'agent', id, `${at}.agent_ids[${agentIndex}]`);
            if (members.size > 0 && !members.has(id)) {
              issues.push({ path: `${at}.agent_ids[${agentIndex}]`, message: 'role agent is not a team member' });
            }
          });
        }
      });
    }
    if (expectArray(issues, team.shared_skill_ids, '$.shared_skill_ids')) {
      team.shared_skill_ids!.forEach((id, index) => checkPrefixed(issues, 'skill', id, `$.shared_skill_ids[${index}]`));
    }
    if (expectArray(issues, team.shared_tool_ids, '$.shared_tool_ids')) {
      team.shared_tool_ids!.forEach((id, index) => checkPrefixed(issues, 'tool', id, `$.shared_tool_ids[${index}]`));
    }
    expectArray(issues, team.shared_context_refs, '$.shared_context_refs');
    check(issues, typeof team.comms_channel === 'string' && team.comms_channel.length > 0, '$.comms_channel', 'must be a channel name');
    validateSchemaRef(issues, team.output_schema, '$.output_schema');
    validateCriteria(issues, team.quality_criteria, '$.quality_criteria', 1);
    expectArray(issues, team.escalation_path, '$.escalation_path', { minLength: 1 });
  } finally {
    finish('Team', issues);
  }
  return team as Team;
}
