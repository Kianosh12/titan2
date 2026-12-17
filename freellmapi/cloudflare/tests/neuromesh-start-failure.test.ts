/**
 * A mission whose runner never executed it leaves a durable diagnostic.
 *
 * The regression: `runMission(...).catch(() => undefined)` — a refused lease or
 * a thrown startup error left the row `queued` with one `mission_created` event
 * and no runner ever again (observed as msn_f7bb327a-… on the local D1). These
 * cases drive the production handler and the production runner on an in-memory
 * D1, so the row, the event and the projection are all real.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const base = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8'),
];
const lease = readFileSync(fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href), 'utf8');

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function db(withLease: boolean): D1Database {
  return createMemoryDb([withLease ? [...base, lease].join('\n') : base.join('\n')]);
}

function deps(launch: NeuromeshDeps['launch'], pending: Promise<unknown>[]): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
}

function createRequest(): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective: 'write one file', mode: 'pro', acceptance_criteria: ['the file exists'] }),
  });
}

async function events(store: NeuromeshStore, missionId: string): Promise<{ kind: string; payload: Record<string, unknown> }[]> {
  return store.events(missionId, 0, 100);
}

describe('a mission that never started is never left queued', () => {
  it('parks a lease-unavailable start with a diagnostic instead of swallowing it', async () => {
    const database = db(false); // 0018 absent: the lease table cannot be read
    const store = new NeuromeshStore(database);
    const pending: Promise<unknown>[] = [];
    const api = deps(async () => new Response('unused'), pending);

    const created = await handleNeuromesh(createRequest(), database, api);
    expect(created.status).toBe(202);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);

    const row = await store.get(missionId);
    expect(row?.status).toBe('paused');
    expect(row?.error).toMatchObject({ code: 'lease_unavailable' });
    const seen = await events(store, missionId);
    const failed = seen.filter((event) => event.kind === 'mission.start_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.payload).toMatchObject({ reason: 'lease_unavailable', resumable: true, category: 'startup' });

    const read = await handleNeuromesh(
      new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}`),
      database,
      api,
    );
    expect(read.status).toBe(200);
    const body = (await read.json()) as { mission: { status: string; resumable: boolean } };
    expect(body.mission.status).toBe('paused');
    expect(body.mission.resumable).toBe(true);
  });

  it('persists a terminal failure, with no secret material, when the runner throws before execution', async () => {
    const database = db(true);
    const store = new NeuromeshStore(database);
    const pending: Promise<unknown>[] = [];
    const api = deps(async () => {
      throw new Error('launcher exploded: token=sk-secret-abc123');
    }, pending);

    const created = await handleNeuromesh(createRequest(), database, api);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);

    const row = await store.get(missionId);
    expect(row?.status).toBe('failed');
    expect(typeof row?.error?.code).toBe('string');
    expect(row?.error?.code.length).toBeGreaterThan(0);
    expect(row?.error?.message ?? '').not.toContain('sk-secret-abc123');
    const seen = await events(store, missionId);
    expect(JSON.stringify(seen)).not.toContain('sk-secret-abc123');
  });

  it('a parked start is resumed once: the lease is applied, the run executes, a duplicate resume adds none', async () => {
    const database = db(false); // 0018 absent at create: the start is refused and parked
    const store = new NeuromeshStore(database);
    const pending: Promise<unknown>[] = [];
    let launches = 0;
    const api = deps(async () => {
      launches += 1;
      return new Response('data: {"type":"run_completed","data":{"status":"completed","task_results":[]}}\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    }, pending);

    const created = await handleNeuromesh(createRequest(), database, api);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);
    expect(launches).toBe(0);
    expect((await store.get(missionId))?.status).toBe('paused');

    await database.exec(lease);
    const resume = (): Promise<Response> =>
      handleNeuromesh(
        new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/control`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resume' }),
        }),
        database,
        api,
      );

    expect((await resume()).status).toBe(200);
    await Promise.all(pending);
    expect(launches).toBe(1);
    await resume();
    await Promise.all(pending);
    expect(launches).toBe(1);
    expect((await store.get(missionId))?.status).not.toBe('queued');
  });
});
