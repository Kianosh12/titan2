/**
 * Projects the engineering organization onto the real NeuroMesh contracts.
 *
 * Composition order matters:
 *   1. skills and tools (reference-free),
 *   2. core agents and sub-agents (reference skills and tools),
 *   3. skill compatibility back-references (which agents bind each skill),
 *   4. teams, unit and brains (reference agents, skills and tools).
 *
 * Every asset is built as plain data and passed through the repository's own
 * contract validator, which both enforces the contract and returns the branded
 * value. A contract drift fails composition instead of shipping.
 */
import type { AgentDefinition, FailureBehavior, IOContract, ModelPolicy, ProcessStep } from '../contracts/agent.js';
import { validateAgentDefinition } from '../contracts/agent.js';
import type { BrainContract, DecisionRight } from '../contracts/brain.js';
import { validateBrainContract } from '../contracts/brain.js';
import type { EvaluationCriterion } from '../contracts/evaluation.js';
import type { SkillDefinition } from '../contracts/skill.js';
import { validateSkillDefinition } from '../contracts/skill.js';
import type { SubAgentContract } from '../contracts/subagent.js';
import { validateSubAgent } from '../contracts/subagent.js';
import type { Team } from '../contracts/team.js';
import { validateTeam } from '../contracts/team.js';
import type { ToolContract } from '../contracts/tool.js';
import { validateTool } from '../contracts/tool.js';
import type { OrganizationalUnit } from '../contracts/unit.js';
import { validateUnit } from '../contracts/unit.js';
import type { Provenance, SchemaRef, SourceKind } from '../contracts/common.js';
import { MANDATORY_AGENT_LAYERS } from '../prompt/layers.js';
import { CONTRACT_VERSION } from '../version.js';
import type { CoreRoleSpec, SkillFamily, SpecialtyProfile, TeamSpec } from './types.js';
import {
  CORE_ROLES,
  coreAgentId,
  coreBoundaries,
  coreInputs,
  coreMission,
  coreModelPolicy,
  coreOutputs,
  coreProcess,
  coreResponsibilities,
  specialtySlug,
  SUB_AGENT_SCOPES,
  subAgentPurpose,
  subAgentScopeItems,
} from './roles.js';
import { SKILLS, skillSpec } from './skills.js';
import { TOOLS, toolsForFamilies } from './tools.js';
import { SPECIALTIES } from './specialties/index.js';
import { TEAMS } from './teams.js';
import { SOURCES, STRUCTURE_SOURCES, sourceEntry } from './sources.js';
import { corePromptSections, type PromptSection } from './prompts.js';

export const ORG_VERSION = '1.0.0';
export const UNIT_ID = 'unt_engineering';
export const CENTRAL_BRAIN_ID = 'brn_engineering';
const SCHEMA_DIALECT = 'json-schema' as const;

export function teamBrainId(teamKey: string): string {
  return `brn_team-${teamKey}`;
}

export function teamId(teamKey: string): string {
  return `tm_${teamKey}`;
}

export function skillId(key: string): string {
  return `skl_${key.replace(/\./g, '-')}`;
}

export function subAgentId(profile: SpecialtyProfile, scopeKey: string): string {
  return `sub_${specialtySlug(profile.id)}.${scopeKey}`;
}

function schema(name: string): SchemaRef {
  return { schema_id: `sch_${name.replace(/[^a-zA-Z0-9_-]/g, '-')}`, version: ORG_VERSION, dialect: SCHEMA_DIALECT };
}

const INTERNAL_LICENSE = {
  id: 'internal-authored',
  notice:
    'Original text authored for NeuroMesh. External repositories listed under sources were studied for capability patterns; no third-party text is copied.',
} as const;

