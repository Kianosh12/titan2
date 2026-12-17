/**
 * Phase 8 — parallel specialist execution and mission continuity.
 *
 * These tests prove concurrency from measured wall-clock windows, not from the
 * shape of the plan: three independent specialists must have overlapping
 * [started_at, completed_at] intervals, the synthesis task must start after all
 * three finished and must carry all three outputs, and a freed concurrency slot
 * must be reused while slower siblings are still running.
 */
import { describe, expect, it } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function planOf(tasks: ExecutionPlan['tasks']): ExecutionPlan {
  return { objective: 'objective', mode: 'team_workflow', direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

function fakePlanner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  };
}

interface Recorded { profile: string; user: string; at: number; done: number }

function timedCaller(delays: Record<string, number>): SpecialistCaller & { calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    call: async (opts) => {
      const at = Date.now();
      const delay = delays[opts.profile.id] ?? 5;
      await new Promise((r) => setTimeout(r, delay));
      const done = Date.now();
      calls.push({ profile: opts.profile.id, user: opts.user, at, done });
      const content = opts.profile.id === 'qa_engineer'
        ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
        : opts.profile.id === 'project_manager' ? 'synthesis' : `${opts.profile.id} output`;
      return {
        content,
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        model_id: 'm',
        platform: 'p',
        tool_events: [],
      };
    },
  };
}

function make(opts: {
  registry: AgentRegistry;
  prompts: PromptRegistry;
  caller: SpecialistCaller;
  plan: ExecutionPlan;
  maxConcurrency?: number;
  retryBackoffMs?: readonly number[];
  resumeResults?: { task_id: string; agent_id: string; content: string; status: string; attempts: number; duration_ms: number }[];
  resumeRunId?: string;
  resumedConnections?: { request_id: string; connector_id: string; capability: string | null }[];
}): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: {} as never,
    env: {} as never,
    request: 'phase 8 parallel mission',
    requestedModel: null,
    specialistCaller: opts.caller,
    plannerModel: fakePlanner(opts.plan) as never,
    budget: opts.maxConcurrency ? { max_concurrency: opts.maxConcurrency } as never : undefined,
    retryBackoffMs: opts.retryBackoffMs,
    resumeRunId: opts.resumeRunId,
    resumedConnections: opts.resumedConnections,
    resumeResults: opts.resumeResults as never,
  });
}

/** Overlap in ms between two closed intervals built from real timestamps. */
function overlapMs(a: TaskResult, b: TaskResult): number {
  const aStart = Date.parse(a.started_at!);
  const aEnd = Date.parse(a.completed_at!);
  const bStart = Date.parse(b.started_at!);
  const bEnd = Date.parse(b.completed_at!);
  return Math.min(aEnd, bEnd) - Math.max(aStart, bStart);
}

const threeTasks: ExecutionPlan['tasks'] = [
  { task_id: 'r1', agent_id: 'research_engineer', objective: 'research sources', expected_output: 'findings', depends_on: [], acceptance_criteria: ['cited'] },
  { task_id: 'a1', agent_id: 'data_analyst', objective: 'analyse metrics', expected_output: 'numbers', depends_on: [], acceptance_criteria: ['computed'] },
  { task_id: 'd1', agent_id: 'documentation_engineer', objective: 'draft the infra note', expected_output: 'note', depends_on: [], acceptance_criteria: ['written'] },
  { task_id: 's1', agent_id: 'project_manager', objective: 'synthesize', expected_output: 'summary', depends_on: ['r1', 'a1', 'd1'], acceptance_criteria: ['covers all'] },
];

