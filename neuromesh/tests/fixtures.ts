import type { AgentDefinition } from '../src/contracts/agent.js';
import type { BrainContract, DecisionRight } from '../src/contracts/brain.js';
import type { MissionDefinition } from '../src/contracts/mission.js';
import type { OrganizationalUnit } from '../src/contracts/unit.js';
import type { Team } from '../src/contracts/team.js';
import type { SkillDefinition } from '../src/contracts/skill.js';
import type { SubAgentContract } from '../src/contracts/subagent.js';
import type { SchemaRef } from '../src/contracts/common.js';
import { CONTRACT_VERSION } from '../src/version.js';

export const NOW = '2026-12-05T00:00:00.000Z';
export const fixedClock = { now: () => NOW };

export function ref(schemaId: string): SchemaRef {
  return { schema_id: schemaId, version: '1.0.0', dialect: 'json-schema' };
}

export function brain(overrides: Partial<BrainContract> = {}): BrainContract {
  const base: BrainContract = {
    brain_id: 'brn_core' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    type: 'central',
    name: 'Core Brain',
    domain: 'core',
    charter: 'Owns global policy for the test organization.',
    decision_rights: ['mission.plan', 'mission.assign'],
    autonomy: {
      level: 'bounded',
      decisions_within_budget: true,
      escalation_rules: ['escalate destructive changes'],
    },
    governance: {
      parent_brain_id: null,
      child_brain_ids: [],
      arbitration: 'central_decides',
      policy_inheritance: 'inherit_then_override',
    },
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
    delegation: { grants: [], max_depth: 2, revocable: true },
    owned_agent_ids: [],
    skill_ids: [],
    tool_ids: [],
    resource_ids: [],
    prompt_layer_refs: ['global_constitution'],
    provenance: { origin: 'authored', sources: [] },
  };
  return { ...base, ...overrides } as BrainContract;
}