function provenance(notes: string, sourceIds: readonly string[]): Provenance {
  const internal = STRUCTURE_SOURCES.map((path) => ({
    id: path.split('/').pop() ?? path,
    kind: 'internal-note' as SourceKind,
    title: path,
    url: path,
  }));
  const external = sourceIds.map((id) => {
    const entry = sourceEntry(id);
    return { id: entry.id, kind: 'repository' as SourceKind, title: entry.title, url: entry.url, license: entry.license };
  });
  return { origin: 'authored', sources: [...internal, ...external], license: INTERNAL_LICENSE, notes };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function evaluation(
  prefix: string,
  criteria: readonly {
    criterion: string;
    description: string;
    measure: EvaluationCriterion['measure'];
    threshold: number;
    weight: number;
    evidence: EvaluationCriterion['required_evidence'];
  }[],
): EvaluationCriterion[] {
  return criteria.map((criterion, index) => ({
    criterion_id: `eva_${prefix}-${index + 1}`,
    description: criterion.description,
    measure: criterion.measure,
    threshold: criterion.threshold,
    weight: criterion.weight,
    required_evidence: criterion.evidence,
  }));
}

function io(name: string, description: string): IOContract {
  return { name, description, schema: schema(name) };
}

/** Skill keys for a specialty, including transitive skill dependencies. */
export function skillKeysFor(profile: SpecialtyProfile): string[] {
  const selected = new Set<string>();
  for (const family of profile.families) {
    for (const skill of SKILLS) if (skill.family === family) selected.add(skill.key);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...selected]) {
      for (const dependency of skillSpec(key).dependencies) {
        if (!selected.has(dependency)) {
          selected.add(dependency);
          changed = true;
        }
      }
    }
  }
  return [...selected].sort();
}

function buildSubAgents(profile: SpecialtyProfile, parentId: string, toolKeys: readonly string[], skillKeys: readonly string[]): SubAgentContract[] {
  return SUB_AGENT_SCOPES.map((scope) =>
    validateSubAgent({
      subagent_id: subAgentId(profile, scope.key),
      contract_version: CONTRACT_VERSION,
      version: ORG_VERSION,
      name: `${profile.name} — ${scope.key}`,
      parent: { kind: 'agent', id: parentId },
      purpose: subAgentPurpose(profile, scope),
      scope: subAgentScopeItems(profile, scope),
      input_schema: schema(`${specialtySlug(profile.id)}_${scope.key}_in`),
      output_schema: schema(`${specialtySlug(profile.id)}_${scope.key}_out`),
      allowed_capability_ids: unique([...profile.families.map((family) => `cap_${family}`), `cap_${specialtySlug(profile.id)}`]),
      allowed_tool_ids: [...toolKeys],
      allowed_skill_ids: [...skillKeys.map(skillId)],
      delegation: { max_depth: 0, max_children: 0, timeout_ms: 600_000 },
      result_handling: { on_success: 'return', on_failure: 'return_error', evidence_required: 'executed', report_to_parent: true },
      state: 'defined',
    }),
  );
}

function failureBehavior(role: CoreRoleSpec): FailureBehavior {
  switch (role.key) {
    case 'lead':
      return { on_tool_error: 'retry', on_validation_error: 'fail', on_budget_exhausted: 'escalate', max_retries: 2, report_evidence: true };
    case 'builder':
      return { on_tool_error: 'retry', on_validation_error: 'fail', on_budget_exhausted: 'stop', max_retries: 2, report_evidence: true };
    case 'verifier':
      return { on_tool_error: 'escalate', on_validation_error: 'fail', on_budget_exhausted: 'escalate', max_retries: 1, report_evidence: true };
  }
}

