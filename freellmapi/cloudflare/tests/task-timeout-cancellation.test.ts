/**
 * Phase D — real timeout cancellation and retry caps.
 *
 * The task policy `timeout_ms` used to be a race that only stopped *waiting*.
 * These tests pin the real behaviour: the attempt is aborted through an
 * AbortSignal, an abort-aware caller stops, the task is never recorded as a
 * success, and engines that cannot cancel are reported honestly (their late
 * result is dropped, not recorded).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import { runOrchestration } from '../src/orchestrator';
import { sealKey } from '../src/crypto';
import { setModuleRunner } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';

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

function orchestrator(opts: {
  registry: AgentRegistry;
  prompts: PromptRegistry;
  specialistCaller: SpecialistCaller;
  plannerModel?: unknown;
  budget?: Partial<ConstructorParameters<typeof TeamOrchestrator>[2]>['budget'];
}): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: {} as never,
    env: {} as never,
    request: 'do the thing',
    requestedModel: null,
    specialistCaller: opts.specialistCaller,
    plannerModel: opts.plannerModel as never,
    budget: opts.budget,
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Throwaway AES key generated per test run for the fake D1 key row.
const runtimeKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

async function fakeD1(): Promise<D1Database> {
  const key = await sealKey('fake-provider-token', runtimeKey);
  return {
    prepare(sql: string) {
      const q = sql.toLowerCase();
      return {
        bind() {
          return {
            first: async <T>() => {
              if (q.includes('from models')) return { id: 1, platform: 'groq', model_id: 'test-model', display_name: 'Test' } as unknown as T;
              if (q.includes('from api_keys')) return { id: 1, platform: 'groq', ...key } as unknown as T;
              return null;
            },
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
      };
    },
  } as unknown as D1Database;
}

describe('Phase D — an explicit stop cancels the in-flight attempt for real', () => {
  it('aborts the signal, fails the task and never records a late success', async () => {
    const { registry, prompts } = setup();
    const observed: { aborted: boolean; settledAfterAbort: boolean } = { aborted: false, settledAfterAbort: false };
    const controller = new AbortController();
    const cancellation = { cancelled: false, signal: controller.signal };
    const caller: SpecialistCaller = {
      call: async (opts) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({ content: 'late success', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] });
          }, 5_000);
          opts.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              observed.aborted = true;
              // Simulate a late engine result that still settles: it must never
              // reach the task result.
              setTimeout(() => {
                observed.settledAfterAbort = true;
                reject(new Error('aborted'));
              }, 10);
            },
            { once: true },
          );
          if (opts.signal?.aborted) {
            observed.aborted = true;
            reject(new Error('aborted'));
            return;
          }
          // The user presses stop: the run's cancel flag flips and the signal fires.
          setTimeout(() => {
            cancellation.cancelled = true;
            controller.abort(new Error('stopped by the user'));
          }, 40);
        }),
    };
    const plan = planOf([
      {
        task_id: 't1',
        agent_id: 'research_engineer',
        objective: 'r',
        expected_output: 'f',
        depends_on: [],
        acceptance_criteria: ['a'],
      } as ExecutionPlan['tasks'][number],
    ]);
    const started = Date.now();
    const run = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: fakePlanner(plan) as never,
      cancellation,
    }).run();
    const elapsed = Date.now() - started;

    const result = run.task_results[0]!;
    expect(result.content ?? '').not.toContain('late success');
    expect(result.status).not.toBe('completed');
    expect(observed.aborted).toBe(true);
    expect(elapsed).toBeLessThan(2_000);

    // Give the abandoned promise time to settle late; the task result must not change.
    await sleep(60);
    expect(observed.settledAfterAbort).toBe(true);
    expect(run.task_results[0]!.status).not.toBe('completed');
    expect(run.task_results[0]!.content ?? '').not.toContain('late success');
    expect(run.summary ?? '').not.toContain('late success');
  }, 15_000);

  it('does not retry once the user stopped the run', async () => {
    const { registry, prompts } = setup();
    let attempts = 0;
    const controller = new AbortController();
    const cancellation = { cancelled: false, signal: controller.signal };
    const caller: SpecialistCaller = {
      call: async () =>
        new Promise((_resolve, reject) => {
          attempts += 1;
          setTimeout(() => {
            cancellation.cancelled = true;
            controller.abort(new Error('stopped by the user'));
            reject(new Error('aborted'));
          }, 10);
        }),
    };
    const plan = planOf([
      {
        task_id: 't1',
        agent_id: 'backend_engineer',
        objective: 'r',
        expected_output: 'f',
        depends_on: [],
        acceptance_criteria: ['a'],
        policy: { max_retries: 3 },
      } as ExecutionPlan['tasks'][number],
    ]);
    const run = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: fakePlanner(plan) as never,
      cancellation,
      retryBackoffMs: [0],
      budget: { max_retries_per_task: 3 },
    }).run();

    expect(attempts).toBe(1);
    expect(run.status).toBe('cancelled');
    expect(run.task_results[0]!.status).not.toBe('completed');
  }, 15_000);
});

describe('Phase D — the real Orchestrator stops its provider fetch on abort', () => {
  it('finishes as cancelled and the fetch receives the abort signal', async () => {
    const d1 = await fakeD1();
    let sawSignal = false;
    let aborted = false;
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init.signal;
        sawSignal = signal instanceof AbortSignal;
        signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('The operation was aborted'));
          },
          { once: true },
        );
        // Never settles on its own: only the abort can end this call.
      })) as unknown as typeof fetch;

    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('task_timeout at 40ms')), 40);
    const started = Date.now();
    const res = await runOrchestration('r-abort', {
      db: d1,
      env: { ENCRYPTION_KEY: runtimeKey },
      messages: [{ role: 'user', content: 'do it' }],
      model: 'test-model',
      mode: 'native',
      fetchImpl,
      signal: controller.signal,
    });
    const elapsed = Date.now() - started;

    expect(sawSignal).toBe(true);
    expect(aborted).toBe(true);
    expect(res.status).toBe('failed');
    expect(res.final_content).toBeNull();
    expect(res.error ?? '').toContain('cancelled');
    expect(elapsed).toBeLessThan(1_500);
  }, 15_000);
});

describe('Phase D — engines without cancellation are reported honestly', () => {
  afterEach(() => setModuleRunner(null));

  it('a bridge module op that ignores the signal is failed as cancelled and its late output dropped', async () => {
    let runnerFinished = false;
    // The real bridge module runner has no abort channel: the op keeps running
    // on the host. That is the documented limitation; the runtime must stop
    // waiting, record an error, and never adopt the late output.
    setModuleRunner(async () => {
      await sleep(120);
      runnerFinished = true;
      return { exit_code: 0, stdout: 'late output' };
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('task_timeout')), 20);
    const started = Date.now();
    const { record } = await executeToolCall(
      { call_id: 'c1', tool_id: 'terminal_exec', agent_id: 'software_engineer', arguments: { argv: ['echo', 'hi'] } },
      { runId: 'r1', agentId: 'software_engineer', allowSensitive: true, signal: controller.signal },
    );
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(2_000);
    expect(record.status).toBe('error');
    expect(record.error ?? '').toContain('cancelled');
    expect(record.output).toBeNull();

    await sleep(250);
    expect(runnerFinished).toBe(true);
    expect(record.status).toBe('error');
    expect(record.output).toBeNull();
  }, 15_000);
});
