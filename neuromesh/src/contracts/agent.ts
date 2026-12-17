import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { AgentId, CapabilityId, ModelId, ResourceId, SkillId, SubAgentId, ToolId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions, Provenance, SchemaRef } from './common.js';
import { validateProvenance, validateSchemaRef } from './common.js';
import type { EvaluationCriterion } from './evaluation.js';
import { validateCriteria } from './evaluation.js';
import type { PromptLayerKey } from '../prompt/layers.js';
import { MANDATORY_AGENT_LAYERS, PROMPT_LAYER_KEYS } from '../prompt/layers.js';

export const AGENT_LIFECYCLE_STATES = [
  'defined',
  'registered',
  'ready',
  'assigned',
  'running',
  'waiting',
  'suspended',
  'retired',
] as const;
export type AgentLifecycleState = (typeof AGENT_LIFECYCLE_STATES)[number];

export interface PromptLayerBinding {
  layer: PromptLayerKey;
  fragment_id: string;
  version: string;
  required: boolean;
}

export interface IOContract {
  name: string;
  description: string;
  schema: SchemaRef;
}

export interface ProcessStep {
  step: number;
  action: string;
  produces: string;
}

export interface ModelPolicy {
  required_capabilities: string[];
  preferred_model_ids: ModelId[];
  fallback: 'fail' | 'degrade' | 'escalate';
  routing_constraints: string[];
}

export interface FailureBehavior {
  on_tool_error: 'retry' | 'degrade' | 'fail' | 'escalate';
  on_validation_error: 'retry' | 'degrade' | 'fail' | 'escalate';
  on_budget_exhausted: 'stop' | 'escalate';
  max_retries: number;
  report_evidence: boolean;
}