function roleCriteria(profile: SpecialtyProfile, role: CoreRoleSpec): EvaluationCriterion[] {
  const slug = specialtySlug(profile.id);
  switch (role.key) {
    case 'lead':
      return evaluation(`${slug}-lead`, [
        { criterion: 'options_compared', description: 'At least two designs were compared before deciding.', measure: 'ratio', threshold: 1, weight: 0.4, evidence: 'verified' },
        { criterion: 'acceptance_defined', description: `Acceptance criteria cite: ${profile.metrics.join('; ')}.`, measure: 'binary', threshold: 1, weight: 0.3, evidence: 'verified' },
        { criterion: 'scope_discipline', description: 'Work stayed inside the specialty boundary and handed off the rest.', measure: 'binary', threshold: 1, weight: 0.3, evidence: 'verified' },
      ]);
    case 'builder':
      return evaluation(`${slug}-builder`, [
        { criterion: 'deliverables_complete', description: `Produces: ${profile.deliverables.map((item) => item.name).join(', ')}.`, measure: 'ratio', threshold: 0.95, weight: 0.4, evidence: 'executed' },
        { criterion: 'executed_evidence', description: 'Every claim carries a command or measurement from this run.', measure: 'ratio', threshold: 1, weight: 0.4, evidence: 'executed' },
        { criterion: 'standards_conformance', description: `Conforms to: ${profile.standards[0] ?? 'the specialty standard'}.`, measure: 'binary', threshold: 1, weight: 0.2, evidence: 'verified' },
      ]);
    case 'verifier':
      return evaluation(`${slug}-verifier`, [
        { criterion: 'independent_reproduction', description: 'Result was re-derived from a clean state, not accepted.', measure: 'binary', threshold: 1, weight: 0.4, evidence: 'executed' },
        { criterion: 'failure_mode_probes', description: `Probes: ${profile.failure_modes.join('; ')}.`, measure: 'ratio', threshold: 1, weight: 0.4, evidence: 'executed' },
        { criterion: 'defect_reporting', description: 'Every refusal names a defect and the missing evidence.', measure: 'binary', threshold: 1, weight: 0.2, evidence: 'verified' },
      ]);
  }
}

export interface CoreAgentBuild {
  readonly agent: AgentDefinition;
  readonly subagents: readonly SubAgentContract[];
  readonly prompt: readonly PromptSection[];
  readonly specialtyId: string;
  readonly role: CoreRoleSpec['key'];
}

function buildCoreAgent(profile: SpecialtyProfile, team: TeamSpec, role: CoreRoleSpec, skillKeys: string[], toolKeys: string[]): CoreAgentBuild {
  const id = coreAgentId(profile, role);
  const subagents = role.key === 'lead' ? buildSubAgents(profile, id, toolKeys, skillKeys) : [];
  const slug = specialtySlug(profile.id);
  const model = coreModelPolicy(role);
  const modelPolicy: ModelPolicy = {
    required_capabilities: model.required_capabilities,
    preferred_model_ids: [],
    fallback: model.fallback,
    routing_constraints: model.routing_constraints,
  };
  const sections = corePromptSections(profile, team, role, skillKeys, toolKeys);
  const agent = validateAgentDefinition({
    agent_id: id,
    contract_version: CONTRACT_VERSION,
    version: ORG_VERSION,
    name: `${profile.name} — ${role.name}`,
    domain: team.domain,
    specialty: profile.name,
    mission: coreMission(profile, role),
    responsibilities: coreResponsibilities(profile, role),
    boundaries: coreBoundaries(profile, role),
    process: coreProcess(profile, role).map((step, index): ProcessStep => ({ step: index + 1, action: step.action, produces: step.produces })),
    inputs: coreInputs(profile, role).map((input) => io(input.name, input.description)),
    outputs: coreOutputs(profile, role).map((output) => io(output.name, output.description)),
    prompt_layer_bindings: sections.map((section) => ({
      layer: section.layer,
      fragment_id: `frag_${slug}.${role.key}.${section.layer}`,
      version: ORG_VERSION,
      required: MANDATORY_AGENT_LAYERS.includes(section.layer),
    })),
    model_policy: modelPolicy,
    skill_ids: skillKeys.map(skillId),
    tool_ids: [...toolKeys],
    subagent_ids: subagents.map((subagent) => subagent.subagent_id),
    capability_ids: unique([...profile.families.map((family) => `cap_${family}`), `cap_${slug}`]),
    resource_ids: [],
    evaluation: roleCriteria(profile, role),
    failure_behavior: failureBehavior(role),
    provenance: provenance(`${role.name} for ${profile.name}; three-role separation keeps design, build and verification independent.`, ['src-agency-agents', 'src-voltagent-subagents']),
    extensions: { team: profile.team, specialty_id: profile.id, role: role.key, families: profile.families, sub_agent_scopes: subagents.map((subagent) => subagent.subagent_id) },
  });
  return { agent, subagents, prompt: sections, specialtyId: profile.id, role: role.key };
}

