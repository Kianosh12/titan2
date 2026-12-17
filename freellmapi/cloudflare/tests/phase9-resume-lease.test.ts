/**
 * Phase 9 closure — resume lease lifecycle on POST /v1/missions/:id/resume.
 *
 * The handler claims a fenced lease before it touches the stored mission. The
 * regression these tests pin: a failure after the claim (prepareResume throws,
 * no stored plan, a later run failure) used to leave the lease `claimed`, so
 * every retry got 409 "holds its lease" until the 10-minute TTL. Each test
 * drives the real handler over a real SQLite database and then reads the lease
 * row back, so "released" is the persisted state, not a mock call count.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
// The resume handler fails closed without the durable budget ledger, so the
// fixture carries the applied migration the production schema has.
const migration17 = readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8');

const MISSION = 'mission-phase9-lease';
const RUN_ID = 'run-phase9-lease';

const plan: ExecutionPlan = {
  objective: 'write the release notes',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'documentation_engineer',
      objective: 'draft the notes',
      expected_output: 'notes',
      depends_on: [],
      acceptance_criteria: ['notes exist'],
    },
  ],
};

const completedT1: TaskResult = {
  task_id: 't1',
  agent_id: 'documentation_engineer',
  content: 'draft',
  status: 'completed',
  error: null,
  attempts: 1,
  duration_ms: 90,
  execution_status: 'executed',
};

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
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  db.exec(migration17);
  return { db, env: d1(db) };
}

/** Runs the handler's queries, but fails the `SELECT * FROM missions` that
 *  prepareResume issues right after the lease is claimed. */
function failingAtPrepare(env: D1Database): D1Database {
  return {
    prepare(sql: string) {
      if (/select \* from missions where mission_id/i.test(sql)) {
        throw new Error('D1_ERROR: simulated storage failure');
      }
      return (env as unknown as { prepare: (s: string) => unknown }).prepare(sql);
    },
  } as unknown as D1Database;
}

const resumeRequest = () =>
  new Request(`https://worker.test/v1/missions/${MISSION}/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });

async function seedMission(store: MissionStore, opts: { withPlan?: boolean } = {}) {
  const withPlan = opts.withPlan ?? true;
  await store.startMission({
    mission_id: MISSION,
    run_id: RUN_ID,
    objective: plan.objective,
    lifecycle_status: 'running',
    legacy_status: 'running',
  });
  if (withPlan) await store.saveDocument(MISSION, 'plan', { plan });
  await store.saveRuntimeState(MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
  if (withPlan) {
    await store.saveTaskResult(MISSION, 1, completedT1);
    await store.beginAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'documentation_engineer' });
    await store.finishAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'completed' });
  }
}

function leaseRow(db: Database.Database) {
  return db
    .prepare('SELECT lease_id, status, attempt_count, released_at FROM mission_resume_leases WHERE mission_id = ?')
    .get(MISSION) as { lease_id: string; status: string; attempt_count: number; released_at: string | null } | undefined;
}

describe('Phase 9 — resume lease release', () => {
  it('prepareResume succeeds on a stored plan and reports no unknown task', async () => {
    const { env } = freshDb();
    await seedMission(new MissionStore(env));
    const data = await new MissionStore(env).prepareResume(MISSION);
    expect(data?.plan.tasks.map((t) => t.task_id)).toEqual(['t1']);
    expect(data?.results.map((r) => r.task_id)).toEqual(['t1']);
    expect(data?.unknown_task_ids).toEqual([]);
  });

  it('an exception in prepareResume releases the lease and an immediate retry is accepted', async () => {
    const { db, env } = freshDb();
    await seedMission(new MissionStore(env));
    const { handleMissionResume } = await import('../src/worker');

    await expect(handleMissionResume(resumeRequest(), { DB: failingAtPrepare(env) } as never, MISSION)).rejects.toThrow(
      /simulated storage failure/,
    );

    const afterFailure = leaseRow(db);
    expect(afterFailure?.status).toBe('failed');
    expect(afterFailure?.released_at).not.toBeNull();

    // The proof the bug is gone: the next claim is accepted, not 'busy'.
    const retry = await new MissionStore(env).claimResume(MISSION, 'retry-lease');
    expect(retry.status).toBe('claimed');
    expect(leaseRow(db)?.lease_id).toBe('retry-lease');
  }, 60_000);

  it('the no-stored-plan early return releases the lease too', async () => {
    const { db, env } = freshDb();
    await seedMission(new MissionStore(env), { withPlan: false });
    const { handleMissionResume } = await import('../src/worker');

    const res = await handleMissionResume(resumeRequest(), { DB: env } as never, MISSION);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error?: { type?: string } }).error?.type).toBe('conflict_error');
    expect(leaseRow(db)?.status).toBe('failed');

    const retry = await new MissionStore(env).claimResume(MISSION, 'retry-after-early-return');
    expect(retry.status).toBe('claimed');
  });

  it('a lease held by another request is refused and never released by this handler', async () => {
    const { db, env } = freshDb();
    await seedMission(new MissionStore(env));
    const store = new MissionStore(env);
    expect((await store.claimResume(MISSION, 'other-worker')).status).toBe('claimed');

    const { handleMissionResume } = await import('../src/worker');
    const busy = await handleMissionResume(resumeRequest(), { DB: env } as never, MISSION);
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { reason: string }).reason).toMatch(/holds its lease/);

    const row = leaseRow(db);
    expect(row?.lease_id).toBe('other-worker');
    expect(row?.status).toBe('claimed');
    expect(row?.released_at).toBeNull();
  });

  it('a second resume of a finished mission is refused without re-executing or re-leasing', async () => {
    const { db, env } = freshDb();
    await seedMission(new MissionStore(env));
    const store = new MissionStore(env);
    expect((await store.claimResume(MISSION, 'first')).status).toBe('claimed');
    await store.completeResume(MISSION, 'first', 'completed');
    await store.saveRuntimeState(MISSION, { lifecycle_status: 'completed', run_id: RUN_ID });

    const { handleMissionResume } = await import('../src/worker');
    const again = await handleMissionResume(resumeRequest(), { DB: env } as never, MISSION);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { reason: string }).reason).toMatch(/already finished/);
    expect(leaseRow(db)?.attempt_count).toBe(1);
  });

  it('double release is idempotent and a foreign lease id cannot close the active lease', async () => {
    const { db, env } = freshDb();
    await seedMission(new MissionStore(env));
    const store = new MissionStore(env);
    expect((await store.claimResume(MISSION, 'lease-a')).status).toBe('claimed');

    await store.completeResume(MISSION, 'lease-b', 'failed');
    expect(leaseRow(db)?.status).toBe('claimed');

    await store.completeResume(MISSION, 'lease-a', 'running');
    const first = leaseRow(db);
    expect(first?.status).toBe('completed');
    expect(first?.released_at).not.toBeNull();

    await store.completeResume(MISSION, 'lease-a', 'failed');
    const second = leaseRow(db);
    expect(second?.released_at).toBe(first?.released_at);
    expect(second?.attempt_count).toBe(first?.attempt_count);
  });
});
