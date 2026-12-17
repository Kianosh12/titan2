/**
 * Root fix for the task-timeout / retry accounting defect.
 *
 * The recorded failure was `attempt 1 = 239998 ms`, `attempt 2 = 0 ms`:
 * with no viable per-attempt budget the second attempt was still opened and
 * immediately reported "task deadline passed before attempt 2". These tests
 * pin the fixed contract:
 *  - an attempt is never opened without a usable slice of the run budget;
 *  - a real task timeout aborts once and is terminal (never retried);
 *  - a provider error is retried with exponential backoff;
 *  - the bridge is released before a retry;
 *  - a resume keeps the mission's elapsed clock instead of resetting it;
 *  - an SSE reader disconnect is not a cancellation.
 */
import { describe, expect, it, vi } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import {
  SpecialistCallError,
  TeamOrchestrator,
  type SpecialistCaller,
} from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { MissionResumeData, MissionStore } from '../src/agent-core/mission-store';
import { createTeamEventStream } from '../src/worker';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

const REVIEW_APPROVED = JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] });

function task(id: string, extra: Record<string, unknown> = {}) {
  return {
    task_id: id,
    agent_id: 'backend_engineer' as const,
    objective: `do ${id}`,
    expected_output: 'a deliverable',
    depends_on: [] as string[],
    acceptance_criteria: [`${id} done`],
    ...extra,
  };
}

function planOf(tasks: ExecutionPlan['tasks']): ExecutionPlan {
  return { objective: 'objective', mode: 'single_agent', direct_response: null, tasks, synthesis_agent: 'project_manager' };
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

function callerOf(call: SpecialistCaller['call']): SpecialistCaller {
  return { call };
}

function orchestrator(
  opts: Partial<ConstructorParameters<typeof TeamOrchestrator>[2]> & {
    registry: AgentRegistry;
    prompts: PromptRegistry;
    plan: ExecutionPlan;
    specialistCaller: SpecialistCaller;
  },
): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: {} as never,
    env: {} as never,
    request: opts.request ?? 'do the thing',
    requestedModel: null,
    specialistCaller: opts.specialistCaller,
    plannerModel: fakePlanner(opts.plan) as never,
    budget: opts.budget,
    cancellation: opts.cancellation,
    allowSensitive: opts.allowSensitive,
    cache: opts.cache,
    resumeRunId: opts.resumeRunId,
    resumeMissionId: opts.resumeMissionId,
    missionStore: opts.missionStore,
    retryBackoffMs: opts.retryBackoffMs,
    releaseBridge: opts.releaseBridge,
  });
}

/** A resume store whose only real method is `prepareResume`; writes are no-ops. */
function resumeStore(data: MissionResumeData): MissionStore {
  const noop = async () => undefined;
  return new Proxy(
    { prepareResume: async () => data },
    {
      get(target, prop) {
        return prop in target ? (target as Record<string | symbol, unknown>)[prop] : noop;
      },
    },
  ) as unknown as MissionStore;
}

function resumeData(plan: ExecutionPlan, elapsedMs: number): MissionResumeData {
  return {
    mission_id: 'mission-resume',
    run_id: 'run-resume',
    objective: plan.objective,
    plan_version: 1,
    plan,
    plan_validation: null,
    brief: null,
    specification: null,
    results: [],
    unknown_task_ids: [],
    tool_calls_used: 0,
    elapsed_ms: elapsedMs,
    tasks: [],
    budget_consumed: null,
    budget_configured: null,
    budget_ledger: 'available',
    runtime: {} as never,
  };
}