export function teamBrain(overrides: Partial<BrainContract> = {}): BrainContract {
  return brain({
    brain_id: 'brn_team' as never,
    type: 'team',
    name: 'Team Brain',
    domain: 'core',
    charter: 'Governs a local team inside delegated authority.',
    decision_rights: ['mission.plan'],
    governance: {
      parent_brain_id: 'brn_core' as never,
      child_brain_ids: [],
      arbitration: 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
    ...overrides,
  } as Partial<BrainContract>);
}

let counter = 0;
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${prefix}${counter}`;
}

export function mission(overrides: Partial<MissionDefinition> = {}): MissionDefinition {
  const base: MissionDefinition = {
    mission_id: 'msn_test' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    title: 'Verify the foundation',
    objective: 'Prove that the NeuroMesh foundation validates and renders deterministically.',
    constraints: ['no network access'],
    ownership: { brain_id: 'brn_core' as never },
    priority: 'normal',
    budget: {
      max_tokens: 1000,
      max_cost_units: 10,
      max_wall_ms: 60000,
      max_tool_calls: 5,
      max_agents: 2,
      max_retries: 1,
    },
    criteria: [
      {
        criterion_id: 'verified',
        description: 'The foundation behaviour is verified by a test',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'verified',
      },
    ],
  };
  return { ...base, ...overrides } as MissionDefinition;
}

export function agent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  const id = (overrides.agent_id as string) ?? uid('agt');
  const base: AgentDefinition = {
    agent_id: id as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Fixture Agent',
    domain: 'testing',
    specialty: 'fixture behaviour',
    mission: 'Exercise the agent contract without touching a real model.',
    responsibilities: ['Validate the contract'],
    boundaries: ['Must not call a model'],
    process: [{ step: 1, action: 'read fixtures', produces: 'validated shape' }],
    inputs: [{ name: 'request', description: 'Fixture request', schema: ref('fixture.input') }],
    outputs: [{ name: 'result', description: 'Fixture result', schema: ref('fixture.output') }],
    prompt_layer_bindings: [
      { layer: 'agent_identity', fragment_id: `identity.${id}`, version: '1.0.0', required: true },
      { layer: 'output_contract', fragment_id: `output.${id}`, version: '1.0.0', required: true },
      { layer: 'evaluation_criteria', fragment_id: `eval.${id}`, version: '1.0.0', required: true },
    ],
    model_policy: {
      required_capabilities: ['tool_calls'],
      preferred_model_ids: [],
      fallback: 'fail',
      routing_constraints: [],
    },
    skill_ids: [],
    tool_ids: [],
    subagent_ids: [],
    capability_ids: [],
    resource_ids: [],
    evaluation: [
      {
        criterion_id: 'valid',
        description: 'The fixture validates',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'executed',
      },
    ],
    failure_behavior: {
      on_tool_error: 'retry',
      on_validation_error: 'fail',
      on_budget_exhausted: 'escalate',
      max_retries: 1,
      report_evidence: true,
    },
    provenance: { origin: 'authored', sources: [] },
  };
  return { ...base, ...overrides } as AgentDefinition;
}

export function unit(overrides: Partial<OrganizationalUnit> = {}): OrganizationalUnit {
  const base: OrganizationalUnit = {
    unit_id: 'unt_core' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Core Unit',
    domain: 'core',
    charter: 'Holds the core test teams and their agents.',
    brain_id: 'brn_core' as never,
    parent_unit_id: null,
    team_ids: [],
    agent_ids: [],
    skill_ids: [],
    resource_ids: [],
    delegation_boundaries: ['no publishing'],
    evaluation: [
      {
        criterion_id: 'unit-ok',
        description: 'The unit behaves',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'executed',
      },
    ],
  };
  return { ...base, ...overrides } as OrganizationalUnit;
}

export function team(overrides: Partial<Team> = {}): Team {
  const base: Team = {
    team_id: 'tm_core' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Core Team',
    purpose: 'Exercises the team contract inside one unit.',
    unit_id: 'unt_core' as never,
    brain_id: 'brn_team' as never,
    member_agent_ids: [],
    roles: [{ role: 'doer', agent_ids: [] }],
    shared_skill_ids: [],
    shared_tool_ids: [],
    shared_context_refs: [],
    comms_channel: 'team.core',
    output_schema: ref('team.output'),
    quality_criteria: [
      {
        criterion_id: 'team-ok',
        description: 'Team output meets the bar',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'executed',
      },
    ],
    escalation_path: ['brn_team', 'brn_core'],
  };
  return { ...base, ...overrides } as Team;
}

export function skill(overrides: Partial<SkillDefinition> = {}): SkillDefinition {
  const id = (overrides.skill_id as string) ?? uid('skl');
  const base: SkillDefinition = {
    skill_id: id as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Fixture Skill',
    domain: 'testing',
    description: 'A fixture skill used by contract tests.',
    instructions: 'Read the fixture, validate it, and report the result with evidence.',
    required_capability_ids: [],
    dependency_ids: [],
    compatible_agent_ids: [],
    tool_ids: [],
    input_schema: ref('skill.input'),
    output_schema: ref('skill.output'),
    validation: { procedure: ['validate'], checks: ['shape is valid'] },
    provenance: { origin: 'authored', sources: [] },
  };
  return { ...base, ...overrides } as SkillDefinition;
}

export function subagent(overrides: Partial<SubAgentContract> = {}): SubAgentContract {
  const id = (overrides.subagent_id as string) ?? uid('sub');
  const base: SubAgentContract = {
    subagent_id: id as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Fixture SubAgent',
    parent: { kind: 'agent', id: 'agt_parent' as never },
    purpose: 'Handle one bounded sub-task for the parent agent.',
    scope: ['read'],
    input_schema: ref('sub.input'),
    output_schema: ref('sub.output'),
    allowed_capability_ids: [],
    allowed_tool_ids: [],
    delegation: { max_depth: 1, max_children: 2, timeout_ms: 1000 },
    result_handling: {
      on_success: 'return',
      on_failure: 'return_error',
      evidence_required: 'executed',
      report_to_parent: true,
    },
    state: 'defined',
  };
  return { ...base, ...overrides } as SubAgentContract;
}
