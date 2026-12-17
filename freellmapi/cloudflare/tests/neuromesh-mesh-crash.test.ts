/**
 * Stage 2 defect E — genuine crash recovery.
 *
 * A real OS process (consumer A) claims a delivery through `MeshHost` and is
 * SIGKILLed inside the handler, before acknowledgement. Nothing unwinds and no
 * exception is simulated. The parent then proves:
 *   1. it observed that process's own exit status — `signal: 'SIGKILL'`,
 *      `code: null` — from its direct child, not from a PID probe, an IPC
 *      error or a generic nonzero exit;
 *   2. the handler ran inside that observed process (marker file naming its
 *      pid, durable effect row, one line on its stdout);
 *   3. termination came before acknowledgement (still `inflight`, one attempt,
 *      lease held, no `delivered` transition);
 *   4. after the lease expires, consumer B reclaims it (`recover`);
 *   5. the logical operation completes exactly once (unique effect row);
 *   6. delivery state and audit history stay consistent (attempt count).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteD1 } from './fixtures/d1-sqlite.js';
import { MeshHost, type MeshNodeSpec } from '../src/neuromesh/mesh-host.js';

const MISSION = 'msn_mesh_crash_0001';
const START = Date.parse('2026-12-10T00:00:00.000Z');
const LEASE_MS = 30_000;
const CHILD_ENTRY = 'tests/fixtures/mesh-crash-child.ts';
const VITE_NODE = 'node_modules/vite-node/vite-node.mjs';

const NODES: MeshNodeSpec[] = [
  { node_id: 'brn_team_backend', node_type: 'team', team: 'backend', domain: 'backend', capabilities: [{ capability_id: 'evidence_exchange', actions: ['provide'] }], model_route: 'freepi:particle' },
  { node_id: 'brn_team_frontend', node_type: 'team', team: 'frontend', domain: 'frontend', capabilities: [{ capability_id: 'evidence_exchange', actions: ['provide'] }], model_route: 'freepi:particle' },
];

interface ChildExit {
  /** Exit code the kernel/parent observed; null when the process was signalled. */
  code: number | null;
  /** Terminating signal the parent observed; null when the process exited normally. */
  signal: string | null;
  pid: number;
  stdout: string;
  stderr: string;
}

/** Runs consumer A as a direct child and resolves with the exit status the OS reported for it. */
function runConsumerA(env: Record<string, string>): Promise<ChildExit> {
  return new Promise<ChildExit>((settle, fail) => {
    const child = spawn(process.execPath, [resolve(VITE_NODE), CHILD_ENTRY], {
      cwd: resolve('.'),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += String(chunk);
    });
    // A child that never reaches its crash point must fail the test, not hang it.
    const hang = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('error', (error) => {
      clearTimeout(hang);
      fail(error);
    });
    // 'close' fires after the pipes drain and carries the real (code, signal).
    child.on('close', (code, signal) => {
      clearTimeout(hang);
      settle({ code, signal, pid: child.pid ?? -1, stdout, stderr });
    });
  });
}

let workspace: string | null = null;

afterEach(() => {
  if (workspace) rmSync(workspace, { recursive: true, force: true });
  workspace = null;
});

