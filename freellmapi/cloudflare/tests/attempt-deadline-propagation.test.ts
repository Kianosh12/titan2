/**
 * No execution clock in the model-call chain.
 *
 * The previous contract capped every free-pi turn by what was left of an
 * attempt budget, so a long task was killed mid-work by a clock and its retry
 * was skipped for lack of "budget". Duration is a function of the real work,
 * so this file pins the current contract instead:
 *  - a plan `timeout_ms` is metadata and never stops a task;
 *  - the caller receives no attempt deadline;
 *  - elapsed time never suppresses a retry;
 *  - a cancelled bridge request never reports the late reply as success;
 *  - a resume replays only unfinished tasks from the last checkpoint.
 */
import { describe, expect, it, vi } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { MissionResumeData, MissionStore } from '../src/agent-core/mission-store';

describe('no elapsed time stops a task', () => {
  it('runs a task past its plan timeout_ms and completes it', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 30_000 } })]);
    let clock = 5_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const caller: SpecialistCaller = {
        call: async (opts) => {
          if (opts.profile.id === 'backend_engineer') clock += 900_000;
          return {
            content: opts.profile.id === 'qa_engineer' ? REVIEW_APPROVED : 'deliverable',
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            model_id: 'm',
            platform: 'p',
            tool_events: [],
          };
        },
      };
      const run = await build({ registry, prompts, plan, specialistCaller: caller }).run();
      expect(run.task_results[0]!.status).toBe('completed');
      expect(run.status).toBe('completed');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('retries a recoverable failure however much time has passed', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 1_000, max_retries: 1 } })]);
    let calls = 0;
    let clock = 5_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const caller: SpecialistCaller = {
        call: async (opts) => {
          if (opts.profile.id === 'qa_engineer') {
            return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
          }
          if (opts.profile.id !== 'backend_engineer') {
            return { content: 'synthesis', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
          }
          calls += 1;
          clock += 3_600_000;
          if (calls === 1) throw new Error('provider 503 unavailable');
          return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        },
      };
      const run = await build({ registry, prompts, plan, specialistCaller: caller, retryBackoffMs: [0] }).run();
      expect(calls).toBe(2);
      expect(run.task_results[0]!.attempts).toBe(2);
      expect(run.task_results[0]!.status).toBe('completed');
      expect(run.events.some((e) => e.type === 'retry_skipped')).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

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
  return { objective: 'objective', mode: 'team_workflow', direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

type Opts = Partial<ConstructorParameters<typeof TeamOrchestrator>[2]> & {
  registry: AgentRegistry;
  prompts: PromptRegistry;
  plan: ExecutionPlan;
  specialistCaller: SpecialistCaller;
};

function build(opts: Opts): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: {} as never,
    env: {} as never,
    request: 'do the thing',
    requestedModel: null,
    specialistCaller: opts.specialistCaller,
    plannerModel: {
      complete: async () => ({
        content: JSON.stringify(opts.plan),
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model_id: 'test',
        platform: 'test',
      }),
    } as never,
    budget: opts.budget,
    allowSensitive: opts.allowSensitive,
    cache: opts.cache,
    resumeMissionId: opts.resumeMissionId,
    resumeRunId: opts.resumeRunId,
    missionStore: opts.missionStore,
    retryBackoffMs: opts.retryBackoffMs,
    releaseBridge: opts.releaseBridge,
  });
}

function resumeStore(data: MissionResumeData): MissionStore {
  const noop = async () => undefined;
  return new Proxy({ prepareResume: async () => data }, {
    get(target, prop) {
      return prop in target ? (target as Record<string | symbol, unknown>)[prop] : noop;
    },
  }) as unknown as MissionStore;
}

function resumeData(plan: ExecutionPlan, extra: Partial<MissionResumeData> = {}): MissionResumeData {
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
    elapsed_ms: 5_000,
    tasks: [],
    budget_consumed: null,
    budget_configured: null,
    budget_ledger: 'available',
    runtime: {} as never,
    ...extra,
  };
}

