import { describe, expect, it } from 'vitest';
import { ResourceRegistry } from '../src/registries/resource-registry.js';
import { ModelRegistry } from '../src/registries/model-registry.js';
import { SkillRegistry } from '../src/registries/skill-registry.js';
import { SubAgentRegistry } from '../src/registries/subagent-registry.js';
import { AgentRegistry } from '../src/registries/agent-registry.js';
import { ToolRegistry } from '../src/registries/tool-registry.js';
import { DuplicateRegistrationError, IncompatibleContractError, CycleError } from '../src/errors.js';
import { agent, skill, subagent } from './fixtures.js';

function resource(version = '1.0.0') {
  return {
    resource_id: 'res_test' as never,
    contract_version: '1.0.0',
    version,
    kind: 'compute' as const,
    name: 'Test compute',
    capacity: { units: 100, unit: 'ms' as const },
    quota: { limit: 10, window_ms: 1000 },
    access: { scopes: ['workspace'], requires_approval: false },
    availability: 'available' as const,
  };
}

function model(id: string, availability: 'available' | 'unavailable') {
  return {
    model_id: id as never,
    contract_version: '1.0.0',
    version: '1.0.0',
    name: `Model ${id}`,
    capabilities: {
      context_window: 1000,
      analysis_levels: ['standard'],
      tool_calls: true,
      streaming: true,
      structured_output: true,
    },
    availability,
    routing: { preferred_model_ids: [], fallback: 'fail' as const, constraints: [] },
    configuration: {},
    provenance: { origin: 'authored' as const, sources: [] },
  };
}

describe('registries', () => {
  it('duplicate id and version is rejected', () => {
    const registry = new ResourceRegistry();
    registry.register(resource());
    expect(() => registry.register(resource())).toThrow(DuplicateRegistrationError);
  });

  it('incompatible contract major is rejected', () => {
    const registry = new ResourceRegistry();
    expect(() => registry.register(resource('2.0.0'))).toThrow(IncompatibleContractError);
    expect(registry.size()).toBe(0);
  });

  it('latest version wins and versions are ordered', () => {
    const registry = new ResourceRegistry();
    registry.register(resource('1.0.0'));
    registry.register(resource('1.1.0'));
    expect(registry.get('res_test').version).toBe('1.1.0');
    expect(registry.versions('res_test')).toEqual(['1.0.0', '1.1.0']);
    expect(registry.get('res_test', '1.0.0').version).toBe('1.0.0');
  });

  it('skill order is dependency-first', () => {
    const registry = new SkillRegistry();
    registry.register(skill({ skill_id: 'skl_a' as never, dependency_ids: [{ skill_id: 'skl_b' as never, range: '^1.0.0' }] }));
    registry.register(skill({ skill_id: 'skl_b' as never, dependency_ids: [{ skill_id: 'skl_c' as never, range: '~1.0.0' }] }));
    registry.register(skill({ skill_id: 'skl_c' as never, version: '1.0.4' }));
    expect(registry.resolveOrder(['skl_a']).map((entry) => entry.skill_id)).toEqual(['skl_c', 'skl_b', 'skl_a']);
    expect(() => registry.validateAll()).not.toThrow();
  });

  it('unsatisfied skill dependency range is rejected', () => {
    const registry = new SkillRegistry();
    registry.register(skill({ skill_id: 'skl_a' as never, dependency_ids: [{ skill_id: 'skl_b' as never, range: '^2.0.0' }] }));
    registry.register(skill({ skill_id: 'skl_b' as never }));
    expect(() => registry.resolveOrder(['skl_a'])).toThrow(/does not satisfy/);
    expect(() => registry.validateAll()).toThrow(/version mismatch/);
  });

  it('subagent tree enforces depth and child limits', () => {
    const registry = new SubAgentRegistry();
    registry.register(
      subagent({
        subagent_id: 'sub_parent' as never,
        parent: { kind: 'agent', id: 'agt_parent' as never },
        delegation: { max_depth: 1, max_children: 1, timeout_ms: 1000 },
      }),
    );
    registry.register(
      subagent({ subagent_id: 'sub_one' as never, parent: { kind: 'subagent', id: 'sub_parent' as never } }),
    );
    registry.register(
      subagent({ subagent_id: 'sub_two' as never, parent: { kind: 'subagent', id: 'sub_parent' as never } }),
    );
    expect(() => registry.validateTree()).toThrow(/exceed max_children/);

    const cyclic = new SubAgentRegistry();
    cyclic.register(
      subagent({ subagent_id: 'sub_self' as never, parent: { kind: 'subagent', id: 'sub_self' as never } }),
    );
    expect(() => cyclic.validateTree()).toThrow(CycleError);
  });

  it('agent references are linked against the other registries', () => {
    const agents = new AgentRegistry();
    const skills = new SkillRegistry();
    const tools = new ToolRegistry();
    const definition = agents.register(agent({ skill_ids: ['skl_missing' as never] }));
    expect(() => agents.linkReferences(definition, { skills })).toThrow(/unknown skill/);
    expect(() => agents.linkReferences(agents.register(agent()), { skills, tools })).not.toThrow();
  });

  it('model registry filters by availability', () => {
    const registry = new ModelRegistry();
    registry.register(model('mdl_a', 'available'));
    registry.register(model('mdl_b', 'unavailable'));
    expect(registry.selectable().map((entry) => entry.model_id)).toEqual(['mdl_a']);
  });
});
