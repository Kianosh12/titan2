/**
 * Agent Pro — the Resume read path at STORE level (migration 0016).
 *
 * Scope, stated plainly: this is store-level evidence, NOT end to end. It runs
 * the two reads a resume is composed from, against the real MissionStore on a
 * real SQLite database:
 *
 *   prepareResume(missionId)            → the stored plan/results a resume replays
 *   getCliSessionId(resume.mission_id)  → the CLI conversation it reconnects to
 *
 * The second call is the one the orchestrator makes for a resumed mission
 * (team-orchestrator.ts:1326) and the one the mission read exposes as
 * `cli_session_id` (mission-read.ts:241). What is proven here is the store's
 * half: the row is mission-scoped, a resume of A never reads B's row, and a
 * missing/invalid lookup reads as null instead of borrowing a neighbour's id.
 *
 * What is NOT proven here: the HTTP resume route, the pause→resume lifecycle,
 * or the bridge reconnecting to the conversation. That stays end-to-end
 * NOT VERIFIED.
 *
 * The persisted column is `mission_cli_sessions.cli_session_id`; this schema has
 * no `claude_session_id` column, so no assertion here names one.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';

const migration = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');

const MIGRATIONS = [
  '0001_missions.sql',
  '0002_mission_recovery.sql',
  '0003_mission_tool_budget.sql',
  '0016_mission_cli_sessions.sql',
  '0017_mission_budget_ledger.sql',
];

const A = 'msn_resume_store_a';
const RUN_A = 'run_resume_store_a';
const B = 'msn_resume_store_b';
const RUN_B = 'run_resume_store_b';
const C = 'msn_resume_store_c';
const RUN_C = 'run_resume_store_c';

/** Real-looking CLI conversation ids: opaque, and different per mission. */
const SESSION_A = 'cli-6f7c1d2e-4a5b-4c8d-9e0f-a1b2c3d4e5f6';
const SESSION_B = 'cli-9a0b8c7d-1e2f-4a3b-8c9d-0e1f2a3b4c5d';

function planFor(objective: string, taskId: string): ExecutionPlan {
  return {
    objective,
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [
      {
        task_id: taskId,
        agent_id: 'documentation_engineer',
        objective: `draft ${taskId}`,
        expected_output: 'notes',
        depends_on: [],
        acceptance_criteria: ['notes exist'],
      },
    ],
  };
}

function completedFor(taskId: string): TaskResult {
  return {
    task_id: taskId,
    agent_id: 'documentation_engineer',
    content: `done ${taskId}`,
    status: 'completed',
    error: null,
    attempts: 1,
    duration_ms: 120,
    execution_status: 'executed',
  };
}

/** D1-shaped adapter over better-sqlite3 (prepare/bind/first/run/all). */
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
  for (const name of MIGRATIONS) db.exec(migration(name));
  return { db, env: d1(db) };
}

/** A mission as a resume finds it: runtime row, stored plan, one completed task. */
async function seedMission(
  store: MissionStore,
  input: { missionId: string; runId: string; objective: string; taskId: string },
): Promise<void> {
  await store.startMission({
    mission_id: input.missionId,
    run_id: input.runId,
    objective: input.objective,
    lifecycle_status: 'running',
    legacy_status: 'running',
  });
  await store.saveDocument(input.missionId, 'plan', { plan: planFor(input.objective, input.taskId) });
  await store.saveRuntimeState(input.missionId, { lifecycle_status: 'running', run_id: input.runId });
  await store.saveTaskResult(input.missionId, 1, completedFor(input.taskId));
}

/** The store-level half of a resume read: stored snapshot, then its session. */
async function resumeRead(store: MissionStore, missionId: string) {
  const resumed = await store.prepareResume(missionId);
  const session = resumed ? await store.getCliSessionId(resumed.mission_id) : null;
  return { resumed, session };
}