export interface AgentDefinition {
  agent_id: AgentId;
  contract_version: string;
  version: string;
  name: string;
  domain: string;
  specialty: string;
  mission: string;
  responsibilities: string[];
  boundaries: string[];
  process: ProcessStep[];
  inputs: IOContract[];
  outputs: IOContract[];
  prompt_layer_bindings: PromptLayerBinding[];
  model_policy: ModelPolicy;
  skill_ids: SkillId[];
  tool_ids: ToolId[];
  subagent_ids: SubAgentId[];
  capability_ids: CapabilityId[];
  resource_ids: ResourceId[];
  evaluation: EvaluationCriterion[];
  failure_behavior: FailureBehavior;
  provenance: Provenance;
  extensions?: Extensions;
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

export function validateAgentDefinition(value: unknown): AgentDefinition {
  const issues: IssueList = [];
  const agent = (expectRecord(issues, value, '$') ? value : {}) as Partial<AgentDefinition>;
  try {
    checkPrefixed(issues, 'agent', agent.agent_id, '$.agent_id');
    expectString(issues, agent.contract_version, '$.contract_version');
    expectString(issues, agent.version, '$.version');
    if (typeof agent.version === 'string' && !isVersion(agent.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, agent.name, '$.name');
    expectString(issues, agent.domain, '$.domain');
    expectString(issues, agent.specialty, '$.specialty');
    expectString(issues, agent.mission, '$.mission', { minLength: 12 });
    expectArray(issues, agent.responsibilities, '$.responsibilities', { minLength: 1 });
    expectArray(issues, agent.boundaries, '$.boundaries', { minLength: 1 });
    if (expectArray(issues, agent.process, '$.process', { minLength: 1 })) {
      agent.process!.forEach((step, index) => {
        const at = `$.process[${index}]`;
        if (!expectRecord(issues, step, at)) return;
        check(issues, Number.isInteger(step.step) && step.step >= 1, `${at}.step`, 'must be a positive integer');
        expectString(issues, step.action, `${at}.action`);
        expectString(issues, step.produces, `${at}.produces`);
      });
    }
    const validateIO = (list: unknown, path: string) => {
      if (!expectArray(issues, list, path, { minLength: 1 })) return;
      (list as unknown[]).forEach((io, index) => {
        const at = `${path}[${index}]`;
        if (!expectRecord(issues, io, at)) return;
        const contract = io as Partial<IOContract>;
        expectString(issues, contract.name, `${at}.name`);
        expectString(issues, contract.description, `${at}.description`);
        validateSchemaRef(issues, contract.schema, `${at}.schema`);
      });
    };
    validateIO(agent.inputs, '$.inputs');
    validateIO(agent.outputs, '$.outputs');

    if (expectArray(issues, agent.prompt_layer_bindings, '$.prompt_layer_bindings', { minLength: 1 })) {
      const bound = new Set<string>();
      agent.prompt_layer_bindings!.forEach((binding, index) => {
        const at = `$.prompt_layer_bindings[${index}]`;
        if (!expectRecord(issues, binding, at)) return;
        if (!binding.layer || !PROMPT_LAYER_KEYS.includes(binding.layer)) {
          issues.push({ path: `${at}.layer`, message: `must be one of: ${PROMPT_LAYER_KEYS.join(', ')}` });
          return;
        }
        bound.add(binding.layer);
        expectString(issues, binding.fragment_id, `${at}.fragment_id`);
        expectString(issues, binding.version, `${at}.version`);
        check(issues, typeof binding.required === 'boolean', `${at}.required`, 'must be a boolean');
      });
      for (const layer of MANDATORY_AGENT_LAYERS) {
        if (!bound.has(layer)) {
          issues.push({ path: '$.prompt_layer_bindings', message: `mandatory layer "${layer}" is not bound` });
        }
      }
    }

    if (expectRecord(issues, agent.model_policy, '$.model_policy')) {
      const policy = agent.model_policy;
      expectArray(issues, policy.required_capabilities, '$.model_policy.required_capabilities', { minLength: 1 });
      if (expectArray(issues, policy.preferred_model_ids, '$.model_policy.preferred_model_ids')) {
        policy.preferred_model_ids!.forEach((id, index) =>
          checkPrefixed(issues, 'model', id, `$.model_policy.preferred_model_ids[${index}]`),
        );
      }
      expectEnum(issues, policy.fallback, '$.model_policy.fallback', ['fail', 'degrade', 'escalate']);
      expectArray(issues, policy.routing_constraints, '$.model_policy.routing_constraints');
    }

    for (const [field, kind] of [
      ['skill_ids', 'skill'],
      ['tool_ids', 'tool'],
      ['subagent_ids', 'subagent'],
      ['capability_ids', 'capability'],
      ['resource_ids', 'resource'],
    ] as const) {
      const list = agent[field];
      if (expectArray(issues, list, `$.${field}`)) {
        list.forEach((id, index) => checkPrefixed(issues, kind, id, `$.${field}[${index}]`));
      }
    }

    validateCriteria(issues, agent.evaluation, '$.evaluation', 1);

    if (expectRecord(issues, agent.failure_behavior, '$.failure_behavior')) {
      const behavior = agent.failure_behavior;
      const recovery = ['retry', 'degrade', 'fail', 'escalate'];
      expectEnum(issues, behavior.on_tool_error, '$.failure_behavior.on_tool_error', recovery);
      expectEnum(issues, behavior.on_validation_error, '$.failure_behavior.on_validation_error', recovery);
      expectEnum(issues, behavior.on_budget_exhausted, '$.failure_behavior.on_budget_exhausted', ['stop', 'escalate']);
      check(
        issues,
        typeof behavior.max_retries === 'number' && Number.isInteger(behavior.max_retries) && behavior.max_retries >= 0,
        '$.failure_behavior.max_retries',
        'must be a non-negative integer',
      );
      check(issues, typeof behavior.report_evidence === 'boolean', '$.failure_behavior.report_evidence', 'must be a boolean');
    }
    validateProvenance(issues, agent.provenance, '$.provenance');
  } finally {
    finish('AgentDefinition', issues);
  }
  return agent as AgentDefinition;
}
