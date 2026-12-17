import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import type { OrganizationalNode, CapabilityDeclaration } from '../src/hierarchy/index.js';
import { HIERARCHY_CONTRACT_VERSION } from '../src/hierarchy/index.js';
import { brain, teamBrain } from './fixtures.js';

export const MISSION = 'msn_mission1';

export function centralBrainContract(overrides: Partial<BrainContractV2> = {}): BrainContractV2 {
  return brain({
    brain_id: 'brn_core' as never,
    type: 'central',
    name: 'Core Brain',
    decision_rights: ['mission.plan', 'mission.assign', 'mission.approve', 'conflict.resolve', 'policy.set', 'resource.allocate'],
    governance: { parent_brain_id: null, child_brain_ids: [], arbitration: 'central_decides', policy_inheritance: 'inherit_then_override' },
    scope: { domains: ['analysis', 'research', 'core'], mission_ids: [MISSION], unit_ids: [], team_ids: [] },
    ...overrides,
  } as never) as unknown as BrainContractV2;
}

export function teamBrainContract(id: string, domain: string, overrides: Partial<BrainContractV2> = {}): BrainContractV2 {
  return teamBrain({
    brain_id: id as never,
    name: `Team ${domain}`,
    domain,
    decision_rights: ['mission.plan', 'mission.assign'],
    governance: { parent_brain_id: 'brn_core' as never, child_brain_ids: [], arbitration: 'escalate', policy_inheritance: 'inherit_then_override' },
    scope: { domains: [domain], mission_ids: [MISSION], unit_ids: [], team_ids: [id] },
    ...overrides,
  } as never);
}

export function capability(domain: string, actions: string[], id = `cap_${domain}`): CapabilityDeclaration {
  return { capability_id: id, domain, actions, limitations: [], confidence: 0.9 };
}

export function centralNode(
  caps: CapabilityDeclaration[] = [
    capability('analysis', ['*'], 'cap_analysis'),
    capability('research', ['*'], 'cap_research'),
    capability('core', ['*'], 'cap_core'),
  ],
): OrganizationalNode {
  return {
    node_id: 'brn_core',
    node_kind: 'central_brain',
    contract_version: HIERARCHY_CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Core Brain',
    parent_node_id: null,
    charter: 'Owns global policy, decomposition, arbitration and final evaluation.',
    lifecycle: 'active',
    health: 'healthy',
    capabilities: caps,
    scope: { domains: ['analysis', 'research', 'core'], mission_ids: [MISSION], team_ids: [], unit_ids: [] },
    resource_limits: { max_tokens: 100000, max_cost_units: 100, max_wall_ms: 600000, max_tool_calls: 200, max_agents: 16, max_retries: 2 },
    communication: { accepts: ['result'], emits: ['task'], channels: ['mesh'], max_messages_per_minute: 120 },
    failure: { modes: ['timeout', 'crash'], recovery: ['escalate', 'retry'], max_retries: 2, escalate_after: 2, preserves_evidence: true },
    implementation: { type_id: 'core.central', version: '1.0.0' },
    delegation_depth_limit: 4,
    provenance: { origin: 'authored', sources: [] },
    registered_at: '2026-12-05T00:00:00.000Z',
  };
}

export function teamNode(id: string, domain: string, parent = 'brn_core'): OrganizationalNode {
  return {
    node_id: id,
    node_kind: 'team_brain',
    contract_version: HIERARCHY_CONTRACT_VERSION,
    version: '1.0.0',
    name: `Team ${id}`,
    parent_node_id: parent,
    charter: `Owns the ${domain} domain inside a delegated mission segment.`,
    lifecycle: 'active',
    health: 'healthy',
    capabilities: [capability(domain, ['analyze', 'collect'])],
    scope: { domains: [domain], mission_ids: [MISSION], team_ids: [id], unit_ids: [] },
    resource_limits: { max_tokens: 50000, max_cost_units: 50, max_wall_ms: 300000, max_tool_calls: 100, max_agents: 8, max_retries: 2 },
    communication: { accepts: ['task'], emits: ['result', 'evidence'], channels: ['mesh'], max_messages_per_minute: 60 },
    failure: { modes: ['timeout', 'communication_lost'], recovery: ['reassign', 'escalate'], max_retries: 2, escalate_after: 2, preserves_evidence: true },
    implementation: { type_id: 'team.domain', version: '1.0.0' },
    delegation_depth_limit: 3,
    provenance: { origin: 'authored', sources: [] },
    registered_at: '2026-12-05T00:00:00.000Z',
  };
}

export function agentNode(id: string, teamId: string, domain: string, actions = ['analyze']): OrganizationalNode {
  return {
    node_id: id,
    node_kind: 'specialist_agent',
    contract_version: HIERARCHY_CONTRACT_VERSION,
    version: '1.0.0',
    name: `Agent ${id}`,
    parent_node_id: teamId,
    charter: `Executes ${domain} tasks delegated by ${teamId}.`,
    lifecycle: 'active',
    health: 'healthy',
    capabilities: [capability(domain, actions)],
    scope: { domains: [domain], mission_ids: [MISSION], team_ids: [teamId], unit_ids: [] },
    resource_limits: { max_tokens: 20000, max_cost_units: 10, max_wall_ms: 120000, max_tool_calls: 40, max_agents: 1, max_retries: 1 },
    communication: { accepts: ['task'], emits: ['result'], channels: ['mesh'], max_messages_per_minute: 30 },
    failure: { modes: ['timeout', 'crash'], recovery: ['reassign'], max_retries: 1, escalate_after: 1, preserves_evidence: true },
    implementation: { type_id: 'agent.specialist', version: '1.0.0' },
    delegation_depth_limit: 1,
    provenance: { origin: 'authored', sources: [] },
    registered_at: '2026-12-05T00:00:00.000Z',
  };
}

export function unitNode(id: string, teamId: string, domain: string): OrganizationalNode {
  return {
    ...agentNode(id, teamId, domain, ['analyze']),
    node_kind: 'cognitive_unit',
    name: `Unit ${id}`,
    charter: `Groups agents and skills for the ${domain} domain.`,
    implementation: { type_id: 'unit.default', version: '1.0.0' },
  };
}

export function skillNode(id: string, teamId: string, domain: string): OrganizationalNode {
  return {
    ...agentNode(id, teamId, domain, ['analyze']),
    node_kind: 'skill',
    name: `Skill ${id}`,
    charter: `Reusable ${domain} skill exposed to its team.`,
    implementation: { type_id: 'skill.default', version: '1.0.0' },
    delegation_depth_limit: 0,
  };
}
