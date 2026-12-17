/**
 * Mission tool-call budget: one pool of 1000 tool calls per mission run.
 *
 * Guards the behaviour the 8-call ceiling broke:
 *  - a task may execute well over eight tool calls and go up to the pool;
 *  - the pool is shared by every task/attempt (a retry never refills it);
 *  - an exhausted pool reports the real used/limit numbers;
 *  - a resume restores the spent count from D1 instead of resetting it.
 * The pool bounds tool calls only — model turns stay a separate ceiling.
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';
import type { OrchestratorEvent } from '../src/tools/protocol';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
// The Agent Pro launch/resume gates fail closed without the durable budget
// ledger, so the fixture applies the migration the production schema has.
const migration17 = readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8');

function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

function freshDb(): D1Database {
  const db = new Database(':memory:');
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  db.exec(migration17);
  return d1(db);
}

function registries(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function planFor(tasks: { task_id: string; agent_id: ExecutionPlan['tasks'][number]['agent_id']; depends_on?: string[] }[]): ExecutionPlan {
  return {
    objective: 'exercise the tool budget',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: tasks.map((t) => ({
      task_id: t.task_id,
      agent_id: t.agent_id,
      objective: `task ${t.task_id}`,
      expected_output: 'result',
      depends_on: t.depends_on ?? [],
      acceptance_criteria: ['task done'],
    })) as ExecutionPlan['tasks'],
  };
}

/** Tool events the way the real loop emits them: one call + one result per call. */
function toolEvents(calls: number): OrchestratorEvent[] {
  const events: OrchestratorEvent[] = [];
  for (let i = 0; i < calls; i += 1) {
    events.push({ type: 'tool_call', data: { call_id: `c${i}`, tool: 'now', arguments: {} } } as unknown as OrchestratorEvent);
    events.push({ type: 'tool_result', data: { call_id: `c${i}`, status: 'success', output: 'ok' } } as unknown as OrchestratorEvent);
  }
  return events;
}

/**
 * A specialist that spends as much of its allowance as `wanted` asks for, in a
 * single attempt, and records what the orchestrator actually allowed it.
 */
function spendingCaller(wanted: number | ((opts: { maxToolCalls: number; profile: string }) => number)) {
  const allowances: { profile: string; maxToolCalls: number; executed: number }[] = [];
  const caller: SpecialistCaller = {
    call: async (opts) => {
      const spend = Math.min(opts.maxToolCalls, typeof wanted === 'function' ? wanted({ maxToolCalls: opts.maxToolCalls, profile: opts.profile.id }) : wanted);
      allowances.push({ profile: opts.profile.id, maxToolCalls: opts.maxToolCalls, executed: spend });
      // Calls with no tools are the reviewer/synthesis channel, not a task.
      const content =
        opts.tools.length === 0
          ? JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] })
          : `task done by ${opts.profile.id}`;
      return {
        content,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: toolEvents(spend),
      };
    },
  };
  return { caller, allowances };
}

function planner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  } as never;
}

describe('mission tool-call budget', () => {
  it('allows a task to run more than eight tool calls and reports the real count', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const { caller } = spendingCaller(25);

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
      budget: { max_tool_calls: 1000 },
    } as never).run();

    expect(run.status).toBe('completed');
    expect(run.tool_calls_used).toBe(25);
    // The durable record matches what the run reports.
    expect(await new MissionStore(env).getToolCallsUsed(`mission-${run.run_id}`)).toBe(25);
    const taskResult = run.task_results.find((r) => r.task_id === 't1') as TaskResult;
    expect(taskResult.status).toBe('completed');
  });

  it('defaults to the 1000 pool and can spend all of it in one mission', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const { caller, allowances } = spendingCaller(1000);

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
    } as never).run();

    expect(run.status).toBe('completed');
    expect(run.tool_calls_used).toBe(1000);
    expect(allowances[0]!.maxToolCalls).toBe(1000);
    expect(allowances[0]!.executed).toBe(1000);
    expect(await new MissionStore(env).getToolCallsUsed(`mission-${run.run_id}`)).toBe(1000);
  });

  it('spends one pool across tasks and names the real numbers when it runs out', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([
      { task_id: 't1', agent_id: 'software_engineer' },
      { task_id: 't2', agent_id: 'backend_engineer', depends_on: ['t1'] },
    ]);
    const { caller, allowances } = spendingCaller(30);

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
      budget: { max_tool_calls: 30 },
    } as never).run();

    const t2 = run.task_results.find((r) => r.task_id === 't2') as TaskResult;
    expect(t2.status).toBe('failed');
    expect(t2.error).toContain('tool budget exhausted: 30/30 tool calls used');
    // t2 never reached the model: a spent pool fails the attempt, not the run's honesty.
    expect(allowances.some((a) => a.profile === 'backend_engineer')).toBe(false);
    expect(run.tool_calls_used).toBe(30);
  });

  it('keeps the spent count across a resume instead of resetting it', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const missionId = 'mission-resume-budget';
    await store.startMission({ mission_id: missionId, run_id: 'run-resume-budget', objective: plan.objective, lifecycle_status: 'running', legacy_status: 'draft' });
    await store.saveDocument(missionId, 'plan', { plan });
    await store.saveRuntimeState(missionId, { lifecycle_status: 'running', run_id: 'run-resume-budget' });
    await store.recordToolCalls(missionId, 990);

    const { registry, prompts } = registries();
    const { caller, allowances } = spendingCaller(1000);
    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      missionStore: store,
      resumeMissionId: missionId,
    } as never).run();

    // Only the 10 calls left in the pool were handed to the specialist.
    expect(allowances[0]!.maxToolCalls).toBe(10);
    expect(run.tool_calls_used).toBe(1000);
    expect(await new MissionStore(env).getToolCallsUsed(missionId)).toBe(1000);
  });

  it('never lowers the stored count, so a replayed write cannot refill the pool', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    await store.startMission({ mission_id: 'mission-monotonic', run_id: 'r', objective: 'o', lifecycle_status: 'running', legacy_status: 'draft' });
    await store.recordToolCalls('mission-monotonic', 500);
    await store.recordToolCalls('mission-monotonic', 120);
    expect(await store.getToolCallsUsed('mission-monotonic')).toBe(500);
  });
});
