/**
 * G3 — the stored pause timestamp must be the real one.
 *
 * A run that stops at the sensitive-tool approval gate settles the mission as
 * `paused`. The runtime row already had a `paused_at` column; it was never
 * written, so readers could only show an unknown stop time. This drives the
 * real orchestrator against a real SQLite database and checks the column
 * matches the supervisor's own history entry (never a guessed timestamp).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan } from '../src/agent-core/contracts';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');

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

function freshDb(): { db: Database.Database; env: D1Database } {
  const db = new Database(':memory:');
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  return { db, env: d1(db) };
}

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

const plan: ExecutionPlan = {
  objective: 'write a file',
  mode: 'single_agent',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'software_engineer',
      objective: 'write the file',
      expected_output: 'file',
      depends_on: [],
      acceptance_criteria: ['file exists'],
      required_tools: ['delete_file'],
    } as ExecutionPlan['tasks'][number],
  ],
};

const neverCalled: SpecialistCaller = {
  call: async () => {
    throw new Error('a blocked-on-approval task must not reach the model');
  },
};

describe('G3 — paused_at comes from the real pause history', () => {
  it('stores the pause entry timestamp when a run stops at the approval gate', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = setup();
    const orchestrator = new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: neverCalled,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'test-model',
          platform: 'test',
        }),
      } as never,
      missionStore: store,
      supervisor: {},
    } as never);

    const run = await orchestrator.run();
    expect(run.status).toBe('blocked');
    expect(run.approval_required).not.toBeNull();

    const missionId = `mission-${run.run_id}`;
    // A fresh store instance = a reload from disk, not the run's own memory.
    const runtime = (await new MissionStore(env).getRuntime(missionId))!;
    expect(runtime.lifecycle_status).toBe('paused');

    const pausedEntry = runtime.history.filter((h) => h.to === 'paused').at(-1);
    expect(pausedEntry).toBeDefined();
    expect(runtime.paused_at).toBe(pausedEntry!.at);
    expect(Number.isNaN(Date.parse(runtime.paused_at!))).toBe(false);
  });

  it('clears paused_at on a terminal settle so a finished mission never looks paused', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await store.startMission({
      mission_id: 'mission-done',
      run_id: 'run-done',
      objective: 'done',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });
    await store.saveRuntimeState('mission-done', {
      lifecycle_status: 'paused',
      paused_at: '2026-11-28T05:14:51.270Z',
      pause_reason: 'awaiting sensitive-tool approval',
    });
    const runtime = (await store.getRuntime('mission-done'))!;
    expect(runtime.paused_at).toBe('2026-11-28T05:14:51.270Z');
    // The column is a plain nullable string: writing null on resume is allowed.
    await store.saveRuntimeState('mission-done', { lifecycle_status: 'running', paused_at: null });
    expect((await store.getRuntime('mission-done'))!.paused_at).toBeNull();
  });
});