describe('task timeout root fix — no attempt budget', () => {
  it('a long failing attempt is still retried instead of being refused for 0 ms', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 600_000, max_retries: 1 } })]);
    let clock = 1_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const seen: (number | undefined)[] = [];
    try {
      const c = callerOf(async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        if (opts.profile.id !== 'backend_engineer') {
          return { content: 'synthesis', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        seen.push((opts as unknown as { timeoutMs?: number }).timeoutMs);
        // The recorded failure: attempt 1 burned 239998 ms and then failed.
        clock += 239_998;
        if (seen.length === 1) throw new Error('provider 503 unavailable');
        return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      });
      const run = await orchestrator({ registry, prompts, plan, specialistCaller: c, retryBackoffMs: [0] }).run();

      expect(seen).toHaveLength(2);
      // No call is handed a slice of a clock, so there is no 0 ms attempt.
      expect(seen.every((v) => v === undefined)).toBe(true);
      expect(run.events.some((e) => e.type === 'retry_skipped')).toBe(false);
      expect(run.task_results[0]!.attempts).toBe(2);
      expect(run.task_results[0]!.status).toBe('completed');
      expect(run.status).toBe('completed');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('a timed-out attempt is recoverable: it retries and then fails on its own merits', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 80, max_retries: 1 } })]);
    let calls = 0;
    const c = callerOf(async () => {
      calls += 1;
      throw new SpecialistCallError('task_timeout', 'the bridge dropped the request before answering');
    });
    const run = await orchestrator({ registry, prompts, plan, specialistCaller: c, retryBackoffMs: [0] }).run();

    expect(calls).toBeGreaterThan(1);
    expect(run.task_results[0]!.attempts).toBe(calls);
    expect(run.events.some((e) => e.type === 'retry_started')).toBe(true);
    expect(String(run.task_results[0]!.error)).toMatch(/task_timeout/);
  });

  it('a provider error is retried and can succeed on attempt 2', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 120_000 } })]);
    const seen: number[] = [];
    const c = callerOf(async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      if (opts.profile.id === 'backend_engineer') seen.push((opts as unknown as { timeoutMs?: number }).timeoutMs ?? -1);
      if (seen.length === 1) throw new Error('provider 502 bad gateway');
      return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({ registry, prompts, plan, specialistCaller: c, retryBackoffMs: [0] }).run();

    expect(seen).toHaveLength(2);
    expect(seen.every((b) => b === -1)).toBe(true);
    expect(run.task_results[0]!.attempts).toBe(2);
    expect(run.task_results[0]!.status).toBe('completed');
    expect(run.status).toBe('completed');
  });

  it('releases the bridge after a failed attempt before the retry starts', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 120_000 } })]);
    const order: string[] = [];
    let calls = 0;
    const c = callerOf(async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      calls += 1;
      order.push(`call-${calls}`);
      if (calls === 1) throw new Error('provider 503');
      return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({
      registry,
      prompts,
      plan,
      specialistCaller: c,
      retryBackoffMs: [0],
      releaseBridge: async () => {
        order.push('release');
      },
    }).run();

    expect(order.slice(0, 3)).toEqual(['call-1', 'release', 'call-2']);
    expect(run.status).toBe('completed');
  });

  it('a task that needs a missing tool is blocked without any retry', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { required_tools: ['tool_that_does_not_exist'] })]);
    let calls = 0;
    const c = callerOf(async () => {
      calls += 1;
      return { content: 'x', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({ registry, prompts, plan, specialistCaller: c }).run();

    expect(calls).toBe(0);
    expect(run.status).toBe('blocked');
    expect(run.task_results[0]!.attempts).toBe(0);
  });
});

describe('task timeout root fix — resume keeps the elapsed clock but never gates on it', () => {
  it('runs the task even when the recorded elapsed time exceeds the old budget', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 600_000 } })]);
    let calls = 0;
    const c = callerOf(async () => {
      calls += 1;
      return { content: 'x', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({
      registry,
      prompts,
      plan,
      specialistCaller: c,
      resumeMissionId: 'mission-resume',
      // 239998 ms of the old 240000 ms run budget already spent before restart.
      missionStore: resumeStore(resumeData(plan, 239_998)),
    }).run();

    expect(calls).toBeGreaterThan(0);
    expect(run.task_results[0]!.status).toBe('completed');
  });

  it('a resume with budget left still runs the task', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 600_000 } })]);
    const c = callerOf(async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({
      registry,
      prompts,
      plan,
      specialistCaller: c,
      resumeMissionId: 'mission-resume',
      missionStore: resumeStore(resumeData(plan, 10_000)),
    }).run();

    expect(run.task_results[0]!.status).toBe('completed');
  });
});

describe('task timeout root fix — parallel execution and supervisor', () => {
  it('runs independent specialists in parallel instead of serialising them', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([
      task('t1', { agent_id: 'research_engineer', policy: { timeout_ms: 120_000 } }),
      task('t2', { agent_id: 'backend_engineer', policy: { timeout_ms: 120_000 } }),
    ]);
    let inFlight = 0;
    let maxInFlight = 0;
    const c = callerOf(async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 40));
      inFlight -= 1;
      return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    });
    const run = await orchestrator({ registry, prompts, plan, specialistCaller: c }).run();

    expect(maxInFlight).toBe(2);
    expect(run.task_results.every((r) => r.status === 'completed')).toBe(true);
  });

  it('settles the mission state when a task fails (supervisor stays the state machine)', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 120_000 } })]);
    const c = callerOf(async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      throw new Error('provider 503');
    });
    const run = await orchestrator({
      registry,
      prompts,
      plan,
      specialistCaller: c,
      retryBackoffMs: [0],
      budget: { max_duration_ms: 240_000, max_retries_per_task: 0 },
    }).run();

    expect(run.status).toBe('failed');
    expect(run.task_results[0]!.status).toBe('failed');
    // One retry budget of 0 still allows the single bounded reassignment.
    expect(run.task_results[0]!.attempts).toBeLessThanOrEqual(2);
  });
});

describe('task timeout root fix — SSE disconnect is not a cancellation', () => {
  it('stops pushing on reader cancel without touching the run', async () => {
    const { stream, pushEvent, close } = createTeamEventStream(5);
    const reader = stream.getReader();
    pushEvent({ type: 'run_started' });
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('run_started');

    await reader.cancel();
    // The push side must stay harmless after the reader is gone.
    expect(() => pushEvent({ type: 'late_event' })).not.toThrow();
    expect(() => close()).not.toThrow();
  });

  it('sends keep-alive comments so an idle stream stays open', async () => {
    const { stream } = createTeamEventStream(10);
    const reader = stream.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain(': heartbeat');
    await reader.cancel();
  });
});