export function buildSkillCatalog(): SkillDefinition[] {
  return SKILLS.map((spec) =>
    validateSkillDefinition({
      skill_id: skillId(spec.key),
      contract_version: CONTRACT_VERSION,
      version: ORG_VERSION,
      name: spec.name,
      domain: spec.domain,
      description: spec.description,
      instructions: spec.instructions,
      required_capability_ids: [`cap_${spec.family}`],
      dependency_ids: spec.dependencies.map((dependency) => ({ skill_id: skillId(dependency), range: '^1.0.0' })),
      compatible_agent_ids: [],
      tool_ids: [...spec.tool_keys],
      input_schema: schema(`${spec.key.replace(/\./g, '-')}_in`),
      output_schema: schema(`${spec.key.replace(/\./g, '-')}_out`),
      validation: { procedure: [...spec.procedure], checks: [...spec.checks] },
      provenance: provenance(`Reusable ${spec.family} capability, bound by every specialty whose work requires it.`, spec.sources),
    }),
  );
}

export function buildToolCatalog(): ToolContract[] {
  return TOOLS.map((spec) =>
    validateTool({
      tool_id: spec.key,
      contract_version: CONTRACT_VERSION,
      version: ORG_VERSION,
      name: spec.name,
      description: spec.description,
      domain: spec.domain,
      capability_ids: spec.families.map((family: SkillFamily) => `cap_${family}`),
      input_schema: schema(`${spec.key.replace(/\./g, '-')}_in`),
      output_schema: schema(`${spec.key.replace(/\./g, '-')}_out`),
      access: { scopes: [...spec.scopes], requires_approval: spec.requires_approval },
      availability: spec.availability,
      provenance: provenance(
        spec.status === 'available'
          ? 'Callable backend exists in this repository.'
          : 'PROPOSED: catalogued contract only; no execution backend exists in this repository.',
        spec.sources,
      ),
    }),
  );
}

function buildTeam(team: TeamSpec, members: readonly AgentDefinition[], skills: readonly SkillDefinition[], tools: readonly ToolContract[]): Team {
  const skillIds = new Set<string>();
  const toolIds = new Set<string>();
  for (const agent of members) {
    for (const id of agent.skill_ids) skillIds.add(id);
    for (const id of agent.tool_ids) toolIds.add(id);
  }
  const contract = validateTeam({
    team_id: teamId(team.key),
    contract_version: CONTRACT_VERSION,
    version: ORG_VERSION,
    name: team.name,
    purpose: team.mission,
    unit_id: UNIT_ID,
    brain_id: teamBrainId(team.key),
    member_agent_ids: members.map((agent) => agent.agent_id),
    roles: CORE_ROLES.map((role) => ({
      role: role.name,
      agent_ids: members.filter((agent) => agent.extensions?.['role'] === role.key).map((agent) => agent.agent_id),
    })),
    shared_skill_ids: [...skillIds],
    shared_tool_ids: [...toolIds],
    shared_context_refs: [`team-brain:${teamBrainId(team.key)}`, ...team.handoff],
    comms_channel: `channel:team-${team.key}`,
    output_schema: schema(`team_${team.key}_deliverable`),
    quality_criteria: evaluation(
      `tm-${team.key}`,
      team.evaluation.map((criterion) => ({
        criterion: criterion.criterion,
        description: criterion.description,
        measure: criterion.measure,
        threshold: criterion.threshold,
        weight: criterion.weight,
        evidence: criterion.evidence,
      })),
    ),
    escalation_path: [teamBrainId(team.key), CENTRAL_BRAIN_ID],
  });
  const knownSkills = new Set(skills.map((skill) => skill.skill_id as string));
  const knownTools = new Set(tools.map((tool) => tool.tool_id as string));
  for (const id of contract.shared_skill_ids) if (!knownSkills.has(id)) throw new Error(`team ${team.key} references unregistered skill ${id}`);
  for (const id of contract.shared_tool_ids) if (!knownTools.has(id)) throw new Error(`team ${team.key} references unregistered tool ${id}`);
  return contract;
}

