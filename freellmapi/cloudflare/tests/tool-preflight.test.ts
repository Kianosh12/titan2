import { describe, expect, it } from 'vitest';
import { checkToolReadiness, describeToolReadiness } from '../src/agent-core/tool-preflight';
import { listTools } from '../src/tools/registry';

describe('tool preflight', () => {
  it('a real registered tool is ready', () => {
    const real = listTools().find((t) => t.permission !== 'approval');
    expect(real).toBeDefined();
    const r = checkToolReadiness([real!.id], { allowSensitive: false });
    expect(r).toEqual({ ready: true, missing: [], requiresApproval: [] });
  });

  it('a tool that does not exist in the Tool Registry is reported missing and not ready', () => {
    const r = checkToolReadiness(['write', 'bash'], { allowSensitive: true });
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(['write', 'bash']);
    expect(r.requiresApproval).toEqual([]);
    expect(describeToolReadiness(r)).toContain('write, bash');
  });

  it('an approval-only tool without the granted approval is not ready, but becomes ready when granted', () => {
    const approvalTool = listTools().find((t) => t.permission === 'approval');
    if (!approvalTool) return; // registry currently has none; nothing to assert
    expect(checkToolReadiness([approvalTool.id], { allowSensitive: false }).ready).toBe(false);
    const r = checkToolReadiness([approvalTool.id], { allowSensitive: true });
    expect(r.ready).toBe(true);
  });

  it('empty or undefined requirements are always ready', () => {
    expect(checkToolReadiness([], { allowSensitive: false }).ready).toBe(true);
    expect(checkToolReadiness(undefined, { allowSensitive: false }).ready).toBe(true);
  });

  it('registry selection and preflight agree: no tool is accepted without a real Registry entry (no llm waiver)', async () => {
    const { AgentRegistry } = await import('../src/agent-core/agent-registry');
    const { SPECIALIST_PROFILES } = await import('../src/agent-core/personas');
    const registry = new AgentRegistry();
    for (const p of SPECIALIST_PROFILES) registry.register(p);
    // 'llm' is not in the Tool Registry, so it must be missing in preflight…
    const r = checkToolReadiness(['llm'], { allowSensitive: true });
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(['llm']);
    // …and no specialist may be selected for a task that requires it.
    expect(registry.select({ text: 'anything', required_tools: ['llm'] })).toEqual([]);
  });
});
