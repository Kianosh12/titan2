import type { IssueList } from '../validation.js';
import { expectArray, expectEnum, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { CapabilityId, ToolId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance, SchemaRef } from './common.js';
import { validateProvenance, validateSchemaRef } from './common.js';
import type { AvailabilityState } from './resource.js';

export interface ToolContract {
  tool_id: ToolId;
  contract_version: string;
  version: string;
  name: string;
  description: string;
  domain: string;
  capability_ids: CapabilityId[];
  input_schema: SchemaRef;
  output_schema: SchemaRef;
  access: { scopes: string[]; requires_approval: boolean };
  availability: AvailabilityState;
  provenance: Provenance;
}

export function validateTool(value: unknown): ToolContract {
  const issues: IssueList = [];
  const tool = (expectRecord(issues, value, '$') ? value : {}) as Partial<ToolContract>;
  try {
    expectString(issues, tool.tool_id, '$.tool_id');
    if (typeof tool.tool_id === 'string') {
      try {
        assertIdOf('tool', tool.tool_id);
      } catch (error) {
        issues.push({ path: '$.tool_id', message: (error as Error).message });
      }
    }
    expectString(issues, tool.contract_version, '$.contract_version');
    expectString(issues, tool.version, '$.version');
    if (typeof tool.version === 'string' && !isVersion(tool.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, tool.name, '$.name');
    expectString(issues, tool.description, '$.description');
    expectString(issues, tool.domain, '$.domain');
    if (expectArray(issues, tool.capability_ids, '$.capability_ids')) {
      tool.capability_ids!.forEach((id, index) => expectString(issues, id, `$.capability_ids[${index}]`));
    }
    validateSchemaRef(issues, tool.input_schema, '$.input_schema');
    validateSchemaRef(issues, tool.output_schema, '$.output_schema');
    if (expectRecord(issues, tool.access, '$.access')) {
      expectArray(issues, tool.access.scopes, '$.access.scopes', { minLength: 1 });
      if (typeof tool.access.requires_approval !== 'boolean') {
        issues.push({ path: '$.access.requires_approval', message: 'must be a boolean' });
      }
    }
    expectEnum(issues, tool.availability, '$.availability', ['available', 'degraded', 'unavailable', 'unknown']);
    validateProvenance(issues, tool.provenance, '$.provenance');
  } finally {
    finish('ToolContract', issues);
  }
  return tool as ToolContract;
}
