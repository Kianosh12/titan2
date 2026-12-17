/**
 * Runtime projection tests — the organization must be discoverable, selectable
 * and dispatchable without a second catalog.
 */
import { describe, expect, it } from 'vitest';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';
import {
  ACCESS_LEVELS,
  buildEngineeringRuntime,
  capabilityStems,
  engineeringCounts,
  selectSpecialist,
  selectSpecialists,
  specialistsForTeam,
  teamByKey,
  teamForDomain,
} from '../src/engineering-org/index.js';

const runtime = buildEngineeringRuntime();
const org = buildOrganization();
const specialists = runtime.teams.flatMap((team) => team.specialists);

describe('engineering runtime projection', () => {
  it('projects exactly the authoritative teams, each with its own team brain', () => {
    expect(runtime.teams.map((team) => team.team_key)).toEqual([
      'network',
      'os',
      'ai',
      'backend',
      'frontend',
      'security',
      'quality',
      'test',
      'architecture',
      'deployment',
      'connector',
    ]);
    expect(runtime.counts.teams).toBe(TEAMS.length);
    expect(runtime.counts.team_brains).toBe(TEAMS.length);
    for (const team of runtime.teams) {
      expect(team.brain.brain_id).toBe(`brn_team-${team.team_key}`);
      expect(team.brain.owned_agent_ids).toEqual(expect.arrayContaining(team.specialists.map((entry) => entry.agent_id)));
      expect(team.specialists.length).toBeGreaterThan(0);
    }
  });

  it('keeps QA and testing as separate teams and deployment as a real team', () => {
    const quality = teamByKey('quality');
    const testing = teamByKey('test');
    const deployment = teamByKey('deployment');
    expect(quality?.domain).not.toBe(testing?.domain);
    expect(quality?.specialists.map((entry) => entry.specialty_id)).not.toEqual(
      testing?.specialists.map((entry) => entry.specialty_id),
    );
    expect(deployment?.specialists.length).toBeGreaterThan(0);
    expect(deployment?.brain.team_id).toBe(deployment?.team_id);
  });

  it('reports definitions, discoverable, selectable and executable counts from the catalog', () => {
    const counts = engineeringCounts();
    expect(counts.definitions).toBe(org.agents.length + org.subagents.length);
    expect(counts.subagents).toBe(org.subagents.length);
    expect(counts.subagents).toBe(counts.specialties * 10);
    expect(counts.specialties).toBe(SPECIALTIES.length);
    expect(counts.discoverable).toBe(org.agents.filter((agent) => agent.extensions?.['role'] === 'lead').length);
    expect(counts.selectable).toBe(specialists.length);
    expect(counts.executable).toBe(counts.selectable);
    expect(counts.selectable + org.agents.filter((agent) => agent.extensions?.['role'] !== 'lead').length).toBe(
      org.agents.length,
    );
    for (const specialist of specialists) expect(ACCESS_LEVELS).toContain(specialist.access);
  });

  it('preserves parent-child integrity for every execution sub-agent', () => {
    const agentIds = new Set(org.agents.map((agent) => String(agent.agent_id)));
    const specialistsBySpecialty = new Map(specialists.map((entry) => [entry.specialty_id, entry]));
    for (const subagent of org.subagents) {
      expect(agentIds.has(String(subagent.parent.id))).toBe(true);
      const parent = specialistsBySpecialty.get(
        String(org.agents.find((agent) => agent.agent_id === String(subagent.parent.id))?.extensions?.['specialty_id']),
      );
      expect(parent?.subagent_ids).toContain(subagent.subagent_id);
    }
    expect(specialists.filter((entry) => entry.subagent_ids.length !== 10)).toEqual([]);
  });

  it('resolves every specialty to exactly one owning team and keeps cross-team links real', () => {
    const owners = new Map<string, string[]>();
    for (const specialist of specialists) {
      const list = owners.get(specialist.specialty_id) ?? [];
      list.push(specialist.team_key);
      owners.set(specialist.specialty_id, list);
    }
    expect([...owners.values()].filter((teams) => teams.length !== 1)).toEqual([]);
    const keys = new Set(runtime.teams.map((team) => team.team_key));
    for (const team of runtime.teams) {
      for (const key of team.cross_team) expect(keys.has(key as typeof team.team_key)).toBe(true);
    }
  });

  it('resolves every declared skill and tool and never marks a proposed tool available', () => {
    const skills = new Set(org.skills.map((skill) => skill.skill_id));
    const tools = new Map(org.tools.map((tool) => [tool.tool_id, tool.availability]));
    expect(tools.size).toBe(36);
    const available = [...tools.values()].filter((state) => state === 'available').length;
    expect(available).toBe(4);
    expect(runtime.counts.available_tools).toBe(4);
    expect(runtime.counts.proposed_tools).toBe(32);
    for (const specialist of specialists) {
      for (const skill of specialist.skill_ids) expect(skills.has(skill as never)).toBe(true);
      for (const tool of specialist.tool_ids) expect(tools.has(tool as never)).toBe(true);
      for (const tool of specialist.available_tools) expect(tools.get(tool as never)).toBe('available');
      for (const tool of specialist.proposed_tools) expect(tools.get(tool as never)).not.toBe('available');
    }
  });

  it('selects by capability, not by name or position', () => {
    expect(selectSpecialist({ text: 'postgres schema migration and query index tuning' })?.specialty).toBe(
      'Database Engineering',
    );
    expect(selectSpecialist({ text: 'react design system tokens component library' })?.team_key).toBe('frontend');
    expect(selectSpecialist({ text: 'kubernetes rollout and rollback deployment' })?.team_key).toBe('deployment');
    expect(selectSpecialist({ text: 'authentication authorization token session security' })?.team_key).toBe('security');
    expect(selectSpecialist({ text: 'playwright end-to-end suite quarantine flake' })?.team_key).toBe('test');
    expect(selectSpecialist({ text: 'distributed message broker streaming idempotency' })?.specialty).toBe(
      'Message Brokers & Streaming',
    );

    const ranked = selectSpecialists({ text: 'postgres index migration', team: 'backend', limit: 3 });
    expect(ranked.length).toBe(3);
    expect(new Set(ranked.map((entry) => entry.agent_id)).size).toBe(3);
    expect(ranked[0]!.team_key).toBe('backend');
    expect(selectSpecialists({ text: 'postgres index migration', team: 'backend', limit: 3 }).map((entry) => entry.agent_id)).toEqual(
      ranked.map((entry) => entry.agent_id),
    );
  });

  it('applies team and declared-tool filters as hard constraints', () => {
    const deployment = specialistsForTeam('deployment');
    const tool = deployment[0]!.tool_ids[0]!;
    const filtered = selectSpecialists({ team: 'deployment', required_tools: [tool] });
    expect(filtered.length).toBeGreaterThan(0);
    for (const entry of filtered) expect(entry.tool_ids).toContain(tool);
    expect(selectSpecialists({ team: 'deployment', required_tools: ['tol_not_a_real_tool'] })).toEqual([]);
    expect(selectSpecialists({ team: 'not_a_team' })).toEqual([]);
  });

  it('maps domains to the owning team and rejects unknown/empty domains', () => {
    expect(teamForDomain('backend')?.team_key).toBe('backend');
    expect(teamForDomain('Deployment')?.team_key).toBe('deployment');
    expect(teamForDomain('analysis')).toBeNull();
    expect(teamForDomain('')).toBeNull();
    expect(teamForDomain('tm_ai')?.team_key).toBe('ai');
  });

  it('normalises capability stems deterministically', () => {
    expect(capabilityStems('Postgres indexes and the migration')).toEqual(['postgre', 'indexe', 'migration']);
    expect(capabilityStems('')).toEqual([]);
    expect(capabilityStems('a b ab')).toEqual([]);
  });
});
