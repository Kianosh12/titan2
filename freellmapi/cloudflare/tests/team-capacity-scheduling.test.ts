/**
 * Capacity-aware scheduling — the bridge's real capacity bounds a team run.
 *
 * Every turn of one run shares a single FreePi CLI conversation, and the
 * bridge serializes prompts on a session, so the bridge's advertised
 * `max_concurrent` never means parallel tasks inside one mission. The
 * orchestrator clamps the plan budget to the capacity the channel reports,
 * defaults anything unknown to one, and gates admission before a launch can
 * consume an attempt. Runs with no capacity option (the HTTP / Agent Lite
 * path) keep their configured concurrency.
 */
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { effectiveConcurrencyOf, TeamOrchestrator, type RunCapacity, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import { bridgeRunCapacity } from '../src/providers/freepi-bridge';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const profile of defaultProfiles()) {
    registry.register(profile);
    prompts.register(profile);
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const TWO_TASKS: ExecutionPlan['tasks'] = [
  { task_id: 't1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
  { task_id: 't2', agent_id: 'data_analyst', objective: 'analyze', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
];

function orchestrator(opts: {
  registry: AgentRegistry;
  prompts: PromptRegistry;
  specialistCaller: SpecialistCaller;
  plannerModel: unknown;
  capacity?: RunCapacity;
  budget?: { max_concurrency?: number };
}): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: {} as never,
    env: {} as never,
    request: 'do the thing',
    requestedModel: null,
    specialistCaller: opts.specialistCaller,
    plannerModel: opts.plannerModel as never,
    budget: opts.budget,
    ...(opts.capacity ? { capacity: opts.capacity } : {}),
  });
}

describe('effective concurrency', () => {
  it('defaults unknown or missing capacity to one', () => {
    expect(effectiveConcurrencyOf(3, {})).toBe(1);
    expect(effectiveConcurrencyOf(3, { max_concurrent: null })).toBe(1);
    expect(effectiveConcurrencyOf(3, { max_concurrent: 0 })).toBe(1);
    expect(effectiveConcurrencyOf(3, { max_concurrent: Number.NaN })).toBe(1);
    expect(effectiveConcurrencyOf(3, { max_concurrent: 2.7 })).toBe(2);
  });

  it('clamps the configured budget to the verified capacity', () => {
    expect(effectiveConcurrencyOf(3, { max_concurrent: 1 })).toBe(1);
    expect(effectiveConcurrencyOf(2, { max_concurrent: 5 })).toBe(2);
    expect(effectiveConcurrencyOf(0, { max_concurrent: 5 })).toBe(1);
  });

  it('leaves a run with no capacity option (Agent Lite / HTTP) at its budget', () => {
    expect(effectiveConcurrencyOf(3, null)).toBe(3);
    expect(effectiveConcurrencyOf(3, undefined)).toBe(3);
  });
});

describe('bridge capacity from the hello', () => {
  it('reports the advertised concurrency but allows this run one turn', () => {
    expect(bridgeRunCapacity({ connected: true, meta: { max_concurrent: 3, session_scoped: true, session_max_live: 4 } })).toEqual({
      max_concurrent: 1,
      advertised_max_concurrent: 3,
      source: 'bridge-hello',
    });
  });

  it('defaults a hello without a usable number to one', () => {
    expect(bridgeRunCapacity({ connected: true, meta: { session_scoped: true } })).toEqual({
      max_concurrent: 1,
      advertised_max_concurrent: null,
      source: 'bridge-hello-default',
    });
    expect(bridgeRunCapacity({ connected: true, meta: null }).max_concurrent).toBe(1);
  });

  it('defaults a disconnected or missing bridge to one', () => {
    expect(bridgeRunCapacity({ connected: false, meta: { max_concurrent: 4 } })).toEqual({
      max_concurrent: 1,
      advertised_max_concurrent: 4,
      source: 'bridge-disconnected',
    });
    expect(bridgeRunCapacity({ connected: false, meta: null }).max_concurrent).toBe(1);
  });
});

describe('capacity admission in a team run', () => {
  it('capacity 1 never launches two tasks at once and reports the effective limit', async () => {
    const { registry, prompts } = setup();
    const firstStarted = deferred();
    const release = deferred();
    let specialistActive = 0;
    let maxSpecialistActive = 0;
    let analystCalls = 0;
    const c: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          return {
            content: JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] }),
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            model_id: 'm',
            platform: 'p',
            tool_events: [],
          };
        }
        if (opts.profile.id === 'data_analyst') analystCalls += 1;
        specialistActive += 1;
        maxSpecialistActive = Math.max(maxSpecialistActive, specialistActive);
        if (opts.profile.id === 'research_engineer') {
          firstStarted.resolve();
          await release.promise;
        }
        specialistActive -= 1;
        return {
          content: `${opts.profile.id} done`,
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };
    const runPromise = orchestrator({
      registry,
      prompts,
      specialistCaller: c,
      plannerModel: fakePlanner(planOf(TWO_TASKS)),
      capacity: { max_concurrent: 1, advertised_max_concurrent: 3, source: 'bridge-hello' },
      budget: { max_concurrency: 3 },
    }).run();

    await firstStarted.promise;
    // Admission runs before the launch: the second task holds no slot, so it
    // has not started while the first is in flight.
    expect(analystCalls).toBe(0);
    expect(maxSpecialistActive).toBe(1);

    release.resolve();
    const run = await runPromise;
    expect(run.status).toBe('completed');
    expect(maxSpecialistActive).toBe(1);
    expect(analystCalls).toBe(1);
    // One attempt per task: no task was launched twice while waiting for a slot.
    expect(run.task_results.map((r) => [r.task_id, r.attempts])).toEqual([
      ['t1', 1],
      ['t2', 1],
    ]);

    const started = run.events.find((event) => event.type === 'parallel_execution_started');
    expect(started?.data).toMatchObject({
      max_concurrency: 1,
      configured_max_concurrency: 3,
      effective_concurrency: 1,
      capacity_source: 'bridge-hello',
      capacity_advertised: 3,
    });
  }, 15000);

  it('a run without a capacity option keeps its configured concurrency (Agent Lite path)', async () => {
    const { registry, prompts } = setup();
    const bothStarted = deferred();
    let specialistActive = 0;
    let startedCount = 0;
    let maxSpecialistActive = 0;
    const c: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          return {
            content: JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] }),
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            model_id: 'm',
            platform: 'p',
            tool_events: [],
          };
        }
        specialistActive += 1;
        startedCount += 1;
        maxSpecialistActive = Math.max(maxSpecialistActive, specialistActive);
        if (startedCount === 2) bothStarted.resolve();
        await bothStarted.promise;
        specialistActive -= 1;
        return {
          content: `${opts.profile.id} done`,
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };
    const run = await orchestrator({
      registry,
      prompts,
      specialistCaller: c,
      plannerModel: fakePlanner(planOf(TWO_TASKS)),
      budget: { max_concurrency: 3 },
    }).run();

    expect(run.status).toBe('completed');
    expect(maxSpecialistActive).toBe(2);
    const started = run.events.find((event) => event.type === 'parallel_execution_started');
    expect(started?.data).toMatchObject({
      max_concurrency: 3,
      configured_max_concurrency: 3,
      effective_concurrency: 3,
      capacity_source: 'unconstrained',
    });
  }, 15000);
});