describe('Agent Pro — resume read path at store level', () => {
  it('restores the resumed mission’s own stored session, never another mission’s', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedMission(store, { missionId: A, runId: RUN_A, objective: 'release notes', taskId: 't-a' });
    await seedMission(store, { missionId: B, runId: RUN_B, objective: 'API reference', taskId: 't-b' });
    await store.saveCliSessionId(A, SESSION_A);
    await store.saveCliSessionId(B, SESSION_B);

    const a = await resumeRead(store, A);
    expect(a.resumed).not.toBeNull();
    expect(a.resumed!.mission_id).toBe(A);
    expect(a.resumed!.objective).toBe('release notes');
    expect(a.resumed!.plan.tasks.map((t) => t.task_id)).toEqual(['t-a']);
    expect(a.resumed!.results.map((r) => r.task_id)).toEqual(['t-a']);
    expect(a.session).toBe(SESSION_A);
    expect(a.session).not.toBe(SESSION_B);

    // A later write on B — the shape of an interleaved second mission — changes
    // nothing about what a resume of A reads.
    await store.saveCliSessionId(B, `${SESSION_B}-next`);
    await store.saveCliSessionId(A, SESSION_A);
    expect((await resumeRead(store, A)).session).toBe(SESSION_A);
    expect((await resumeRead(store, B)).session).toBe(`${SESSION_B}-next`);

    const map = await store.listCliSessionIds();
    expect(map.size).toBe(2);
    expect(map.get(A)).toBe(SESSION_A);
    expect(map.get(B)).toBe(`${SESSION_B}-next`);
  });

  it('keeps a resume of the same mission on the same session across repeated reads', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedMission(store, { missionId: A, runId: RUN_A, objective: 'release notes', taskId: 't-a' });
    await store.saveCliSessionId(A, SESSION_A);

    const first = await resumeRead(store, A);
    const second = await resumeRead(store, A);
    expect(first.session).toBe(SESSION_A);
    expect(second.session).toBe(SESSION_A);
    expect(second.resumed!.plan_version).toBe(first.resumed!.plan_version);
    expect(second.resumed!.results.map((r) => r.task_id)).toEqual(['t-a']);
  });

  it('reads a mission with no stored session as null instead of borrowing one', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedMission(store, { missionId: A, runId: RUN_A, objective: 'release notes', taskId: 't-a' });
    await seedMission(store, { missionId: C, runId: RUN_C, objective: 'changelog', taskId: 't-c' });
    await store.saveCliSessionId(A, SESSION_A);

    const c = await resumeRead(store, C);
    expect(c.resumed).not.toBeNull();
    expect(c.resumed!.mission_id).toBe(C);
    expect(c.session).toBeNull();
    // The only session in the database belongs to A and stayed there.
    expect(await store.listCliSessionIds()).toEqual(new Map([[A, SESSION_A]]));
  });

  it('treats an unknown mission id, a malformed id and the bridge key form as no session', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedMission(store, { missionId: A, runId: RUN_A, objective: 'release notes', taskId: 't-a' });
    await store.saveCliSessionId(A, SESSION_A);

    // Unknown mission: no resume snapshot exists to replay.
    expect(await store.prepareResume('msn_never_stored')).toBeNull();
    expect(await store.loadMission('msn_never_stored')).toBeNull();
    expect(await resumeRead(store, 'msn_never_stored')).toEqual({ resumed: null, session: null });

    // Invalid identifiers: empty, padded, case-variant, and the session key the
    // bridge uses (`mission:<id>`) is not a mission id.
    for (const bad of ['', ` ${A}`, `${A} `, A.toUpperCase(), `mission:${A}`]) {
      expect(await store.getCliSessionId(bad)).toBeNull();
      expect(await store.prepareResume(bad)).toBeNull();
    }

    // None of those lookups changed the real row.
    expect(await store.getCliSessionId(A)).toBe(SESSION_A);
  });

  it('releasing a terminal mission forgets only its own session', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedMission(store, { missionId: A, runId: RUN_A, objective: 'release notes', taskId: 't-a' });
    await seedMission(store, { missionId: B, runId: RUN_B, objective: 'API reference', taskId: 't-b' });
    await store.saveCliSessionId(A, SESSION_A);
    await store.saveCliSessionId(B, SESSION_B);

    await store.releaseCliSession(A);
    expect(await store.getCliSessionId(A)).toBeNull();
    expect(await store.getCliSessionId(B)).toBe(SESSION_B);
    expect(await store.listCliSessionIds()).toEqual(new Map([[B, SESSION_B]]));
  });
});
