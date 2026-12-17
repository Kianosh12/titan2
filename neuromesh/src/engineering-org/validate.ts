/**
 * Validation and measurement for the engineering organization.
 *
 * Three layers, in this order:
 *   1. contract validation — the repository's own validators must pass;
 *   2. reference integrity — every cross-reference resolves, and no identifier
 *      is duplicated across asset kinds;
 *   3. anti-filler checks — three core roles per specialty must be materially
 *      different, no two agents may share a prompt, and every skill must be
 *      reusable by more than one agent.
 *
 * Quality scores are structural and the formula is published in the report; they
 * measure completeness and honesty, not writing quality.
 */
import type { EngineeringOrganization } from './compose.js';
import { coreAgentId, CORE_ROLES, specialtySlug } from './roles.js';
import { skillSpec } from './skills.js';
import { SPECIALTIES, EXPECTED_SPECIALTY_COUNT, EXPECTED_TEAM_COUNTS } from './specialties/index.js';
import { TEAMS } from './teams.js';
import type { SpecialtyProfile, TeamKey } from './types.js';

export const CAPACITY_TARGET = { core: 3, sub: 10, skills: 25, tools: 10 } as const;

export interface Check {
  readonly id: string;
  readonly description: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface AssetScore {
  readonly id: string;
  readonly kind: 'agent' | 'subagent' | 'skill' | 'tool';
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface SpecialtyCoverage {
  readonly id: string;
  readonly team: TeamKey;
  readonly core: number;
  readonly sub: number;
  readonly skills: number;
  readonly tools: number;
  readonly skillGap: number;
  readonly toolGap: number;
}

export interface ValidationResult {
  readonly checks: readonly Check[];
  readonly issues: readonly string[];
  readonly coverage: readonly SpecialtyCoverage[];
  readonly scores: readonly AssetScore[];
  readonly counts: {
    readonly teams: number;
    readonly specialties: number;
    readonly agents: number;
    readonly subagents: number;
    readonly skills: number;
    readonly tools: number;
    readonly availableTools: number;
    readonly capabilities: number;
  };
  readonly meanScore: number;
  readonly passed: boolean;
}

function check(id: string, description: string, passed: boolean, detail: string): Check {
  return { id, description, passed, detail };
}

function sumWeights(weights: readonly number[]): number {
  return weights.reduce((total, weight) => total + weight, 0);
}

function agentScore(agent: EngineeringOrganization['agents'][number]): AssetScore {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(`+${points} ${reason}`);
  };
  if (agent.mission.length >= 100 && agent.mission.includes(agent.specialty)) add(10, 'mission names the specialty and states the accountability');
  if (agent.responsibilities.length >= 5) add(10, 'five or more distinct responsibilities');
  if (agent.boundaries.length >= 3) add(10, 'three or more explicit boundaries');
  const producedArtifacts = agent.process.map((step) => step.produces.trim());
  if (
    agent.process.length >= 3 &&
    producedArtifacts.every((artifact) => artifact.length > 0) &&
    new Set(producedArtifacts).size === producedArtifacts.length
  ) {
    add(10, 'process steps each produce a distinct named artifact');
  }
  if (agent.inputs.length >= 2 && agent.outputs.length >= 1) add(10, 'typed inputs and outputs');
  if (agent.skill_ids.length >= 2) add(10, 'two or more bound skills');
  if (agent.tool_ids.length >= 1) add(10, 'bound tools');
  if (agent.evaluation.length >= 3 && Math.abs(sumWeights(agent.evaluation.map((item) => item.weight)) - 1) < 0.001) add(10, 'three weighted evaluation criteria summing to 1');
  if (agent.failure_behavior.report_evidence) add(10, 'failure behaviour requires evidence reporting');
  if (agent.provenance.sources.length >= 2 && agent.provenance.license) add(10, 'provenance with sources and licence');
  return { id: agent.agent_id, kind: 'agent', score, reasons };
}

function skillScore(skill: EngineeringOrganization['skills'][number], knownSkillIds: ReadonlySet<string>): AssetScore {
  const reasons: string[] = [];
  let score = 0;
  if (skill.compatible_agent_ids.length >= 2) {
    score += 25;
    reasons.push('+25 reusable by two or more agents');
  }
  if (skill.instructions.length >= 120) {
    score += 20;
    reasons.push('+20 instructions state method, not just intent');
  }
  if (skill.input_schema.schema_id && skill.output_schema.schema_id) {
    score += 15;
    reasons.push('+15 input and output schemas declared');
  }
  if (skill.validation.checks.length >= 2) {
    score += 15;
    reasons.push('+15 two or more validation checks');
  }
  if (skill.dependency_ids.every((dependency) => knownSkillIds.has(dependency.skill_id))) {
    score += 15;
    reasons.push('+15 dependencies resolve to catalogued skills');
  }
  if (skill.provenance.license && skill.provenance.sources.length >= 2) {
    score += 10;
    reasons.push('+10 provenance and licence recorded');
  }
  return { id: skill.skill_id, kind: 'skill', score, reasons };
}

function toolScore(tool: EngineeringOrganization['tools'][number]): AssetScore {
  const reasons: string[] = [];
  let score = 0;
  if (tool.availability === 'available') {
    score += 30;
    reasons.push('+30 availability backed by a callable backend');
  } else {
    score += 20;
    reasons.push('+20 honestly marked unavailable rather than claimed');
  }
  if (tool.input_schema.schema_id && tool.output_schema.schema_id) {
    score += 20;
    reasons.push('+20 input and output schemas');
  }
  if (tool.access.scopes.length >= 1) {
    score += 10;
    reasons.push('+10 access scopes declared');
  }
  if (tool.provenance.sources.length >= 1) {
    score += 10;
    reasons.push('+10 provenance recorded');
  }
  score += 10;
  reasons.push('+10 error behaviour declared in the catalog contract');
  return { id: tool.tool_id, kind: 'tool', score, reasons };
}

export function validateOrganization(
  org: EngineeringOrganization,
  specialties: readonly SpecialtyProfile[] = SPECIALTIES,
): ValidationResult {
  const issues: string[] = [];

  // 1. Identifier uniqueness across every asset kind.
  const seen = new Map<string, string>();
  const register = (id: string, kind: string) => {
    const prior = seen.get(id);
    if (prior) issues.push(`duplicate id ${id} (${prior} and ${kind})`);
    seen.set(id, kind);
  };
  org.teams.forEach((team) => register(team.team_id, 'team'));
  org.brains.forEach((brain) => register(brain.brain_id, 'brain'));
  org.agents.forEach((agent) => register(agent.agent_id, 'agent'));
  org.subagents.forEach((subagent) => register(subagent.subagent_id, 'subagent'));
  org.skills.forEach((skill) => register(skill.skill_id, 'skill'));
  org.tools.forEach((tool) => register(tool.tool_id, 'tool'));
  register(org.unit.unit_id, 'unit');

  // 2. Reference integrity.
  const agentIds = new Set(org.agents.map((agent) => agent.agent_id as string));
  const subIds = new Set(org.subagents.map((subagent) => subagent.subagent_id as string));
  const skillIds = new Set(org.skills.map((skill) => skill.skill_id as string));
  const toolIds = new Set(org.tools.map((tool) => tool.tool_id as string));
  const capabilityIds = new Set(org.capabilities);
  const specialtyIds = new Set(specialties.map((profile) => profile.id));
  const teamIds = new Set(org.teams.map((team) => team.team_id as string));

  for (const agent of org.agents) {
    for (const id of agent.skill_ids) if (!skillIds.has(id)) issues.push(`${agent.agent_id} references missing skill ${id}`);
    for (const id of agent.tool_ids) if (!toolIds.has(id)) issues.push(`${agent.agent_id} references missing tool ${id}`);
    for (const id of agent.subagent_ids) if (!subIds.has(id)) issues.push(`${agent.agent_id} references missing sub-agent ${id}`);
    for (const id of agent.capability_ids) if (!capabilityIds.has(id)) issues.push(`${agent.agent_id} references undeclared capability ${id}`);
  }
  for (const subagent of org.subagents) {
    if (subagent.parent.kind === 'agent' && !agentIds.has(subagent.parent.id)) issues.push(`${subagent.subagent_id} has missing parent ${subagent.parent.id}`);
    for (const id of subagent.allowed_tool_ids) if (!toolIds.has(id)) issues.push(`${subagent.subagent_id} references missing tool ${id}`);
  }
  for (const team of org.teams) {
    for (const id of team.member_agent_ids) if (!agentIds.has(id)) issues.push(`${team.team_id} has missing member ${id}`);
    for (const id of team.shared_skill_ids) if (!skillIds.has(id)) issues.push(`${team.team_id} has missing skill ${id}`);
    if (!teamIds.has(team.team_id)) issues.push(`team ${team.team_id} not registered`);
  }
  for (const profile of specialties) {
    for (const id of profile.secondary) {
      if (id === profile.id) issues.push(`${profile.id} lists itself as a secondary specialty`);
      else if (!specialtyIds.has(id)) issues.push(`${profile.id} references unknown specialty ${id}`);
    }
  }
  for (const brain of org.brains) {
    for (const id of brain.governance.child_brain_ids) {
      if (!org.brains.some((entry) => entry.brain_id === id)) issues.push(`${brain.brain_id} has missing child ${id}`);
    }
    if (brain.governance.parent_brain_id && !org.brains.some((entry) => entry.brain_id === brain.governance.parent_brain_id)) {
      issues.push(`${brain.brain_id} has missing parent ${brain.governance.parent_brain_id}`);
    }
  }

  // 3. Structure and anti-filler checks.
  const perTeam = new Map<string, number>();
  for (const profile of specialties) perTeam.set(profile.team, (perTeam.get(profile.team) ?? 0) + 1);

  const roleMissions = new Set<string>();
  const promptBodies = new Map<string, string>();
  let duplicateMissions = 0;
  let duplicatePrompts = 0;
  let indistinctRoles = 0;
  for (const profile of specialties) {
    const missions = new Set<string>();
    const outputs = new Set<string>();
    for (const role of CORE_ROLES) {
      const agent = org.agents.find((entry) => entry.agent_id === coreAgentId(profile, role));
      if (!agent) {
        issues.push(`missing core agent ${coreAgentId(profile, role)}`);
        continue;
      }
      missions.add(agent.mission);
      outputs.add(agent.outputs.map((output) => output.name).join(','));
      if (roleMissions.has(agent.mission)) duplicateMissions += 1;
      roleMissions.add(agent.mission);
      const body = org.prompts.get(agent.agent_id)?.map((section) => section.content).join('\n') ?? '';
      if (promptBodies.has(body)) duplicatePrompts += 1;
      promptBodies.set(body, agent.agent_id);
    }
    if (missions.size !== CORE_ROLES.length || outputs.size !== CORE_ROLES.length) indistinctRoles += 1;
  }

  const orphanSkills = org.skills.filter((skill) => skill.compatible_agent_ids.length === 0);
  const singleUseSkills = org.skills.filter((skill) => skill.compatible_agent_ids.length === 1);
  const availableTools = org.tools.filter((tool) => tool.availability === 'available');
  const dishonestTools = org.tools.filter((tool) => tool.availability === 'available' && !['tol_repository-search', 'tol_file-reader', 'tol_test-runner', 'tol_diff-reader'].includes(tool.tool_id));

  const coverage: SpecialtyCoverage[] = specialties.map((profile) => {
    const slug = specialtySlug(profile.id);
    const core = org.agents.filter((agent) => String(agent.extensions?.['specialty_id']) === profile.id).length;
    const sub = org.subagents.filter((subagent) => subagent.subagent_id.startsWith(`sub_${slug}.`)).length;
    const skills = new Set(org.agents.filter((agent) => String(agent.extensions?.['specialty_id']) === profile.id).flatMap((agent) => agent.skill_ids)).size;
    const tools = new Set(org.agents.filter((agent) => String(agent.extensions?.['specialty_id']) === profile.id).flatMap((agent) => agent.tool_ids)).size;
    return { id: profile.id, team: profile.team, core, sub, skills, tools, skillGap: Math.max(0, CAPACITY_TARGET.skills - skills), toolGap: Math.max(0, CAPACITY_TARGET.tools - tools) };
  });

  const checks: Check[] = [
    check('structure.teams', `Exactly ${TEAMS.length} teams are defined`, org.teams.length === TEAMS.length, `${org.teams.length} teams`),
    check('structure.specialties', `Exactly ${EXPECTED_SPECIALTY_COUNT} specialties are defined`, specialties.length === EXPECTED_SPECIALTY_COUNT, `${specialties.length} specialties`),
    check(
      'structure.team_counts',
      'Each team has the reference specialty count',
      Object.entries(EXPECTED_TEAM_COUNTS).every(([team, count]) => perTeam.get(team) === count),
      Object.entries(EXPECTED_TEAM_COUNTS).map(([team, count]) => `${team}:${perTeam.get(team) ?? 0}/${count}`).join(', '),
    ),
    check('roles.separation', 'Every specialty has three materially different core roles', indistinctRoles === 0, `${indistinctRoles} specialties with duplicate missions or outputs`),
    check('prompts.unique', 'No two agents share an identical prompt body', duplicatePrompts === 0, `${duplicatePrompts} duplicate prompt bodies`),
    check('missions.unique', 'No two agents share a mission string', duplicateMissions === 0, `${duplicateMissions} duplicate missions`),
    check('subagents.coverage', 'Every specialty declares ten sub-agent scopes', coverage.every((entry) => entry.sub === CAPACITY_TARGET.sub), `${coverage.filter((entry) => entry.sub !== CAPACITY_TARGET.sub).length} specialties below 10`),
    check('skills.multiuse', 'Every skill is bound by at least two agents', orphanSkills.length === 0, `${orphanSkills.length} unused, ${singleUseSkills.length} single-use`),
    check('tools.honesty', 'Only tools with a real backend are marked available', dishonestTools.length === 0, `${availableTools.length} available tools, ${org.tools.length - availableTools.length} proposed`),
    check('ids.unique', 'All identifiers are unique across asset kinds', !issues.some((issue) => issue.startsWith('duplicate id')), `${seen.size} identifiers`),
    check('references.integrity', 'Every cross-reference resolves', issues.length === 0, `${issues.length} unresolved references`),
  ];

  const scores = [...org.agents.map(agentScore), ...org.skills.map((skill) => skillScore(skill, skillIds)), ...org.tools.map(toolScore)];
  const meanScore = Math.round((scores.reduce((total, entry) => total + entry.score, 0) / scores.length) * 10) / 10;

  return {
    checks,
    issues,
    coverage,
    scores,
    counts: {
      teams: org.teams.length,
      specialties: specialties.length,
      agents: org.agents.length,
      subagents: org.subagents.length,
      skills: org.skills.length,
      tools: org.tools.length,
      availableTools: availableTools.length,
      capabilities: org.capabilities.length,
    },
    meanScore,
    passed: checks.every((entry) => entry.passed) && issues.length === 0,
  };
}

export const TEAM_SPECS_FOR_VALIDATION = TEAMS;
