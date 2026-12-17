/**
 * Agent Pro mission stream — `GET /v1/neuromesh/missions/:id/stream`.
 *
 * The handler, the store and the SQL are the production ones; storage is a real
 * SQLite database behind a D1-shaped adapter with the real 0008 migration. The
 * team-run entry point (`deps.launch`) is the Worker's own seam, so every frame
 * the runner mirrors comes out of the production `runMission` translation, not
 * a fixture standing in for it.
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
    // The store writes status and its event row as one batch.
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

function freshDb(): { db: D1Database; store: NeuromeshStore; sqlite: Database.Database } {
  const sqlite = new Database(':memory:');
  sqlite.exec(migration);
  const db = d1(sqlite);
  return { db, store: new NeuromeshStore(db), sqlite };
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function deps(
  launch: NeuromeshDeps['launch'],
  pending: Promise<unknown>[] = [],
): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
}

function sse(...frames: { type: string; data: Record<string, unknown> }[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const completedFinal = () => sse(
  { type: 'run_started', data: { run_id: 'run-stream-1' } },
  {
    type: 'planning_completed',
    data: { plan: { objective: 'probe', tasks: [] }, tasks: [{ task_id: 't1', status: 'planned' }] },
  },
  { type: 'task_completed', data: { task_id: 't1', status: 'completed', artifact: 'pong' } },
  { type: 'verification_completed', data: { task_id: 't1', status: 'verified', evidence: { ok: true } } },
  {
    type: 'run_final',
    data: {
      result: {
        run_id: 'run-stream-1',
        status: 'completed',
        plan: { objective: 'probe', mode: 'single_agent', direct_response: null, tasks: [] },
        task_results: [{ task_id: 't1', status: 'completed' }],
        review: { verdict: 'approved', reasons: [], review_received: true },
        mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      },
    },
  },
);

const failedFinal = () => sse(
  { type: 'run_started', data: { run_id: 'run-stream-2' } },
  { type: 'run_failed', data: { error: 'provider refused the run' } },
);

interface Collected {
  /** Data frames in arrival order. */
  events: { seq: number; kind: string; payload: Record<string, unknown> }[];
  comments: number;
  closed: boolean;
}

function parseData(text: string): { seq: number; kind: string; payload: Record<string, unknown> } | null {
  try {
    const parsed = JSON.parse(text) as { seq?: unknown; kind?: unknown; payload?: unknown };
    if (typeof parsed.seq !== 'number' || typeof parsed.kind !== 'string') return null;
    return { seq: parsed.seq, kind: parsed.kind, payload: (parsed.payload as Record<string, unknown>) ?? {} };
  } catch {
    return null;
  }
}

/** Read an SSE response for `ms`, then cancel it. `closed` means the host ended it. */
async function collect(response: Response, ms: number): Promise<Collected> {
  const out: Collected = { events: [], comments: 0, closed: false };
  if (!response.body) return out;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
    ]);
    if (chunk === null) break;
    if (chunk.done) {
      out.closed = true;
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      if (block.trimStart().startsWith(':')) {
        out.comments += 1;
        continue;
      }
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('');
      const event = data ? parseData(data) : null;
      if (event) out.events.push(event);
    }
  }
  if (!out.closed) await reader.cancel().catch(() => undefined);
  return out;
}

