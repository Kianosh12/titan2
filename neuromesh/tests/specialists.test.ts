import { describe, expect, it } from 'vitest';
import { NeuroMeshCatalog } from '../src/specialists/catalog.js';
import { SPECIALISTS } from '../src/specialists/definitions.js';
import { validateAgentDefinition } from '../src/contracts/agent.js';
import { PromptBudgetError } from '../src/prompt/render.js';

const catalog = new NeuroMeshCatalog();

describe('specialist catalog', () => {
  it('catalog validates four specialists', () => {
    expect(() => catalog.validate()).not.toThrow();
    const agents = catalog.agents.list();
    expect(agents).toHaveLength(4);
    expect(agents.map((entry) => entry.agent_id).sort()).toEqual([
      'agt_backend-architect',
      'agt_code-reviewer',
      'agt_security-engineer',
      'agt_technical-writer',
    ]);
    for (const entry of agents) {
      expect(validateAgentDefinition(entry)).toBe(entry);
      expect(entry.boundaries.length).toBeGreaterThan(0);
      expect(entry.responsibilities.length).toBeGreaterThan(0);
      expect(entry.evaluation.length).toBeGreaterThan(0);
      for (const skillId of entry.skill_ids) {
        expect(catalog.skills.has(skillId)).toBe(true);
      }
      expect(catalog.centralBrain.owned_agent_ids).toContain(entry.agent_id);
    }
    expect(SPECIALISTS).toHaveLength(4);
  });

  it('specialists are adapted with licence provenance', () => {
    for (const entry of catalog.agents.list()) {
      expect(entry.provenance.origin).toBe('adapted');
      expect(entry.provenance.license?.id).toBe('MIT');
      expect(entry.provenance.sources[0]?.url).toContain('github.com/msitarzewski/agency-agents');
      expect(entry.provenance.sources[0]?.license).toBe('MIT');
    }
  });

  it('each specialist renders a prompt from its bindings', () => {
    for (const entry of catalog.agents.list()) {
      const rendered = catalog.renderAgentPrompt(
        entry.agent_id,
        { content: 'Inspect the module and report findings.', source_id: 'msn_render' },
        { max_chars: 40000 },
      );
      expect(rendered.text).toContain(entry.name);
      expect(rendered.text).toContain('## 1. global_constitution');
      expect(rendered.text).toContain('## 5. agent_identity');
      expect(rendered.text).toContain('## 9. output_contract');
      expect(rendered.text).toContain('<untrusted source="mission:msn_render">');
      expect(rendered.directives).toEqual({});
      const again = catalog.renderAgentPrompt(
        entry.agent_id,
        { content: 'Inspect the module and report findings.', source_id: 'msn_render' },
        { max_chars: 40000 },
      );
      expect(again.fingerprint).toBe(rendered.fingerprint);
    }
    expect(() =>
      catalog.renderAgentPrompt('agt_code-reviewer', { content: 'x', source_id: 'msn_tiny' }, { max_chars: 30 }),
    ).toThrow(PromptBudgetError);
  });

  it('agent skill dependencies resolve dependency-first', () => {
    const order = catalog.skills.resolveOrder(['skl_data-model-review']).map((entry) => entry.skill_id);
    expect(order).toEqual(['skl_api-contract-design', 'skl_data-model-review']);
  });
});
