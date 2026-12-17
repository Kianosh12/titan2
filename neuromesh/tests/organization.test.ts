import { describe, expect, it } from 'vitest';
import { OrganizationGraph } from '../src/organization/graph.js';
import { ValidationError } from '../src/errors.js';
import { agent, brain, skill, team, teamBrain, unit, ref } from './fixtures.js';

function tool() {
  return {
    tool_id: 'tol_one' as never,
    contract_version: '1.0.0',
    version: '1.0.0',
    name: 'Tool one',
    description: 'fixture tool',
    domain: 'testing',
    capability_ids: [],
    input_schema: ref('tool.input'),
    output_schema: ref('tool.output'),
    access: { scopes: ['workspace'], requires_approval: false },
    availability: 'available' as const,
    provenance: { origin: 'authored' as const, sources: [] },
  };
}

function organization() {
  const core = brain({ owned_agent_ids: ['agt_one' as never] });
  const local = teamBrain({ scope: { domains: ['core'], mission_ids: [], unit_ids: ['unt_eng' as never], team_ids: ['tm_eng' as never] } });
  const parentUnit = unit({ unit_id: 'unt_eng' as never, brain_id: 'brn_core' as never, team_ids: ['tm_eng' as never] });
  const childUnit = unit({ unit_id: 'unt_sub' as never, parent_unit_id: 'unt_eng' as never, agent_ids: ['agt_solo' as never] });
  const s1 = skill({ skill_id: 'skl_agent' as never });
  const s2 = skill({ skill_id: 'skl_team' as never });
  const s3 = skill({ skill_id: 'skl_unit' as never });
  const a1 = agent({ agent_id: 'agt_one' as never, skill_ids: ['skl_agent' as never], tool_ids: ['tol_one' as never] });
  const a2 = agent({ agent_id: 'agt_two' as never });
  const solo = agent({ agent_id: 'agt_solo' as never });
  const t = team({
    team_id: 'tm_eng' as never,
    unit_id: 'unt_eng' as never,
    brain_id: 'brn_team' as never,
    member_agent_ids: ['agt_one' as never, 'agt_two' as never],
    roles: [{ role: 'doer', agent_ids: ['agt_one' as never, 'agt_two' as never] }],
    shared_skill_ids: ['skl_team' as never],
    shared_tool_ids: ['tol_one' as never],
  });
  const graph = new OrganizationGraph();
  graph.addBrain(core);
  graph.addBrain(local);
  graph.addUnit({ ...parentUnit, skill_ids: ['skl_unit' as never] });
  graph.addUnit(childUnit);
  graph.addTeam(t);
  graph.addAgent(a1);
  graph.addAgent(a2);
  graph.addAgent(solo);
  graph.addSkill(s1);
  graph.addSkill(s2);
  graph.addSkill(s3);
  graph.addTool(tool());
  return { graph, core, local };
}

describe('organization graph', () => {
  it('unit and team membership resolve to agents', () => {
    const { graph } = organization();
    const agents = graph.agentsOfUnit('unt_eng').map((entry) => entry.agent_id);
    expect(agents.sort()).toEqual(['agt_one', 'agt_two']);
    expect(graph.agentsOfTeam('tm_eng')).toHaveLength(2);
    expect(graph.agentsOfUnit('unt_sub').map((entry) => entry.agent_id)).toEqual(['agt_solo']);
    expect(graph.unitAncestors('unt_sub').map((entry) => entry.unit_id)).toEqual(['unt_eng']);
  });

  it('effective skills include team and unit inheritance', () => {
    const { graph } = organization();
    expect(graph.effectiveSkills('agt_two').map((entry) => entry.skill_id).sort()).toEqual(['skl_team', 'skl_unit']);
    expect(graph.effectiveSkills('agt_one').map((entry) => entry.skill_id).sort()).toEqual([
      'skl_agent',
      'skl_team',
      'skl_unit',
    ]);
    expect(graph.effectiveTools('agt_two').map((entry) => entry.tool_id)).toEqual(['tol_one']);
    expect(graph.owningBrain('agt_one')?.brain_id).toBe('brn_team');
  });

  it('ownership conflict and dangling references fail validation', () => {
    const { graph, core } = organization();
    expect(() => graph.validate()).not.toThrow();

    graph.addBrain(
      teamBrain({
        brain_id: 'brn_other' as never,
        owned_agent_ids: ['agt_one' as never],
      }),
    );
    expect(() => graph.validate()).toThrow(/owned by multiple brains/);
    graph.brains.delete('brn_other');

    graph.addAgent(agent({ agent_id: 'agt_broken' as never, skill_ids: ['skl_missing' as never] }));
    expect(() => graph.validate()).toThrow(/unknown skill/);
    graph.agents.delete('agt_broken');

    const cyclic = new OrganizationGraph();
    cyclic.addBrain(core);
    cyclic.addUnit(unit({ unit_id: 'unt_a' as never, parent_unit_id: 'unt_b' as never }));
    cyclic.addUnit(unit({ unit_id: 'unt_b' as never, parent_unit_id: 'unt_a' as never }));
    expect(() => cyclic.validate()).toThrow(/cycle/);
  });

  it('a graph missing its brain fails validation', () => {
    const graph = new OrganizationGraph();
    graph.addUnit(unit({ unit_id: 'unt_x' as never }));
    expect(() => graph.validate()).toThrow(ValidationError);
  });
});