describe('defect E — a killed consumer is recovered and processed exactly once', () => {
  it('recovers an abandoned claim after the lease and completes the operation once', async () => {
    workspace = mkdtempSync(join(tmpdir(), 'mesh-crash-'));
    const databasePath = join(workspace, 'mesh.sqlite');
    const markerPath = join(workspace, 'claimed.marker');

    // Producer: one durable delivery queued for the frontend node.
    const setup = new SqliteD1(databasePath);
    const producer = new MeshHost({ db: setup as unknown as D1Database, mission_id: MISSION, nodes: NODES, now: () => new Date(START).toISOString() });
    const published = await producer.publish({ from: 'brn_team_backend', kind: 'evidence_requested', to: { node: 'brn_team_frontend' }, summary: 'need evidence' });
    expect(published.status).toBe('dispatched');
    const messageId = published.message_id;
    expect(messageId).toBeTruthy();
    setup.db.prepare('CREATE TABLE IF NOT EXISTS crash_effects (message_id TEXT PRIMARY KEY, runs INTEGER NOT NULL)').run();
    setup.close();

    // Consumer A: its own OS process, killed with SIGKILL inside the handler.
    const crash = await runConsumerA({
      MESH_CRASH_DB: databasePath,
      MESH_CRASH_MISSION: MISSION,
      MESH_CRASH_NOW: new Date(START).toISOString(),
      MESH_CRASH_MARKER: markerPath,
    });

    // 1. The direct child was terminated by SIGKILL — the same observation an
    //    operator sees in `waitpid`. A generic nonzero exit or a closed IPC
    //    channel is explicitly not accepted here.
    expect({ code: crash.code, signal: crash.signal }).toEqual({ code: null, signal: 'SIGKILL' });
    expect(crash.stderr).not.toMatch(/ERR_IPC_CHANNEL_CLOSED|consumer A survived the handler/);

    // 2. The handler ran in that exact process before it died.
    expect(crash.stdout).toContain(`handler reached pid=${crash.pid} message=${messageId}`);
    expect(existsSync(markerPath)).toBe(true);
    expect(readFileSync(markerPath, 'utf8').trim()).toBe(`${crash.pid} ${messageId}`);

    // 3. It died before acknowledging: still inflight, one attempt, lease held,
    //    while the handler's own write is already durable.
    const db = new SqliteD1(databasePath);
    const afterCrash = await db
      .prepare('SELECT status, attempt, lease_until FROM neuromesh_mesh_deliveries WHERE mission_id = ?')
      .bind(MISSION)
      .first<{ status: string; attempt: number; lease_until: string | null }>();
    expect(afterCrash?.status).toBe('inflight');
    expect(Number(afterCrash?.attempt)).toBe(1);
    expect(afterCrash?.lease_until).not.toBeNull();
    const effectRuns = await db.prepare('SELECT COUNT(*) AS total FROM crash_effects').first<{ total: number }>();
    expect(Number(effectRuns?.total)).toBe(1);

    // Consumer B, after the lease: reclaims what the dead consumer held.
    const clock = { nowMs: START + LEASE_MS + 1_000 };
    const consumerB = new MeshHost({
      db: db as unknown as D1Database,
      mission_id: MISSION,
      nodes: NODES,
      now: () => new Date(clock.nowMs).toISOString(),
      leaseMs: LEASE_MS,
    });
    const reclaimed = await consumerB.recover();
    expect(reclaimed).toBe(1);

    const handled = await consumerB.deliver('brn_team_frontend', async (message) => {
      // Idempotent processing: the effect row is keyed by the message, so a
      // reclaim after the crash re-runs the handler without applying it again.
      await db
        .prepare('INSERT OR IGNORE INTO crash_effects (message_id, runs) VALUES (?, 1)')
        .bind(message.message_id)
        .run();
      return { ok: true };
    });
    expect(handled.handled).toBe(1);

    // A second delivery pass finds nothing to do: exactly once.
    const again = await consumerB.deliver('brn_team_frontend', async () => ({ ok: true }));
    expect(again.handled + again.failed + again.dead).toBe(0);

    const delivery = await db
      .prepare('SELECT status, attempt, lease_until, last_error FROM neuromesh_mesh_deliveries WHERE mission_id = ?')
      .bind(MISSION)
      .first<{ status: string; attempt: number; lease_until: string | null; last_error: string | null }>();
    expect(delivery?.status).toBe('delivered');
    expect(Number(delivery?.attempt)).toBe(2);
    expect(delivery?.lease_until).toBeNull();
    expect(delivery?.last_error).toBeNull();

    const effects = await db.prepare('SELECT runs FROM crash_effects').all<{ runs: number }>();
    expect(effects.results).toHaveLength(1);
    expect(Number(effects.results[0]?.runs)).toBe(1);

    const snapshot = await consumerB.snapshot();
    expect(snapshot.delivered).toBe(1);
    expect(snapshot.inflight).toBe(0);
    db.close();
  }, 90_000);
});
