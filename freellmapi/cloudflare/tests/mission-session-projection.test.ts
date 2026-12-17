/**
 * Agent Pro — the mission API projection must carry session identity.
 *
 * Measured defect: the read surface only ever looked at `result.cli_session_id`,
 * so a mission whose result had been overwritten (or that had not finished a
 * turn yet) read as having no CLI session even though `mission_cli_sessions`
 * held it. Identity now comes from that authoritative mapping, on the single
 * mission read, the list and the control routes alike.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { MissionStore } from '../src/agent-core/mission-store';
import { NeuromeshStore, type CreateMissionRecord } from '../src/neuromesh/store';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = [
  '0001_missions.sql',
  '0002_mission_recovery.sql',
  '0008_neuromesh.sql',
  '0016_mission_cli_sessions.sql',
].map((name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'));

function deps(): NeuromeshDeps {
  return {
    cors: {},
    launch: async () => ({ ok: true }) as never,
    freepi: { connected: false },
    waitUntil: () => undefined,
    now: () => '2026-12-11T00:00:00.000Z',
  };
}

function mission(id: string, objective: string): CreateMissionRecord {
  return {
    id,
    idempotency_key: null,
    mode: 'pro',
    objective,
    outcomes: [],
    acceptance_criteria: [],
    constraints: [],
    domains: [],
    model_route: 'freepi:particle',
    execution: {},
    model_assignments: {},
    max_parallel: null,
  };
}

async function seeded() {
  const db = createMemoryDb(migrations);
  await new NeuromeshStore(db).create(mission('msn_a', 'mission A'), '2026-12-11T00:00:00.000Z');
  await new NeuromeshStore(db).create(mission('msn_b', 'mission B'), '2026-12-11T00:00:01.000Z');
  const store = new MissionStore(db);
  for (const [mission_id, session] of [
    ['msn_a', 'sess-a'],
    ['msn_b', 'sess-b'],
  ] as const) {
    await store.startMission({
      mission_id,
      run_id: `run-${mission_id}`,
      objective: `objective ${mission_id}`,
      lifecycle_status: 'running',
      legacy_status: 'running',
    });
    await store.saveCliSessionId(mission_id, session);
  }
  return { db, store };
}

async function get(db: D1Database, path: string): Promise<Record<string, never>> {
  const response = await handleNeuromesh(new Request(`https://worker.test${path}`), db, deps());
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, never>;
}

describe('mission API session projection', () => {
  it('returns each mission its own cli_session_id on the mission read', async () => {
    const { db } = await seeded();
    const a = (await get(db, '/v1/neuromesh/missions/msn_a')) as unknown as {
      mission: { cli_session_id: string | null };
    };
    const b = (await get(db, '/v1/neuromesh/missions/msn_b')) as unknown as {
      mission: { cli_session_id: string | null };
    };
    expect(a.mission.cli_session_id).toBe('sess-a');
    expect(b.mission.cli_session_id).toBe('sess-b');
  });

  it('carries session identity on the mission list, never swapped', async () => {
    const { db } = await seeded();
    const body = (await get(db, '/v1/neuromesh/missions')) as unknown as {
      data: { id: string; cli_session_id: string | null }[];
    };
    const byId = new Map(body.data.map((m) => [m.id, m.cli_session_id]));
    expect(byId.get('msn_a')).toBe('sess-a');
    expect(byId.get('msn_b')).toBe('sess-b');
  });

  it('reads identity from the mapping even after the run result is overwritten', async () => {
    const { db, store } = await seeded();
    await db
      .prepare('UPDATE neuromesh_missions SET result = ? WHERE id = ?')
      .bind(JSON.stringify({ cli_session_id: null, task_results: [] }), 'msn_a')
      .run();
    const a = (await get(db, '/v1/neuromesh/missions/msn_a')) as unknown as {
      mission: { cli_session_id: string | null };
    };
    expect(a.mission.cli_session_id).toBe('sess-a');
    // A released mission keeps no session to publish.
    await store.releaseCliSession('msn_a');
    const released = (await get(db, '/v1/neuromesh/missions/msn_a')) as unknown as {
      mission: { cli_session_id: string | null };
    };
    expect(released.mission.cli_session_id).toBeNull();
  });

  it('carries the same session identity on the control response as on the read', async () => {
    const { db } = await seeded();
    const response = await handleNeuromesh(
      new Request('https://worker.test/v1/neuromesh/missions/msn_a/control', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'pause' }),
      }),
      db,
      deps(),
    );
    expect(response.status).toBe(200);
    const body = JSON.stringify(await response.json());
    // The control route uses the one mission projector: mission A's own session
    // id, never mission B's.
    expect(body).toContain('sess-a');
    expect(body).not.toContain('sess-b');
  });
});
