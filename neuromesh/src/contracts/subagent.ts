import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { AgentId, SubAgentId, TeamId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { EvidenceLevel } from './evidence.js';
import { EVIDENCE_LEVELS } from './evidence.js';
import type { SchemaRef } from './common.js';
import { validateSchemaRef } from './common.js';

export const SUBAGENT_STATES = ['defined', 'ready', 'running', 'completed', 'failed', 'cancelled'] as const;
export type SubAgentState = (typeof SUBAGENT_STATES)[number];

export interface SubAgentParent {
  kind: 'agent' | 'team' | 'subagent';
  id: AgentId | TeamId | SubAgentId;
}

export interface SubAgentDelegation {
  max_depth: number;
  max_children: number;
  timeout_ms: number;
}

export interface SubAgentResultHandling {
  on_success: 'return' | 'merge';
  on_failure: 'return_error' | 'escalate';
  evidence_required: EvidenceLevel;
  report_to_parent: boolean;
}

export interface SubAgentContract {
  subagent_id: SubAgentId;
  contract_version: string;
  version: string;
  name: string;
  parent: SubAgentParent;
  purpose: string;
  scope: string[];
  input_schema: SchemaRef;
  output_schema: SchemaRef;
  allowed_capability_ids: string[];
  allowed_tool_ids: string[];
  delegation: SubAgentDelegation;
  result_handling: SubAgentResultHandling;
  state: SubAgentState;
  expires_at?: string;
}

export function validateSubAgent(value: unknown): SubAgentContract {
  const issues: IssueList = [];
  const subagent = (expectRecord(issues, value, '$') ? value : {}) as Partial<SubAgentContract>;
  try {
    expectString(issues, subagent.subagent_id, '$.subagent_id');
    if (typeof subagent.subagent_id === 'string') {
      try {
        assertIdOf('subagent', subagent.subagent_id);
      } catch (error) {
        issues.push({ path: '$.subagent_id', message: (error as Error).message });
      }
    }
    expectString(issues, subagent.contract_version, '$.contract_version');
    expectString(issues, subagent.version, '$.version');
    if (typeof subagent.version === 'string' && !isVersion(subagent.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, subagent.name, '$.name');
    if (expectRecord(issues, subagent.parent, '$.parent')) {
      expectEnum(issues, subagent.parent.kind, '$.parent.kind', ['agent', 'team', 'subagent']);
      expectString(issues, subagent.parent.id, '$.parent.id');
      if (typeof subagent.parent.id === 'string' && subagent.parent.kind) {
        try {
          assertIdOf(subagent.parent.kind, subagent.parent.id);
        } catch (error) {
          issues.push({ path: '$.parent.id', message: (error as Error).message });
        }
      }
    }
    expectString(issues, subagent.purpose, '$.purpose', { minLength: 12 });
    expectArray(issues, subagent.scope, '$.scope', { minLength: 1 });
    validateSchemaRef(issues, subagent.input_schema, '$.input_schema');
    validateSchemaRef(issues, subagent.output_schema, '$.output_schema');
    expectArray(issues, subagent.allowed_capability_ids, '$.allowed_capability_ids');
    expectArray(issues, subagent.allowed_tool_ids, '$.allowed_tool_ids');
    if (expectRecord(issues, subagent.delegation, '$.delegation')) {
      const delegation = subagent.delegation;
      check(
        issues,
        Number.isInteger(delegation.max_depth) && delegation.max_depth >= 0,
        '$.delegation.max_depth',
        'must be a non-negative integer',
      );
      check(
        issues,
        Number.isInteger(delegation.max_children) && delegation.max_children >= 0,
        '$.delegation.max_children',
        'must be a non-negative integer',
      );
      check(
        issues,
        Number.isFinite(delegation.timeout_ms) && delegation.timeout_ms > 0,
        '$.delegation.timeout_ms',
        'must be a positive number',
      );
    }
    if (expectRecord(issues, subagent.result_handling, '$.result_handling')) {
      const handling = subagent.result_handling;
      expectEnum(issues, handling.on_success, '$.result_handling.on_success', ['return', 'merge']);
      expectEnum(issues, handling.on_failure, '$.result_handling.on_failure', ['return_error', 'escalate']);
      expectEnum(issues, handling.evidence_required, '$.result_handling.evidence_required', EVIDENCE_LEVELS);
      check(issues, typeof handling.report_to_parent === 'boolean', '$.result_handling.report_to_parent', 'must be a boolean');
    }
    expectEnum(issues, subagent.state, '$.state', SUBAGENT_STATES);
    if (subagent.expires_at !== undefined) expectIsoTimestamp(issues, subagent.expires_at, '$.expires_at');
  } finally {
    finish('SubAgentContract', issues);
  }
  return subagent as SubAgentContract;
}