function streamRequest(missionId: string, after = 0): Request {
  return new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/stream?after=${after}`, {
    method: 'GET',
    headers: { accept: 'text/event-stream' },
  });
}

function createRequest(objective: string): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective, mode: 'pro', acceptance_criteria: ['the probe answer is returned'] }),
  });
}

async function seedMission(store: NeuromeshStore, id: string): Promise<void> {
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro',
      objective: 'seeded mission',
      outcomes: [],
      acceptance_criteria: ['a real answer'],
      constraints: [],
      domains: [],
      model_route: 'freepi:particle',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    '2026-12-09T00:00:00.000Z',
  );
}

describe('Agent Pro mission stream', () => {
  it('create → 202 → the created mission streams its real execution events', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const api = deps(() => Promise.resolve(completedFinal()), pending);

    const created = await handleNeuromesh(createRequest('probe the stream'), db, api);
    expect(created.status).toBe(202);
    const body = (await created.json()) as { mission: { id: string; status: string } };
    expect(body.mission.id).toMatch(/^msn_/);
    expect(body.mission.status).toBe('queued');
    await Promise.all(pending);

    const response = await handleNeuromesh(streamRequest(body.mission.id), db, api);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');

    const collected = await collect(response, 2_500);
    const kinds = collected.events.map((event) => event.kind);
    expect(kinds[0]).toBe('mission_created');
    expect(kinds).toContain('mission.running');
    expect(kinds).toContain('plan.committed');
    expect(kinds).toContain('artifact.produced');
    expect(kinds).toContain('mission_completed');
    expect(collected.events.map((event) => event.seq)).toEqual(
      [...collected.events.map((event) => event.seq)].sort((a, b) => a - b),
    );
    expect((await store.get(body.mission.id))?.status).toBe('completed');
  });

  it('an existing mission streams the events the host persisted, in order', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_existing');
    await store.appendEvent('msn_existing', 'mission.running', { run_id: 'run-e' }, '2026-12-09T00:00:01.000Z');
    await store.appendEvent('msn_existing', 'plan.committed', { plan: { tasks: [] } }, '2026-12-09T00:00:02.000Z');
    await store.appendEvent('msn_existing', 'artifact.produced', { task_id: 't1' }, '2026-12-09T00:00:03.000Z');

    const response = await handleNeuromesh(streamRequest('msn_existing'), db, deps(() => Promise.reject(new Error('not launched'))));
    const collected = await collect(response, 1_200);
    expect(collected.events.map((event) => [event.seq, event.kind])).toEqual([
      [1, 'mission.running'],
      [2, 'plan.committed'],
      [3, 'artifact.produced'],
    ]);
    expect(collected.events[2]?.payload).toMatchObject({ task_id: 't1' });
  });

  it('an unknown mission is a meaningful JSON 404, not an empty stream', async () => {
    const { db } = freshDb();
    const response = await handleNeuromesh(streamRequest('msn_missing'), db, deps(() => Promise.reject(new Error('not launched'))));
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toMatch(/msn_missing/);
  });

  it('a queued mission keeps its stream open with heartbeats and sends nothing invented', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_queued');
    // The runner never reports: the mission stays queued while the caller watches.
    const api = deps(() => new Promise<Response>(() => undefined));

    const response = await handleNeuromesh(streamRequest('msn_queued'), db, api);
    const collected = await collect(response, 1_600);
    expect(collected.closed).toBe(false);
    expect(collected.comments).toBeGreaterThanOrEqual(1);
    expect(collected.events).toEqual([]);
    expect((await store.get('msn_queued'))?.status).toBe('queued');
  });

  it('an execution failure reaches the stream as a real mission_failed event', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const api = deps(() => Promise.resolve(failedFinal()), pending);
    const created = await handleNeuromesh(createRequest('probe a failing run'), db, api);
    const { mission } = (await created.json()) as { mission: { id: string } };
    await Promise.all(pending);

    const record = await store.get(mission.id);
    expect(record?.status).toBe('failed');
    expect(record?.error?.message).toContain('provider refused the run');

    const collected = await collect(await handleNeuromesh(streamRequest(mission.id), db, api), 2_000);
    const failed = collected.events.filter((event) => event.kind === 'mission_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.payload).toMatchObject({ message: 'provider refused the run' });
  });

  it('a completed mission streams exactly one completion event and no synthetic duplicate', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const api = deps(() => Promise.resolve(completedFinal()), pending);
    const created = await handleNeuromesh(createRequest('probe a completed run'), db, api);
    const { mission } = (await created.json()) as { mission: { id: string } };
    await Promise.all(pending);

    const record = await store.get(mission.id);
    expect(record?.status).toBe('completed');
    expect(record?.result).toMatchObject({ status: 'completed' });

    const collected = await collect(await handleNeuromesh(streamRequest(mission.id), db, api), 2_000);
    expect(collected.events.filter((event) => event.kind === 'mission_completed')).toHaveLength(1);
    // Every frame is a persisted row: the stream cannot invent a seq.
    const persisted = await store.events(mission.id, 0, 200);
    const persistedSeqs = new Set(persisted.map((event) => event.seq));
    for (const event of collected.events) expect(persistedSeqs.has(event.seq)).toBe(true);
  });

  it('a disconnect resumes from the last received id without repeating events', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_resume');
    await store.appendEvent('msn_resume', 'mission.running', { run_id: 'run-r' }, '2026-12-09T00:00:01.000Z');
    await store.appendEvent('msn_resume', 'plan.committed', { plan: { tasks: [] } }, '2026-12-09T00:00:02.000Z');
    await store.appendEvent('msn_resume', 'artifact.produced', { task_id: 't1' }, '2026-12-09T00:00:03.000Z');
    await store.appendEvent('msn_resume', 'verification.completed', { task_id: 't1', status: 'verified' }, '2026-12-09T00:00:04.000Z');

    const api = deps(() => Promise.reject(new Error('not launched')));
    const first = await collect(await handleNeuromesh(streamRequest('msn_resume'), db, api), 900);
    const lastSeq = first.events[first.events.length - 1]?.seq ?? 0;
    expect(lastSeq).toBeGreaterThan(0);

    const resumed = await collect(await handleNeuromesh(streamRequest('msn_resume', lastSeq), db, api), 900);
    expect(resumed.events.map((event) => event.seq)).toEqual([lastSeq + 1, lastSeq + 2].filter((seq) => seq <= 4));
    for (const event of resumed.events) expect(event.seq).toBeGreaterThan(lastSeq);
  });
});
