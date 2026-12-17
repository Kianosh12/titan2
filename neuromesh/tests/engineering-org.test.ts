import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBrainHierarchy, type BrainContract } from '../src/contracts/brain.js';
import { validateAgentDefinition } from '../src/contracts/agent.js';
import { validateSkillDefinition } from '../src/contracts/skill.js';
import { validateSubAgent } from '../src/contracts/subagent.js';
import { validateTool } from '../src/contracts/tool.js';
import { validateTeam } from '../src/contracts/team.js';
import { validateUnit } from '../src/contracts/unit.js';
import { buildOrganization, coreAgentId, CENTRAL_BRAIN_ID, UNIT_ID } from '../src/engineering-org/compose.js';
import { CAPACITY_TARGET, validateOrganization } from '../src/engineering-org/validate.js';
import { CORE_ROLES } from '../src/engineering-org/roles.js';
import { AUDIT_COUNTS, EXISTING_ASSETS } from '../src/engineering-org/audit.js';
import { EXPECTED_SPECIALTY_COUNT, EXPECTED_TEAM_COUNTS, SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';
import { promptText } from '../src/engineering-org/prompts.js';

const org = buildOrganization();
const validation = validateOrganization(org);

describe('engineering organization structure', () => {
  it('defines every canonical team and specialty with the reference per-team counts', () => {
    expect(org.teams).toHaveLength(TEAMS.length);
    expect(SPECIALTIES).toHaveLength(EXPECTED_SPECIALTY_COUNT);
    for (const [team, count] of Object.entries(EXPECTED_TEAM_COUNTS)) {
      expect(SPECIALTIES.filter((profile) => profile.team === team)).toHaveLength(count);
    }
  });

  it('defines three core agents and ten sub-agents for every specialty', () => {
    for (const profile of SPECIALTIES) {
      const agents = CORE_ROLES.map((role) => org.agents.find((agent) => agent.agent_id === coreAgentId(profile, role)));
      expect(agents.every((agent) => Boolean(agent)), profile.id).toBe(true);
      const subs = org.subagents.filter((subagent) => agents.some((agent) => agent?.agent_id === subagent.parent.id));
      expect(subs).toHaveLength(CAPACITY_TARGET.sub);
    }
    expect(org.agents).toHaveLength(EXPECTED_SPECIALTY_COUNT * CAPACITY_TARGET.core);
    expect(org.subagents).toHaveLength(EXPECTED_SPECIALTY_COUNT * CAPACITY_TARGET.sub);
  });

  it('keeps three materially different core roles per specialty', () => {
    for (const profile of SPECIALTIES) {
      const missions = new Set<string>();
      const outputs = new Set<string>();
      for (const role of CORE_ROLES) {
        const agent = org.agents.find((entry) => entry.agent_id === coreAgentId(profile, role));
        expect(agent).toBeDefined();
        missions.add(agent!.mission);
        outputs.add(agent!.outputs.map((output) => output.name).join('|'));
      }
      expect(missions.size, profile.id).toBe(3);
      expect(outputs.size, profile.id).toBe(3);
    }
  });

  it('never reuses a prompt body across the 345 agents', () => {
    expect(org.prompts.size).toBe(org.agents.length);
    const bodies = new Set<string>();
    for (const agent of org.agents) {
      const sections = org.prompts.get(agent.agent_id);
      expect(sections, agent.agent_id).toBeDefined();
      expect(sections!).toHaveLength(10);
      const body = promptText(sections!);
      expect(bodies.has(body), `duplicate prompt for ${agent.agent_id}`).toBe(false);
      bodies.add(body);
    }
  });

  it('keeps every specialty prompt grounded in its own profile', () => {
    for (const profile of SPECIALTIES) {
      const lead = org.prompts.get(coreAgentId(profile, CORE_ROLES[0]!)) ?? [];
      const text = promptText(lead);
      expect(text).toContain(profile.knowledge[0]!);
      expect(text).toContain(profile.standards[0]!);
      expect(text).toContain(profile.deliverables[0]!.name);
    }
  });
});

describe('contract conformance', () => {
  it('passes the repository validators for every asset', () => {
    expect(() => org.agents.forEach((agent) => validateAgentDefinition(agent))).not.toThrow();
    expect(() => org.subagents.forEach((subagent) => validateSubAgent(subagent))).not.toThrow();
    expect(() => org.skills.forEach((skill) => validateSkillDefinition(skill))).not.toThrow();
    expect(() => org.tools.forEach((tool) => validateTool(tool))).not.toThrow();
    expect(() => org.teams.forEach((team) => validateTeam(team))).not.toThrow();
    expect(() => validateUnit(org.unit)).not.toThrow();
    expect(() => org.brains.forEach((brain) => validateBrainHierarchy(org.brains as BrainContract[]))).not.toThrow();
  });

  it('reports no unresolved reference, duplicate id or structural failure', () => {
    expect(validation.issues).toEqual([]);
    expect(validation.checks.every((entry) => entry.passed), JSON.stringify(validation.checks.filter((entry) => !entry.passed))).toBe(true);
    expect(validation.passed).toBe(true);
  });

  it('binds every skill to at least two agents and resolves agent references', () => {
    const skillIds = new Set(org.skills.map((skill) => skill.skill_id as string));
    for (const skill of org.skills) expect(skill.compatible_agent_ids.length, skill.skill_id).toBeGreaterThanOrEqual(2);
    for (const agent of org.agents) for (const id of agent.skill_ids) expect(skillIds.has(id), `${agent.agent_id} -> ${id}`).toBe(true);
  });

  it('marks only the four real tools as available', () => {
    const available = org.tools.filter((tool) => tool.availability === 'available').map((tool) => tool.tool_id).sort();
    expect(available).toEqual(['tol_diff-reader', 'tol_file-reader', 'tol_repository-search', 'tol_test-runner']);
    for (const tool of org.tools) {
      if (!available.includes(tool.tool_id)) expect(tool.availability, tool.tool_id).toBe('unavailable');
    }
  });

  it('keeps every team brain under one central brain with disjoint agent ownership', () => {
    expect(org.brains).toHaveLength(TEAMS.length + 1);
    const central = org.brains.find((brain) => brain.brain_id === CENTRAL_BRAIN_ID);
    expect(central?.type).toBe('central');
    expect(central?.governance.child_brain_ids).toHaveLength(TEAMS.length);
    const owned = org.brains.flatMap((brain) => brain.owned_agent_ids.map(String));
    expect(new Set(owned).size).toBe(owned.length);
    expect(owned).toHaveLength(org.agents.length);
    expect(org.unit.unit_id).toBe(UNIT_ID);
  });
});

describe('coverage measurement', () => {
  it('measures all 115 specialties with core, sub-agent, skill and tool counts', () => {
    expect(validation.coverage).toHaveLength(EXPECTED_SPECIALTY_COUNT);
    for (const entry of validation.coverage) {
      expect(entry.core).toBe(CAPACITY_TARGET.core);
      expect(entry.sub).toBe(CAPACITY_TARGET.sub);
      expect(entry.skills).toBeGreaterThan(0);
      expect(entry.tools).toBeGreaterThan(0);
    }
    expect(validation.counts.specialties).toBe(EXPECTED_SPECIALTY_COUNT);
    expect(validation.counts.agents).toBe(EXPECTED_SPECIALTY_COUNT * CAPACITY_TARGET.core);
  });

  it('declares the capacity gap instead of hiding it', () => {
    const skillBound = validation.coverage.every((entry) => entry.skills < CAPACITY_TARGET.skills);
    const toolBound = validation.coverage.every((entry) => entry.tools < CAPACITY_TARGET.tools);
    expect(skillBound || toolBound).toBe(true);
    expect(org.skills.length).toBeLessThan(CAPACITY_TARGET.skills * EXPECTED_SPECIALTY_COUNT);
  });

  it('is deterministic across builds', () => {
    const again = buildOrganization();
    expect(again).toBe(org);
    const second = validateOrganization(again);
    expect(second.counts).toEqual(validation.counts);
    expect(second.meanScore).toBe(validation.meanScore);
  });

  it('covers every team with at least one specialty and a brain', () => {
    for (const team of TEAMS) {
      expect(SPECIALTIES.some((profile) => profile.team === team.key)).toBe(true);
      expect(org.brains.some((brain) => brain.brain_id === `brn_team-${team.key}`)).toBe(true);
    }
  });
});

describe('existing asset audit', () => {
  const moduleText = (path: string): string => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

  it('points every audited asset at a file that still exists', () => {
    for (const asset of EXISTING_ASSETS) expect(() => moduleText(asset.path), asset.id).not.toThrow();
  });

  it('keeps every declared agent, skill, tool and brain id in its module', () => {
    for (const asset of EXISTING_ASSETS) {
      if (asset.kind === 'organization') continue;
      expect(moduleText(asset.path), asset.id).toContain(`'${asset.id}'`);
    }
  });

  it('records a rationale for every asset and counts each disposition once', () => {
    expect(Object.values(AUDIT_COUNTS).reduce((sum, count) => sum + count, 0)).toBe(EXISTING_ASSETS.length);
    for (const asset of EXISTING_ASSETS) {
      expect(asset.action.length, asset.id).toBeGreaterThan(0);
      if (asset.disposition !== 'MISSING') expect(asset.strengths.length, asset.id).toBeGreaterThan(0);
    }
  });
});