function buildBrains(teams: readonly Team[], teamMembers: Map<string, readonly AgentDefinition[]>, allSkills: readonly SkillDefinition[], allTools: readonly ToolContract[]): BrainContract[] {
  const teamBrains: BrainContract[] = teams.map((team, index) => {
    const spec = TEAMS[index];
    if (!spec || teamId(spec.key) !== team.team_id) throw new Error('team and spec order diverged');
    const members = teamMembers.get(spec.key) ?? [];
    return validateBrainContract({
      brain_id: teamBrainId(spec.key),
      contract_version: CONTRACT_VERSION,
      version: ORG_VERSION,
      type: 'team',
      name: `${spec.name} brain`,
      domain: spec.domain,
      charter: spec.brain_charter,
      decision_rights: unique(spec.brain_decision_rights) as DecisionRight[],
      autonomy: { level: 'bounded', decisions_within_budget: true, escalation_rules: [...spec.brain_escalation] },
      governance: { parent_brain_id: CENTRAL_BRAIN_ID, child_brain_ids: [], arbitration: 'escalate', policy_inheritance: 'inherit_then_override' },
      scope: { domains: [spec.domain], mission_ids: [], unit_ids: [UNIT_ID], team_ids: [team.team_id] },
      delegation: { grants: [], max_depth: 0, revocable: true },
      owned_agent_ids: members.map((agent) => agent.agent_id),
      skill_ids: [...team.shared_skill_ids],
      tool_ids: [...team.shared_tool_ids],
      resource_ids: [],
      prompt_layer_refs: ['unit_policy', 'team_instructions'],
      provenance: provenance(`Team brain holding ${spec.name} decisions, evidence and escalation rules.`, ['src-agency-agents']),
    });
  });

  const central = validateBrainContract({
    brain_id: CENTRAL_BRAIN_ID,
    contract_version: CONTRACT_VERSION,
    version: ORG_VERSION,
    type: 'central',
    name: 'NeuroMesh Engineering Unit brain',
    domain: 'engineering',
    charter:
      'Hold unit-level policy, resolve cross-team conflict and keep the 11-team / 119-specialty structure coherent. The central brain never performs specialty work itself.',
    decision_rights: ['mission.plan', 'mission.assign', 'mission.approve', 'mission.cancel', 'resource.allocate', 'agent.define', 'skill.register', 'policy.set', 'conflict.resolve'],
    autonomy: { level: 'bounded', decisions_within_budget: true, escalation_rules: ['Irreversible or production-affecting decisions escalate for human approval.'] },
    governance: { parent_brain_id: null, child_brain_ids: teamBrains.map((brain) => brain.brain_id), arbitration: 'central_decides', policy_inheritance: 'inherit_then_override' },
    scope: { domains: ['engineering', ...TEAMS.map((team) => team.domain)], mission_ids: [], unit_ids: [UNIT_ID], team_ids: teams.map((team) => team.team_id) },
    delegation: {
      grants: teamBrains.map((brain) => ({ grantee_brain_id: brain.brain_id, scopes: [brain.domain], max_depth: 0, max_agents: 100, requires_approval: false })),
      max_depth: 1,
      revocable: true,
    },
    owned_agent_ids: [],
    skill_ids: allSkills.map((skill) => skill.skill_id),
    tool_ids: allTools.map((tool) => tool.tool_id),
    resource_ids: [],
    prompt_layer_refs: ['global_constitution', 'unit_policy'],
    provenance: provenance('Central brain of the engineering unit; created to arbitrate across the ten team brains.', ['src-agency-agents', 'src-wshobson-agents']),
  });

  return [central, ...teamBrains];
}

function buildUnit(teams: readonly Team[], agents: readonly AgentDefinition[], skills: readonly SkillDefinition[]): OrganizationalUnit {
  return validateUnit({
    unit_id: UNIT_ID,
    contract_version: CONTRACT_VERSION,
    version: ORG_VERSION,
    name: 'NeuroMesh Engineering Unit',
    domain: 'engineering',
    charter:
      'Deliver the 11-team, 119-specialty engineering organization as verifiable contracts: every specialty has three core roles, ten sub-agent scopes, bound reusable skills and honest tool availability.',
    brain_id: CENTRAL_BRAIN_ID,
    parent_unit_id: null,
    team_ids: teams.map((team) => team.team_id),
    agent_ids: agents.map((agent) => agent.agent_id),
    skill_ids: skills.map((skill) => skill.skill_id),
    resource_ids: [],
    delegation_boundaries: [
      'Specialty work stays inside its owning team; cross-team work moves by handoff packet.',
      'No agent claims a tool that is not available in this repository.',
      'Production-affecting and irreversible actions require human approval.',
    ],
    evaluation: evaluation('unt-engineering', [
      { criterion: 'specialty_coverage', description: 'All 115 specialties are defined and contract-valid.', measure: 'ratio', threshold: 1, weight: 0.4, evidence: 'verified' },
      { criterion: 'role_separation', description: 'Every specialty has three core roles with distinct missions and boundaries.', measure: 'ratio', threshold: 1, weight: 0.3, evidence: 'verified' },
      { criterion: 'honest_availability', description: 'Only tools with a real backend are marked available.', measure: 'binary', threshold: 1, weight: 0.3, evidence: 'verified' },
    ]),
  });
}

