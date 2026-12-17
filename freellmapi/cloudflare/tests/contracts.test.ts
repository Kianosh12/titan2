import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/agent-core/events';
import { validatePlan, topoOrder, DEFAULT_BUDGET, type ExecutionPlan } from '../src/agent-core/contracts';

describe('event identity', () => {
  it('gives every event a unique event_id and a per-run monotonic seq', () => {
    const bus = new EventBus('run-1');
    const events = Array.from({ length: 50 }, (_, i) =>
      bus.next(i % 2 ? 'tool_call' : 'tool_result', { i }, { task_id: `t${i % 3}`, agent_id: 'qa_engineer' }),
    );
    const ids = new Set(events.map((e) => e.event_id));
    expect(ids.size).toBe(50);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    for (const e of events) {
      expect(e.run_id).toBe('run-1');
      expect(e.timestamp).toEqual(e.at);
      expect(typeof e.timestamp).toBe('string');
    }
  });

  it('two parallel runs never share event identity', () => {
    const a = new EventBus('run-a');
    const b = new EventBus('run-b');
    const ea = a.next('run_started', {});
    const eb = b.next('run_started', {});
    expect(ea.event_id).not.toBe(eb.event_id);
    expect(ea.run_id).toBe('run-a');
    expect(eb.run_id).toBe('run-b');
    expect(ea.seq).toBe(eb.seq); // same per-run position, different run scope
  });

  it('carries task_id and agent_id through the scope', () => {
    const bus = new EventBus('r');
    const ev = bus.next('agent_completed', { status: 'completed' }, { task_id: 't2', agent_id: 'qa_engineer', model_id: 'm', platform: 'p' });
    expect(ev.task_id).toBe('t2');
    expect(ev.agent_id).toBe('qa_engineer');
    expect(ev.model_id).toBe('m');
    expect(ev.platform).toBe('p');
  });
});

describe('plan validation', () => {
  const task = { task_id: 't1', agent_id: 'qa_engineer' as const, objective: 'x', expected_output: 'y', depends_on: [], acceptance_criteria: ['c'] };

  it('accepts a valid team plan', () => {
    const r = validatePlan({ objective: 'o', mode: 'team_workflow', direct_response: null, tasks: [task], synthesis_agent: 'project_manager' });
    expect(r.ok).toBe(true);
  });

  it('rejects unknown specialists and duplicate ids', () => {
    expect(validatePlan({ objective: 'o', mode: 'single_agent', direct_response: null, tasks: [{ ...task, agent_id: 'hacker' }], synthesis_agent: 'qa_engineer' }).ok).toBe(false);
    expect(validatePlan({ objective: 'o', mode: 'single_agent', direct_response: null, tasks: [task, task], synthesis_agent: 'qa_engineer' }).ok).toBe(false);
  });

  it('names the legal specialist ids when it rejects an invented one', () => {
    // Measured live: the planner copied a team/domain name into agent_id and the
    // repair round only heard "unknown specialist", so it repeated it. The error
    // must let the repair round fix the plan.
    const r = validatePlan({ objective: 'o', mode: 'single_agent', direct_response: null, tasks: [{ ...task, agent_id: 'operating-systems-engineering' }], synthesis_agent: 'qa_engineer' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("Unknown specialist 'operating-systems-engineering'");
    expect(r.error).toContain('agent_id must be one of:');
    expect(r.error).toContain('qa_engineer');
  });

  it('rejects dependencies on unknown tasks and direct_response without text', () => {
    expect(validatePlan({ objective: 'o', mode: 'single_agent', direct_response: null, tasks: [{ ...task, depends_on: ['ghost'] }], synthesis_agent: 'qa_engineer' }).ok).toBe(false);
    expect(validatePlan({ objective: 'o', mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'qa_engineer' }).ok).toBe(false);
  });

  it('detects circular dependencies in topoOrder', () => {
    const mk = (id: string, deps: string[]) => ({ ...task, task_id: id, depends_on: deps });
    expect(() => topoOrder([mk('a', ['b']), mk('b', ['a'])])).toThrow(/Circular/);
    const order = topoOrder([mk('a', ['b']), mk('b', [])]);
    expect(order.map((t) => t.task_id)).toEqual(['b', 'a']);
  });

  it('budget defaults are bounded', () => {
    expect(DEFAULT_BUDGET.max_concurrency).toBeLessThanOrEqual(5);
    expect(DEFAULT_BUDGET.max_retries_per_task).toBeLessThanOrEqual(2);
    expect(DEFAULT_BUDGET.max_correction_cycles).toBeLessThanOrEqual(2);
  });
});

describe('planner contract', () => {
  it('extractJson finds the object in prose', async () => {
    const { extractJson } = await import('../src/agent-core/planner');
    expect(extractJson('Here you go:\n{"a":1}\nthanks')).toEqual({ a: 1 });
    expect(() => extractJson('no json')).toThrow();
  });
});
