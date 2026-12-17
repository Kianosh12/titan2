/**
 * Agent Pro event provenance — `task_id` survives the SSE envelope.
 *
 * The engine (`MissionSupervisor`/`TeamOrchestrator`) attributes task events
 * on the event envelope, never inside `data`. The runner used to read only
 * `data.task_id`, so every artifact and every task verification lost its task
 * and the event log could not say which task produced what.
 *
 * The handler, runner, translation and SQL are production code; storage is a
 * real SQLite database behind a D1-shaped adapter with the real 0008
 * migration, and `deps.launch` is the Worker's own seam.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';

const migration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  // The Agent Pro launch gate fails closed without the durable budget ledger,
  // so the fixture applies the migration the production schema has.
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href),
    'utf8',
  ),
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href),
    'utf8',
  ),
].join('\n');

function d1(db: Database.Database): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const execute = () => db.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: execute().changes } }),
      all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      _execute: () => ({ success: true, meta: { changes: execute().changes } }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

function freshDb(): { db: D1Database; store: NeuromeshStore } {
  const sqlite = new Database(':memory:');
  sqlite.exec(migration);
  const db = d1(sqlite);
  return { db, store: new NeuromeshStore(db) };
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

interface FrameFixture {
  type: string;
  data: Record<string, unknown>;
  run_id?: string;
  task_id?: string;
}

function sse(...frames: FrameFixture[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function deps(launch: NeuromeshDeps['launch'], pending: Promise<unknown>[] = []): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
}

function createRequest(objective: string): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective, mode: 'pro', acceptance_criteria: ['the probe answer is returned'] }),
  });
}

/** Create the mission through the API and let the runner consume every frame. */
async function run(stream: FrameFixture[]): Promise<{ store: NeuromeshStore; missionId: string }> {
  const { db, store } = freshDb();
  const pending: Promise<unknown>[] = [];
  const api = deps(() => Promise.resolve(sse(...stream)), pending);
  const created = await handleNeuromesh(createRequest('provenance probe'), db, api);
  expect(created.status).toBe(202);
  const body = (await created.json()) as { mission: { id: string } };
  await Promise.all(pending);
  return { store, missionId: body.mission.id };
}

const finalFrame = (taskIds: string[] = ['t1', 't2']): FrameFixture => ({
  type: 'run_final',
  run_id: 'run-provenance',
  data: {
    result: {
      run_id: 'run-provenance',
      status: 'completed',
      plan: { objective: 'provenance probe', mode: 'single_agent', direct_response: null, tasks: [] },
      task_results: taskIds.map((task_id) => ({ task_id, status: 'completed' })),
      review: { verdict: 'approved', reasons: [], review_received: true },
      mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
    },
  },
});

describe('NeuroMesh event provenance', () => {
  it('carries an envelope-only task id into artifact and evidence rows', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      // The supervisor's shape: attribution on the envelope, not in `data`.
      { type: 'task_completed', task_id: 't1', data: { status: 'completed' } },
      { type: 'verification_completed', task_id: 't1', data: { ok: true, status: 'verified' } },
      finalFrame(['t1']),
    ]);

    const events = await store.events(missionId, 0, 200);
    const artifact = events.find((event) => event.kind === 'artifact.produced');
    expect(artifact?.payload).toMatchObject({ task_id: 't1', attribution: 'envelope' });

    const verification = events.find((event) => event.kind === 'verification.completed');
    expect(verification?.payload).toMatchObject({
      task_id: 't1',
      level: 'task',
      attribution: 'envelope',
      status: 'passed',
    });

    const evidence = await store.evidence(missionId);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ task_id: 't1' });
  });

  it('accepts a payload-only task id from an older producer, marked as payload', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      { type: 'task_completed', data: { task_id: 't2', status: 'completed' } },
      { type: 'verification_completed', data: { task_id: 't2', ok: true, status: 'verified' } },
      finalFrame(['t2']),
    ]);

    const events = await store.events(missionId, 0, 200);
    expect(events.find((event) => event.kind === 'artifact.produced')?.payload).toMatchObject({
      task_id: 't2',
      attribution: 'payload',
    });
    const verification = events.find((event) => event.kind === 'verification.completed');
    expect(verification?.payload).toMatchObject({ task_id: 't2', level: 'task', attribution: 'payload' });
    expect((await store.evidence(missionId)).map((row) => row.task_id)).toEqual(['t2']);
  });

  it('leaves an event with no id explicitly unattributed and never borrows a neighbour', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      { type: 'task_completed', task_id: 't1', data: { status: 'completed' } },
      // No envelope id, no payload id: it belongs to no task, even though the
      // frame before it named t1.
      { type: 'task_completed', data: { status: 'completed' } },
      finalFrame(),
    ]);

    const artifacts = (await store.events(missionId, 0, 200)).filter(
      (event) => event.kind === 'artifact.produced',
    );
    expect(artifacts).toHaveLength(2);
    expect(artifacts[0]?.payload).toMatchObject({ task_id: 't1', attribution: 'envelope' });
    expect(artifacts[1]?.payload).toMatchObject({ task_id: null, attribution: 'unattributed' });
  });

  it('retains mission-level verification without fabricating a task id', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      { type: 'verification_completed', task_id: 't1', data: { ok: true, status: 'verified' } },
      {
        type: 'verification_completed',
        data: { ok: false, status: 'failed', reasons: ['t9 produced no artifact'] },
      },
      finalFrame(['t1']),
    ]);

    const verification = (await store.events(missionId, 0, 200)).filter(
      (event) => event.kind === 'verification.completed',
    );
    expect(verification).toHaveLength(2);
    expect(verification[1]?.payload).toMatchObject({
      task_id: null,
      level: 'mission',
      attribution: 'unattributed',
      status: 'failed',
    });
    // Only the task-level verification is evidence; the mission-level one is
    // not written under an invented task id.
    expect((await store.evidence(missionId)).map((row) => row.task_id)).toEqual(['t1']);
  });

  it('lets the envelope id win over a conflicting payload id and keeps the payload value visible', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      // A payload that names a different task never overrides the envelope.
      { type: 'task_completed', task_id: 't1', data: { task_id: 't2', status: 'completed' } },
      finalFrame(['t1']),
    ]);

    const artifact = (await store.events(missionId, 0, 200)).find(
      (event) => event.kind === 'artifact.produced',
    );
    expect(artifact?.payload).toMatchObject({
      task_id: 't1',
      attribution: 'envelope',
      payload_task_id: 't2',
    });
  });

  it('attributes artifacts to the task the envelope names, not the event kind alone', async () => {
    const { store, missionId } = await run([
      { type: 'run_started', run_id: 'run-provenance', data: { run_id: 'run-provenance' } },
      { type: 'task_completed', task_id: 't2', data: { status: 'completed' } },
      { type: 'task_completed', task_id: 't1', data: { status: 'completed' } },
      finalFrame(),
    ]);

    const artifacts = (await store.events(missionId, 0, 200)).filter(
      (event) => event.kind === 'artifact.produced',
    );
    expect(artifacts.map((event) => event.payload.task_id)).toEqual(['t2', 't1']);
  });
});
