/**
 * Phase G1 — Mission read API (GET /v1/missions/:id, /tasks, /events).
 *
 * Everything runs against a real SQLite database (better-sqlite3 behind a
 * D1-shaped adapter) with the real 0001 + 0002 migrations applied, seeded
 * through the same MissionStore the Worker uses. No stubs: the handlers, the
 * store and the SQL are the production ones.
 *
 * Covered: the snapshot is exactly the Phase F rows (and null for documents
 * never written), auth parity with resume, 404 for an unknown mission, keyset
 * pagination for events and tasks, filters, dense ordering after a resume
 * restarts `seq`, and that a read never mutates storage.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MissionStore } from '../src/agent-core/mission-store';
import type { AgentEvent } from '../src/agent-core/events';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';
import type { PlanValidationReport } from '../src/agent-core/plan-validation';
import { handleMissionGet, handleMissionTasks, handleMissionEvents } from '../src/mission-read';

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

const MISSION = 'mission-phase-g';
const RUN_ID = 'run-g-1';

const plan: ExecutionPlan = {
  objective: 'document the rate limiter',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'research_engineer',
      objective: 'research the limiter',
      expected_output: 'findings',
      depends_on: [],
      acceptance_criteria: ['evidence cited'],
    },
    {
      task_id: 't2',
      agent_id: 'documentation_engineer',
      objective: 'write the docs',
      expected_output: 'doc',
      depends_on: ['t1'],
      acceptance_criteria: ['doc exists'],
    },
  ],
};

const brief: MissionBrief = {
  mission_id: MISSION,
  version: 1,
  goal: 'document the rate limiter',
  constraints: ['no new dependency'],
  non_goals: ['rewriting the limiter'],
  success_signals: ['docs merged'],
  created_at: '2026-11-28T00:00:00.000Z',
  expected_outcomes: ['a doc page exists'],
  assumptions: ['the limiter stays at 100 rps'],
  open_questions: [],
};

const specification: Specification = {
  mission_id: MISSION,
  version: 1,
  created_at: '2026-11-28T00:00:01.000Z',
  requirements: [
    {
      id: 'REQ-1',
      statement: 'the doc describes the limiter',
      acceptance_criteria: [{ id: 'REQ-1.AC-1', text: 'doc exists', verification: 'artifact' }],
      source_refs: ['request'],
      priority: 'must',
      goal_ref: 'goal',
    },
  ],
};

const validation: PlanValidationReport = {
  ok: true,
  plan_version: 1,
  checked: 2,
  coverage: { requirements: 1, criteria: 1, covered_criteria: 1 },
  errors: [],
  gaps: [],
} as unknown as PlanValidationReport;

const completedT1: TaskResult = {
  task_id: 't1',
  agent_id: 'research_engineer',
  content: 'stored findings',
  status: 'completed',
  error: null,
  attempts: 1,
  duration_ms: 120,
  execution_status: 'executed',
};

function event(seq: number, type: AgentEvent['type'], extra: Partial<AgentEvent> = {}): AgentEvent {
  return {
    event_id: `evt-${seq}`,
    run_id: RUN_ID,
    seq,
    timestamp: `2026-11-28T00:00:0${seq % 10}.000Z`,
    at: `2026-11-28T00:00:0${seq % 10}.000Z`,
    type,
    task_id: null,
    agent_id: null,
    model_id: null,
    platform: null,
    data: { note: `event ${seq}` },
    ...extra,
  };
}

async function seed(store: MissionStore, opts: { withBrief?: boolean; eventCount?: number; evidenceCount?: number } = {}) {
  await store.startMission({
    mission_id: MISSION,
    run_id: RUN_ID,
    objective: plan.objective,
    lifecycle_status: 'running',
    legacy_status: 'draft',
  });
  if (opts.withBrief !== false) {
    await store.saveDocument(MISSION, 'brief', brief);
    await store.saveDocument(MISSION, 'specification', specification);
  }
  await store.saveDocument(MISSION, 'plan', { plan, validation }, 'accepted plan');
  await store.saveRuntimeState(MISSION, {
    lifecycle_status: 'running',
    run_id: RUN_ID,
    degraded: true,
    degraded_reason: 'specification failed Phase C validation; legacy planning path',
  });
  await store.saveTaskResult(MISSION, 1, completedT1);
  await store.beginAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'research_engineer' });
  await store.finishAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'completed' });
  await store.saveTaskState({
    mission_id: MISSION,
    plan_version: 1,
    task_id: 't2',
    status: 'running',
    agent_id: 'documentation_engineer',
    attempts: 1,
    started_at: '2026-11-28T00:00:00.000Z',
  });
  for (let i = 1; i <= (opts.eventCount ?? 0); i += 1) {
    await store.appendEvent(MISSION, event(i, i === 1 ? 'mission_started' : 'task_started'), 1);
  }
  for (let i = 1; i <= (opts.evidenceCount ?? 0); i += 1) {
    await store.recordEvidence(MISSION, {
      plan_version: 1,
      criterion_id: `REQ-1.AC-${i}`,
      task_id: 't1',
      kind: i % 2 === 0 ? 'tool_execution' : 'artifact',
      tool_id: 'shell',
      tool_call_id: `call-${i}`,
      artifact_path: `reports/${i}.txt`,
      detail: `evidence ${i}`,
    });
  }
}

const env = (db: D1Database) => ({ DB: db, UNIFIED_API_KEY: 'test-key' }) as never;
const get = (path: string) => new Request(`https://worker.test${path}`, { headers: { authorization: 'Bearer test-key' } });

describe('Phase G1 — GET /v1/missions/:id snapshot', () => {
  it('projects exactly the stored Phase F rows, documents and timestamps', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 3, evidenceCount: 2 });

    const res = await handleMissionGet(get(`/v1/missions/${MISSION}`), env(db), MISSION);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;

    expect(body.object).toBe('mission');
    expect(body.mission_id).toBe(MISSION);
    expect(body.objective).toBe(plan.objective);
    // The mission row and the runtime row are reported separately, as stored:
    // the legacy status column keeps what startMission wrote, the runtime row
    // carries the supervised lifecycle.
    expect(body.status).toBe((await store.loadMission(MISSION))!.status);
    expect(body.runtime.lifecycle_status).toBe('running');
    expect(body.runtime.run_id).toBe(RUN_ID);
    expect(body.runtime.degraded).toBe(true);
    expect(body.runtime.degraded_reason).toBe('specification failed Phase C validation; legacy planning path');
    expect(body.current_versions).toEqual({ brief: 1, specification: 1, plan: 1 });
    expect(body.brief.payload).toEqual(brief);
    expect(body.specification.payload).toEqual(specification);
    expect(body.plan.payload).toEqual({ plan, validation });
    expect(body.plan.reason).toBe('accepted plan');

    const rows = await store.getTasks(MISSION, 1);
    const t1 = body.tasks.find((t: any) => t.task_id === 't1');
    const stored1 = rows.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe(stored1.status);
    expect(t1.started_at).toBe(stored1.started_at); // verbatim stored timestamp
    expect(t1.finished_at).toBe(stored1.finished_at);
    expect(t1.result).toEqual(completedT1);
    expect(t1.attempts).toBe(1);
    expect(t1.attempt_details).toHaveLength(1);
    expect(t1.attempt_details[0]).toMatchObject({ task_id: 't1', attempt_no: 1, status: 'completed' });

    const t2 = body.tasks.find((t: any) => t.task_id === 't2');
    expect(t2.status).toBe('running');
    expect(t2.finished_at).toBeNull(); // never written -> null, not "now"
    expect(t2.attempt_details).toEqual([]);

    expect(body.evidence).toHaveLength(2);
    expect(body.evidence[0]).toMatchObject({ criterion_id: 'REQ-1.AC-1', task_id: 't1', plan_version: 1 });
    expect(body.counts).toEqual({ tasks: 2, attempts: 1, evidence: 2, events: 3 });
    // Tasks are in stable task_id order.
    expect(body.tasks.map((t: any) => t.task_id)).toEqual(['t1', 't2']);
  });

  it('returns null for documents and runtime that were never written', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await store.startMission({
      mission_id: MISSION,
      run_id: RUN_ID,
      objective: 'bare mission',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });

    const res = await handleMissionGet(get(`/v1/missions/${MISSION}`), env(db), MISSION);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.brief).toBeNull();
    expect(body.specification).toBeNull();
    expect(body.plan).toBeNull();
    expect(body.tasks).toEqual([]);
    expect(body.evidence).toEqual([]);
    expect(body.counts).toEqual({ tasks: 0, attempts: 0, evidence: 0, events: 0 });
    // startMission writes the runtime row, so it exists and is reported as-is.
    expect(body.runtime.lifecycle_status).toBe('created');
    expect(body.runtime.started_at).toBe((await store.getRuntime(MISSION))!.started_at);
    expect(body.runtime.finished_at).toBeNull(); // never written -> null, not "now"
  });

  it('does not mutate storage: a second read is byte-identical and the row is untouched', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 2 });
    const before = await store.loadMission(MISSION);

    const first = await (await handleMissionGet(get(`/v1/missions/${MISSION}`), env(db), MISSION)).text();
    const second = await (await handleMissionGet(get(`/v1/missions/${MISSION}`), env(db), MISSION)).text();
    expect(second).toBe(first);

    const after = await store.loadMission(MISSION);
    expect(after).toEqual(before);
    expect(await store.countEvents(MISSION)).toBe(2);
  });
});

describe('Phase G1 — auth and access control mirror POST /v1/missions/:id/resume', () => {
  it('rejects a wrong key with 401 before touching storage', async () => {
    const db = freshDb();
    const { default: worker } = await import('../src/worker');
    for (const path of [`/v1/missions/${MISSION}`, `/v1/missions/${MISSION}/tasks`, `/v1/missions/${MISSION}/events`]) {
      const res = await worker.fetch(
        new Request(`https://worker.test${path}`, { headers: { authorization: 'Bearer wrong-key' } }),
        env(db),
      );
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error?: { type?: string } }).error?.type).toBe('authentication_error');
    }
  });

  it('returns 503 when the unified key is not configured', async () => {
    const db = freshDb();
    const { default: worker } = await import('../src/worker');
    const res = await worker.fetch(get(`/v1/missions/${MISSION}`), { DB: db } as never);
    expect(res.status).toBe(503);
  });

  it('serves the mission through the worker with the same key resume accepts', async () => {
    const db = freshDb();
    await seed(new MissionStore(db));
    const { default: worker } = await import('../src/worker');
    for (const path of [`/v1/missions/${MISSION}`, `/v1/missions/${MISSION}/tasks`, `/v1/missions/${MISSION}/events`]) {
      const res = await worker.fetch(get(path), env(db));
      expect(res.status).toBe(200);
    }
    // Method guard: the read routes stay GET-only; POST falls through, not 200.
    const post = await worker.fetch(
      new Request(`https://worker.test/v1/missions/${MISSION}`, { method: 'POST', headers: { authorization: 'Bearer test-key' } }),
      env(db),
    );
    expect(post.status).not.toBe(200);
  });

  it('answers 404 for an unknown mission on every read route', async () => {
    const db = freshDb();
    const e = env(db);
    expect((await handleMissionGet(get('/v1/missions/nope'), e, 'nope')).status).toBe(404);
    expect((await handleMissionTasks(get('/v1/missions/nope/tasks'), e, 'nope')).status).toBe(404);
    expect((await handleMissionEvents(get('/v1/missions/nope/events'), e, 'nope')).status).toBe(404);
    const body = (await (await handleMissionGet(get('/v1/missions/nope'), e, 'nope')).json()) as {
      error?: { type?: string };
    };
    expect(body.error?.type).toBe('not_found_error');
    // A mission that exists but has another mission's id is also a 404, not an empty shell.
    await seed(new MissionStore(db));
    expect((await handleMissionTasks(get('/v1/missions/other/tasks'), e, 'other')).status).toBe(404);
  });
});

describe('Phase G1 — GET /v1/missions/:id/events', () => {
  it('pages the append-only log without gaps or repeats, newest page by cursor', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 5 });
    const e = env(db);

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const qs: string = cursor ? `?limit=2&after=${cursor}` : '?limit=2';
      const res = await handleMissionEvents(get(`/v1/missions/${MISSION}/events${qs}`), e, MISSION);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: { id: number; seq: number }[]; has_more: boolean; next_cursor: string | null };
      seen.push(...body.data.map((d) => d.id));
      if (!body.has_more) {
        expect(body.next_cursor).toBeNull();
        break;
      }
      expect(body.data).toHaveLength(2);
      expect(body.next_cursor).toBe(String(body.data[body.data.length - 1]!.id));
      cursor = body.next_cursor;
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(5);
  });

  it('reports the stored per-run seq and the stored payload data, never a reconstruction', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 2 });
    const body = (await (await handleMissionEvents(get(`/v1/missions/${MISSION}/events`), env(db), MISSION)).json()) as {
      data: Record<string, any>[];
    };
    const first = body.data[0]!;
    const stored = (await store.loadMission(MISSION)) && first;
    expect(stored).toBeTruthy();
    expect(first.event_id).toBe('evt-1');
    expect(first.run_id).toBe(RUN_ID);
    expect(first.seq).toBe(1);
    expect(first.type).toBe('mission_started');
    expect(first.plan_version).toBe(1);
    expect(first.timestamp).toBe('2026-11-28T00:00:01.000Z');
    expect(first.data).toEqual({ note: 'event 1' });
  });

  it('keeps storage order dense across a resumed run whose seq restarts at 1', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 2 });
    // A resumed mission is a new run: its seq restarts, the log order must not.
    await store.appendEvent(
      MISSION,
      { ...event(1, 'recovery_started'), event_id: 'evt-run2-1', run_id: 'run-g-2' },
      1,
    );

    const body = (await (await handleMissionEvents(get(`/v1/missions/${MISSION}/events`), env(db), MISSION)).json()) as {
      data: { seq: number; run_id: string }[];
    };
    expect(body.data.map((d) => d.run_id)).toEqual([RUN_ID, RUN_ID, 'run-g-2']);
    expect(body.data.map((d) => d.seq)).toEqual([1, 2, 1]);
    // Cursor on id still walks the whole log: rows with a lower seq are not skipped.
    const page2 = (await (
      await handleMissionEvents(get(`/v1/missions/${MISSION}/events?limit=2&after=${'1'}`), env(db), MISSION)
    ).json()) as { data: { run_id: string }[]; has_more: boolean };
    expect(page2.data.map((d) => d.run_id)).toEqual([RUN_ID, 'run-g-2']);
    expect(page2.has_more).toBe(false);
  });

  it('filters by type and task_id and rejects an out-of-range limit or bad cursor', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store, { eventCount: 4 });
    await store.appendEvent(MISSION, event(9, 'task_progress', { task_id: 't1' }), 1);
    const e = env(db);

    const byType = (await (
      await handleMissionEvents(get(`/v1/missions/${MISSION}/events?type=task_started`), e, MISSION)
    ).json()) as { data: unknown[] };
    expect(byType.data).toHaveLength(3);

    const byTask = (await (await handleMissionEvents(get(`/v1/missions/${MISSION}/events?task_id=t1`), e, MISSION)).json()) as {
      data: { task_id: string }[];
    };
    expect(byTask.data).toHaveLength(1);
    expect(byTask.data[0]!.task_id).toBe('t1');

    for (const qs of ['?limit=0', '?limit=501', '?limit=abc', '?after=-1', '?after=x']) {
      const res = await handleMissionEvents(get(`/v1/missions/${MISSION}/events${qs}`), e, MISSION);
      expect(res.status, qs).toBe(400);
      expect(((await res.json()) as { error?: { type?: string } }).error?.type).toBe('invalid_request_error');
    }
  });
});

describe('Phase G1 — GET /v1/missions/:id/tasks', () => {
  it('pages tasks by task_id with their stored attempts', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store);
    const e = env(db);

    const first = (await (await handleMissionTasks(get(`/v1/missions/${MISSION}/tasks?limit=1`), e, MISSION)).json()) as {
      plan_version: number;
      data: { task_id: string; attempt_details: unknown[] }[];
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(first.plan_version).toBe(1);
    expect(first.data.map((t) => t.task_id)).toEqual(['t1']);
    expect(first.data[0]!.attempt_details).toHaveLength(1);
    expect(first.has_more).toBe(true);
    expect(first.next_cursor).toBe('t1');

    const second = (await (
      await handleMissionTasks(get(`/v1/missions/${MISSION}/tasks?limit=1&after=t1`), e, MISSION)
    ).json()) as { data: { task_id: string; attempt_details: unknown[] }[]; has_more: boolean; next_cursor: string | null };
    expect(second.data.map((t) => t.task_id)).toEqual(['t2']);
    expect(second.data[0]!.attempt_details).toEqual([]);
    expect(second.has_more).toBe(false);
    expect(second.next_cursor).toBeNull();
  });

  it('honours plan_version and answers an empty page for a version with no rows', async () => {
    const db = freshDb();
    await seed(new MissionStore(db));
    const e = env(db);

    const v1 = (await (await handleMissionTasks(get(`/v1/missions/${MISSION}/tasks?plan_version=1`), e, MISSION)).json()) as {
      data: unknown[];
      plan_version: number;
    };
    expect(v1.plan_version).toBe(1);
    expect(v1.data).toHaveLength(2);

    const v2 = (await (await handleMissionTasks(get(`/v1/missions/${MISSION}/tasks?plan_version=2`), e, MISSION)).json()) as {
      data: unknown[];
      plan_version: number;
      has_more: boolean;
    };
    expect(v2.plan_version).toBe(2);
    expect(v2.data).toEqual([]);
    expect(v2.has_more).toBe(false);

    for (const qs of ['?plan_version=-1', '?limit=0', '?limit=999']) {
      const res = await handleMissionTasks(get(`/v1/missions/${MISSION}/tasks${qs}`), e, MISSION);
      expect(res.status, qs).toBe(400);
    }
  });
});

describe('Phase G1 — worker wiring keeps the existing surfaces intact', () => {
  it('leaves POST /v1/missions/:id/resume and the run route untouched', async () => {
    const db = freshDb();
    const store = new MissionStore(db);
    await seed(store);
    const { default: worker } = await import('../src/worker');

    // Resume still recognises the mission and its lifecycle (not a 404/405 from the new routes).
    const resume = await worker.fetch(
      new Request(`https://worker.test/v1/missions/${MISSION}/resume`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
        body: '{}',
      }),
      env(db),
    );
    expect([200, 409]).toContain(resume.status);

    // An unrelated path is still not routed by the mission block.
    const unknown = await worker.fetch(
      new Request('https://worker.test/v1/missions', { headers: { authorization: 'Bearer test-key' } }),
      env(db),
    );
    expect(unknown.status).not.toBe(200);
  });
});
