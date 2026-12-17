/**
 * Agent Pro — mission-scoped CLI session wiring in the orchestrator.
 *
 * Guards the behaviour the session contract promises:
 *  - every specialist turn of a mission carries the same mission-scoped
 *    `session.key`, so concurrent missions can never share a CLI conversation;
 *  - the bridge-reported `cli_session_id` is persisted to D1 and re-used, so a
 *    resume reconnects to the mission's own conversation;
 *  - every turn carries the 10,000-token per-turn budget;
 *  - a terminal mission releases its session row (no leak into a later mission).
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
import { AGENT_PRO_TURN_TOKEN_BUDGET } from '../src/agent-core/turn-budget';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { OrchestratorEvent } from '../src/tools/protocol';

const toolEvent = (
  seq: number,
  type: 'tool_call' | 'tool_result',
  data: Record<string, unknown>,
): OrchestratorEvent => ({
  seq,
  run_id: 'run-test',
  type,
  at: '2026-01-01T00:00:00.000Z',
  agent_id: null,
  model_id: null,
  platform: null,
  data,
});

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
const migration16 = readFileSync(fileURLToPath(new URL('../d1/migrations/0016_mission_cli_sessions.sql', import.meta.url).href), 'utf8');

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
  db.exec(migration16);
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

function planFor(tasks: string[]): ExecutionPlan {
  return {
    objective: 'exercise mission session isolation',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: tasks.map((task_id) => ({
      task_id,
      agent_id: 'software_engineer',
      objective: `task ${task_id}`,
      expected_output: 'result',
      depends_on: [],
      acceptance_criteria: ['task done'],
    })) as ExecutionPlan['tasks'],
  };
}

/** A caller that records the session/budget scope each turn was given. */
function sessionCaller(reportedId: string) {
  const seen: { key: string | null; id: string | null; budget: number | null; tools: number }[] = [];
  const caller: SpecialistCaller = {
    call: async (opts) => {
      seen.push({
        key: opts.session?.key ?? null,
        id: opts.session?.id ?? null,
        budget: opts.turn_token_budget ?? null,
        tools: opts.tools.length,
      });
      // Calls with no tools are the reviewer/synthesis channel, not a task.
      const isTask = opts.tools.length > 0;
      const content = isTask
        ? `task done by ${opts.profile.id}`
        : JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] });
      return {
        content,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        // A real task turn executes one tool call; without evidence the task
        // fails as `no_tool_execution` and retries, which is not what this
        // suite measures.
        tool_events: isTask
          ? [
              toolEvent(1, 'tool_call', { call_id: 'c0', tool: 'now', arguments: {} }),
              toolEvent(2, 'tool_result', { call_id: 'c0', status: 'success', output: 'ok' }),
            ]
          : [],
        cli_session_id: reportedId,
      };
    },
  };
  return { caller, seen };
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

describe('mission CLI session wiring', () => {
  it('gives every turn the mission key and the 10,000-token budget, and persists the reported id', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor(['t1', 't2']);
    const { caller, seen } = sessionCaller('sess-mission-a');

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
      // Phase E supervision is on for every real team run (worker sets `{}`).
      supervisor: {},
      missionCliSession: { key: 'mission:a' },
    } as never).run();

    expect(run.status).toBe('completed');
    // Every turn of the mission (both tasks and the reviewer) shared the key.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const turn of seen) {
      expect(turn.key).toBe('mission:a');
      expect(turn.budget).toBe(AGENT_PRO_TURN_TOKEN_BUDGET);
    }
    // The first turn had no id; the caller reported one and it was persisted.
    expect(seen[0]!.id).toBeNull();
    expect(run.cli_session_id).toBe('sess-mission-a');
    expect(run.turn_token_budget).toBe(10_000);
    // The mission's own row carried the id; a terminal mission released it.
    const missionId = `mission-${run.run_id}`;
    expect(await store.getCliSessionId(missionId)).toBeNull();
  });

  it('reconnects a resume to the id it was given instead of starting a new conversation', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor(['t1']);
    const { caller, seen } = sessionCaller('sess-resumed');

    await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
      missionCliSession: { key: 'mission:r', id: 'sess-resumed' },
    } as never).run();

    expect(seen[0]!.id).toBe('sess-resumed');
  });

  it('leaves the legacy path on the shared session when no mission scope is given', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor(['t1']);
    const { caller, seen } = sessionCaller('sess-legacy');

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
    for (const turn of seen) {
      expect(turn.key).toBeNull();
      expect(turn.budget).toBeNull();
    }
    expect(run.cli_session_id).toBeNull();
  });
});

describe('mission CLI session release at the terminal state', () => {
  async function runMission(tasks: string[], extra: Record<string, unknown>) {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor(tasks);
    const { caller } = sessionCaller('sess-terminal');
    return new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(plan),
      missionStore: store,
      // Production shape: the worker always enables supervision.
      supervisor: {},
      ...extra,
    } as never).run();
  }

  // Measured live 2026-12-11: a completed mission still had its pane and its
  // `~/.free-pi/bridge-sessions.json` entry afterwards, because only the D1 row
  // was released. The bridge conversation must be given back too.
  it('hands the mission conversation back to the bridge when the mission completes', async () => {
    const released: string[] = [];
    const run = await runMission(['t1'], {
      missionCliSession: { key: 'mission:rel' },
      releaseMissionCliSession: async (key: string) => {
        released.push(key);
      },
    });
    expect(run.status).toBe('completed');
    expect(released).toEqual(['mission:rel']);
  });

  it('never releases a legacy shared session', async () => {
    const released: string[] = [];
    const run = await runMission(['t1'], {
      releaseMissionCliSession: async (key: string) => {
        released.push(key);
      },
    });
    expect(run.status).toBe('completed');
    expect(released).toEqual([]);
  });

  it('completes the mission even when the bridge refuses the release', async () => {
    const run = await runMission(['t1'], {
      missionCliSession: { key: 'mission:rel-fail' },
      releaseMissionCliSession: async () => {
        throw new Error('bridge unavailable');
      },
    });
    expect(run.status).toBe('completed');
  });
});