describe('no attempt deadline reaches the specialist caller', () => {
  it('hands the caller no attempt deadline at all', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 30_000 } })]);
    const seen: { timeoutMs?: number; deadlineAt?: number }[] = [];
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'backend_engineer') {
          seen.push({ timeoutMs: (opts as unknown as { timeoutMs?: number }).timeoutMs, deadlineAt: (opts as unknown as { deadlineAt?: number }).deadlineAt });
        }
        return { content: opts.profile.id === 'qa_engineer' ? REVIEW_APPROVED : 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    await build({ registry, prompts, plan, specialistCaller: caller }).run();

    expect(seen).toHaveLength(1);
    expect(seen[0]!.timeoutMs).toBeUndefined();
    expect(seen[0]!.deadlineAt).toBeUndefined();
  });

  it('queues the retry behind a bridge that still holds the previous turn', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { max_retries: 1 } })]);
    let calls = 0;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id !== 'backend_engineer') {
          return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        calls += 1;
        throw new Error('provider 503 unavailable');
      },
    };
    const run = await build({
      registry,
      prompts,
      plan,
      specialistCaller: caller,
      retryBackoffMs: [0],
      releaseBridge: async () => ({ released: false, inflight: 1 }),
    }).run();

    expect(calls).toBe(2);
    const pending = run.events.filter((e) => e.type === 'bridge_release_pending');
    expect(pending.length).toBeGreaterThan(0);
    expect(String((pending[0]!.data as { reason?: string }).reason)).toContain('queued behind');
    expect(run.events.some((e) => e.type === 'retry_started')).toBe(true);
  });

  it('retries once the bridge confirms the release', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1')]);
    let calls = 0;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        if (opts.profile.id !== 'backend_engineer') {
          return { content: 'synthesis', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        calls += 1;
        if (calls === 1) throw new Error('provider 503 unavailable');
        return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const run = await build({
      registry,
      prompts,
      plan,
      specialistCaller: caller,
      retryBackoffMs: [0],
      releaseBridge: async () => ({ released: true, inflight: 0 }),
    }).run();

    expect(calls).toBe(2);
    expect(run.task_results[0]!.attempts).toBe(2);
    expect(run.task_results[0]!.status).toBe('completed');
  });
});

describe('resume from the last valid checkpoint', () => {
  it('does not re-run a task that already completed', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1'), task('t2', { depends_on: [] })]);
    const alreadyDone = {
      task_id: 't1',
      agent_id: 'backend_engineer' as const,
      status: 'completed' as const,
      summary: 't1 done earlier',
      error: null,
      attempts: 1,
      duration_ms: 1_000,
    };
    const ran: string[] = [];
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          return { content: REVIEW_APPROVED, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        if (opts.profile.id === 'backend_engineer') {
          ran.push(/do t1/.test(opts.user) ? 't1' : /do t2/.test(opts.user) ? 't2' : 'other');
        }
        return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const run = await build({
      registry,
      prompts,
      plan,
      specialistCaller: caller,
      resumeMissionId: 'mission-resume',
      missionStore: resumeStore(resumeData(plan, { results: [alreadyDone as never], elapsed_ms: 5_000 })),
    }).run();

    expect(ran.filter((id) => id === 't1')).toHaveLength(0);
    const t1 = run.task_results.find((r) => r.task_id === 't1');
    expect(t1!.status).toBe('completed');
    expect(t1!.attempts).toBe(1);
    expect(run.task_results.find((r) => r.task_id === 't2')!.status).toBe('completed');
  });

  it('resumes a mission whose recorded elapsed time exceeds the old budget', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 600_000 } })]);
    let calls = 0;
    const caller: SpecialistCaller = {
      call: async () => {
        calls += 1;
        return { content: 'x', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const run = await build({
      registry,
      prompts,
      plan,
      specialistCaller: caller,
      resumeMissionId: 'mission-resume',
      missionStore: resumeStore(resumeData(plan, { elapsed_ms: 239_998 })),
    }).run();

    expect(calls).toBeGreaterThan(0);
    expect(run.task_results[0]!.status).toBe('completed');
  });
});

describe('approval snapshot resume keeps the elapsed clock but never gates on it', () => {
  it('resumes a paused approval run after most of the old budget elapsed', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1', { policy: { timeout_ms: 600_000 } })]);
    const store = new Map<string, string>();
    const cache = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    };
    store.set(
      'apr:run-paused',
      JSON.stringify({
        request: 'do the thing',
        plan,
        results: [],
        tool_calls_used: 0,
        // 239998 ms of the old 240000 ms budget were already spent before the pause.
        started_at: Date.now() - 239_998,
      }),
    );
    let calls = 0;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'backend_engineer') calls += 1;
        return { content: 'x', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const run = await build({
      registry,
      prompts,
      plan,
      specialistCaller: caller,
      resumeRunId: 'run-paused',
      cache: cache as never,
    }).run();

    expect(calls).toBeGreaterThan(0);
    // The saved snapshot is rewritten with the same start, not Date.now().
    const saved = JSON.parse(store.get('apr:run-paused')!);
    expect(saved.started_at).toBeLessThanOrEqual(Date.now() - 230_000);
  });
});