describe('Phase 8 — three specialists really run at the same time', () => {
  it('records overlapping wall-clock windows and lets synthesis see all three outputs', async () => {
    const { registry, prompts } = setup();
    // Each specialist is slow enough that a sequential scheduler cannot overlap.
    const c = timedCaller({ research_engineer: 90, data_analyst: 90, documentation_engineer: 90, qa_engineer: 5, project_manager: 5 });
    const run = await make({ registry, prompts, caller: c, plan: planOf(threeTasks) }).run();

    expect(run.status).toBe('completed');
    const byId = new Map(run.task_results.map((r) => [r.task_id, r]));
    const [r1, a1, d1] = ['r1', 'a1', 'd1'].map((id) => byId.get(id)!);

    // Every agent carries its own mission/run/task identity and real timestamps.
    for (const r of [r1!, a1!, d1!]) {
      expect(r.agent_id).toBeTruthy();
      expect(r.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(r.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(Date.parse(r.completed_at!)).toBeGreaterThanOrEqual(Date.parse(r.started_at!));
    }

    // The three intervals overlap pairwise — measured, not assumed.
    expect(overlapMs(r1!, a1!)).toBeGreaterThan(0);
    expect(overlapMs(r1!, d1!)).toBeGreaterThan(0);
    expect(overlapMs(a1!, d1!)).toBeGreaterThan(0);
    // A sequential run would take >= 270ms; true parallel execution finishes the
    // three independent turns in roughly one turn's time.
    const parallelSpan = Math.max(Date.parse(r1!.completed_at!), Date.parse(a1!.completed_at!), Date.parse(d1!.completed_at!))
      - Math.min(Date.parse(r1!.started_at!), Date.parse(a1!.started_at!), Date.parse(d1!.started_at!));
    expect(parallelSpan).toBeLessThan(250);

    // The synthesis turn started only after all three completed and carried
    // every upstream output in its context.
    const synthesis = byId.get('s1')!;
    expect(synthesis.status).toBe('completed');
    for (const r of [r1!, a1!, d1!]) {
      expect(Date.parse(synthesis.started_at!)).toBeGreaterThanOrEqual(Date.parse(r.completed_at!) - 5);
    }
    const synthesisCall = c.calls.filter((x) => x.profile === 'project_manager').at(-1)!;
    expect(synthesisCall.user).toContain('research_engineer');
    expect(synthesisCall.user).toContain('data_analyst');
    expect(synthesisCall.user).toContain('documentation_engineer');

    // The run exposes concurrent execution in its own event stream.
    expect(run.events.some((e) => e.type === 'parallel_execution_started')).toBe(true);
    const started = run.events.filter((e) => e.type === 'agent_started' || e.type === 'task_assigned');
    expect(started.length).toBeGreaterThanOrEqual(3);
  });

  it('reuses a freed slot instead of waiting for slower siblings (no launch barrier)', async () => {
    const { registry, prompts } = setup();
    const c = timedCaller({ research_engineer: 160, data_analyst: 20, documentation_engineer: 5, qa_engineer: 5, project_manager: 5 });
    const plan = planOf([
      { task_id: 'slow', agent_id: 'research_engineer', objective: 'slow', expected_output: 'x', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 'fast', agent_id: 'data_analyst', objective: 'fast', expected_output: 'x', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 'afterFast', agent_id: 'documentation_engineer', objective: 'follow-up', expected_output: 'x', depends_on: ['fast'], acceptance_criteria: ['a'] },
    ]);
    const run = await make({ registry, prompts, caller: c, plan, maxConcurrency: 2 }).run();
    expect(run.status).toBe('completed');
    const byId = new Map(run.task_results.map((r) => [r.task_id, r]));
    const slow = byId.get('slow')!;
    const after = byId.get('afterFast')!;
    // afterFast ran while `slow` was still in flight — the slot freed by `fast`
    // was used immediately rather than after the whole batch settled.
    expect(Date.parse(after.started_at!)).toBeLessThan(Date.parse(slow.completed_at!));
  });
});

describe('Phase 8 — fault tolerance under parallel execution', () => {
  it('a failing specialist does not stop its independent siblings', async () => {
    const { registry, prompts } = setup();
    const base = timedCaller({ research_engineer: 60, data_analyst: 60, documentation_engineer: 60, qa_engineer: 5, project_manager: 5 });
    // The provider is down for this piece of work wherever it runs: a bounded
    // reassignment to another specialist must fail the same way, otherwise the
    // test would prove nothing about fault tolerance.
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.user.includes('analyse metrics')) {
          await new Promise((r) => setTimeout(r, 60));
          throw new Error('provider exploded: http 503 from the model provider');
        }
        return base.call(opts);
      },
    };
    const plan = planOf([
      { task_id: 'r1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 'a1', agent_id: 'data_analyst', objective: 'analyse metrics', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 'd1', agent_id: 'documentation_engineer', objective: 'document', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
    ]);
    const run = await make({ registry, prompts, caller, plan, retryBackoffMs: [0] }).run();
    const byId = new Map(run.task_results.map((r) => [r.task_id, r]));
    // The failed task is reported as failed, the siblings finished their work.
    expect(byId.get('a1')!.status).toBe('failed');
    expect(byId.get('r1')!.status).toBe('completed');
    expect(byId.get('d1')!.status).toBe('completed');
    expect(byId.get('r1')!.completed_at).toBeTruthy();
    // The siblings really overlapped the failing task in time.
    expect(overlapMs(byId.get('r1')!, byId.get('a1')!)).toBeGreaterThan(0);
    // The mission as a whole is not reported as a success.
    expect(run.status).toBe('failed');
  });
});

describe('Phase 8 — a resumed mission never re-runs completed work', () => {
  it('keeps the run id and executes only the tasks that have no result yet', async () => {
    const { registry, prompts } = setup();
    const c = timedCaller({ research_engineer: 5, data_analyst: 5, documentation_engineer: 5, qa_engineer: 5, project_manager: 5 });
    const plan = planOf([
      { task_id: 'r1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 'a1', agent_id: 'data_analyst', objective: 'analyse', expected_output: 'f', depends_on: ['r1'], acceptance_criteria: ['a'] },
    ]);
    const run = await make({
      registry,
      prompts,
      caller: c,
      plan,
      resumeRunId: 'run-phase8',
      resumedConnections: [{ request_id: 'crq_phase8', connector_id: 'github', capability: 'repo.list' }],
      resumeResults: [
        { task_id: 'r1', agent_id: 'research_engineer', content: 'already done research', status: 'completed', attempts: 1, duration_ms: 12 },
      ],
    }).run();

    expect(run.status).toBe('completed');
    // The completed task kept its stored result and was never called again.
    const researchCalls = c.calls.filter((x) => x.profile === 'research_engineer');
    expect(researchCalls).toHaveLength(0);
    expect(run.task_results.find((r) => r.task_id === 'r1')!.content).toBe('already done research');
    // Only the outstanding task executed, and it saw the resumed upstream result.
    const analystCalls = c.calls.filter((x) => x.profile === 'data_analyst');
    expect(analystCalls).toHaveLength(1);
    expect(analystCalls[0]!.user).toContain('already done research');

    // The resume and the connection that unblocked it are on the same stream,
    // under the same run id, with the ids the store really holds.
    const resumed = run.events.find((e) => e.type === 'mission_resumed')!;
    expect(resumed).toBeTruthy();
    expect(resumed.run_id).toBe('run-phase8');
    expect(resumed.data.resumed_task_ids).toEqual(['r1']);
    const established = run.events.find((e) => e.type === 'connection_established')!;
    expect(established).toBeTruthy();
    expect(established.data).toMatchObject({ request_id: 'crq_phase8', connector_id: 'github', capability: 'repo.list' });
  });
});