export interface EngineeringOrganization {
  readonly version: string;
  readonly unit: OrganizationalUnit;
  readonly brains: readonly BrainContract[];
  readonly teams: readonly Team[];
  readonly agents: readonly AgentDefinition[];
  readonly subagents: readonly SubAgentContract[];
  readonly skills: readonly SkillDefinition[];
  readonly tools: readonly ToolContract[];
  readonly capabilities: readonly string[];
  readonly prompts: ReadonlyMap<string, readonly PromptSection[]>;
  readonly specialties: readonly SpecialtyProfile[];
}

let cached: EngineeringOrganization | null = null;

export function buildOrganization(): EngineeringOrganization {
  if (cached) return cached;

  const skillCatalog = buildSkillCatalog();
  const toolCatalog = buildToolCatalog();
  const skillsById = new Map(skillCatalog.map((skill) => [skill.skill_id as string, skill]));
  const toolsById = new Map(toolCatalog.map((tool) => [tool.tool_id as string, tool]));

  const agents: AgentDefinition[] = [];
  const subagents: SubAgentContract[] = [];
  const prompts = new Map<string, readonly PromptSection[]>();
  const teamMembers = new Map<string, AgentDefinition[]>();

  for (const team of TEAMS) {
    const members: AgentDefinition[] = [];
    for (const profile of SPECIALTIES.filter((entry) => entry.team === team.key)) {
      const skillKeys = skillKeysFor(profile);
      for (const key of skillKeys) {
        if (!skillsById.has(skillId(key))) throw new Error(`${profile.id} references unknown skill ${key}`);
      }
      const toolKeys = toolsForFamilies(profile.families).map((tool) => tool.key);
      for (const key of toolKeys) {
        if (!toolsById.has(key)) throw new Error(`${profile.id} references unknown tool ${key}`);
      }
      for (const role of CORE_ROLES) {
        const built = buildCoreAgent(profile, team, role, skillKeys, toolKeys);
        members.push(built.agent);
        agents.push(built.agent);
        prompts.set(built.agent.agent_id, built.prompt);
        for (const subagent of built.subagents) subagents.push(subagent);
      }
    }
    teamMembers.set(team.key, members);
  }

  const bindings = new Map<string, string[]>();
  for (const agent of agents) {
    for (const id of agent.skill_ids) {
      const list = bindings.get(id) ?? [];
      list.push(agent.agent_id);
      bindings.set(id, list);
    }
  }
  const skills = skillCatalog.map((skill) =>
    validateSkillDefinition({
      ...skill,
      compatible_agent_ids: [...(bindings.get(skill.skill_id as string) ?? [])].sort(),
    }),
  );

  const teams = TEAMS.map((team) => buildTeam(team, teamMembers.get(team.key) ?? [], skills, toolCatalog));
  const brains = buildBrains(teams, teamMembers, skills, toolCatalog);
  const unit = buildUnit(teams, agents, skills);
  const capabilities = unique([
    ...TEAMS.flatMap((team) =>
      SPECIALTIES.filter((profile) => profile.team === team.key).flatMap((profile) => [`cap_${specialtySlug(profile.id)}`, ...profile.families.map((family) => `cap_${family}`)]),
    ),
  ]).sort();

  cached = {
    version: ORG_VERSION,
    unit,
    brains,
    teams,
    agents,
    subagents,
    skills,
    tools: toolCatalog,
    capabilities,
    prompts,
    specialties: SPECIALTIES,
  };
  return cached;
}

export const TEAM_SPECS = TEAMS;
export const SOURCE_ENTRIES = SOURCES;
export { coreAgentId };
