/**
 * Agent Pro — mission-scoped CLI sessions (migration 0016).
 *
 * The mapping lives in D1, one row per mission, written only by MissionStore:
 * the first turn pins the conversation id, a resume re-reads it, and a terminal
 * mission's release drops the row so no transient CLI state leaks into a later
 * mission. Everything here runs on the real store over the in-memory D1
 * fixture; only the clock is fixed.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { MissionStore } from '../src/agent-core/mission-store';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = ['0001_missions.sql', '0002_mission_recovery.sql', '0016_mission_cli_sessions.sql'].map(
  (name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

function store(): MissionStore {
  return new MissionStore(createMemoryDb(migrations));
}

/** 0016 references missions(mission_id), so the parent row is created first. */
async function withMission(s: MissionStore, mission_id: string): Promise<void> {
  await s.startMission({
    mission_id,
    run_id: `run-${mission_id}`,
    objective: `objective ${mission_id}`,
    lifecycle_status: 'running',
    legacy_status: 'running',
  });
}

describe('mission CLI session registry (0016)', () => {
  it('starts with no session id for an unknown mission', async () => {
    expect(await store().getCliSessionId('m-unknown')).toBeNull();
  });

  it('pins the first reported id and re-stores the same id on later turns', async () => {
    const s = store();
    await withMission(s, 'm-1');
    await s.saveCliSessionId('m-1', 'sess-abc');
    expect(await s.getCliSessionId('m-1')).toBe('sess-abc');
    // A later turn (or the resume) reports the same id: idempotent.
    await s.saveCliSessionId('m-1', 'sess-abc');
    expect(await s.getCliSessionId('m-1')).toBe('sess-abc');
  });

  it('keeps missions isolated: one row per mission, never shared', async () => {
    const s = store();
    await withMission(s, 'm-1');
    await withMission(s, 'm-2');
    await s.saveCliSessionId('m-1', 'sess-1');
    await s.saveCliSessionId('m-2', 'sess-2');
    expect(await s.getCliSessionId('m-1')).toBe('sess-1');
    expect(await s.getCliSessionId('m-2')).toBe('sess-2');
  });

  it('release drops the mapping so a finished mission leaks nothing', async () => {
    const s = store();
    await withMission(s, 'm-1');
    await s.saveCliSessionId('m-1', 'sess-1');
    await s.releaseCliSession('m-1');
    expect(await s.getCliSessionId('m-1')).toBeNull();
    // Releasing an unknown mission is a no-op, not an error.
    await s.releaseCliSession('m-never');
  });
});
