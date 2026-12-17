import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { CognitiveRuntime } from '../src/cognitive/runtime.js';
import { D1DurablePersistence } from '../src/durable/adapters/d1/adapter.js';
import { ExecutionCoordinator } from '../src/durable/coordinator.js';
import { DurableMissionRunner } from '../src/durable/runner.js';
import { RecoveryManager } from '../src/durable/recovery.js';
import { HttpD1Database } from './d1/http-d1.js';
import {
  NOW,
  authorityFor,
  baseCycleRequest,
  deterministicRegistry,
  testMission,
  testOwnership,
} from './cognitive-fixtures.js';
import { localBrain } from './m2-fixtures.js';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const WORKER_DIR = fileURLToPath(new URL('./d1', import.meta.url));

let worker: ChildProcess | null = null;
let log = '';

async function startWorker(): Promise<void> {
  worker = spawn('wrangler', ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '9231'], {
    cwd: WORKER_DIR,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  worker.stdout?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });
  worker.stderr?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      // still booting
    }
    await delay(250);
  }
  throw new Error(`wrangler dev did not become ready:\n${log.slice(-2000)}`);
}

async function stopWorker(): Promise<void> {
  if (worker === null) return;
  const child = worker;
  worker = null;
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 5000);
  });
}

async function restartWorker(): Promise<void> {
  await stopWorker();
  await delay(250);
  await startWorker();
}

function runtime(): CognitiveRuntime {
  return new CognitiveRuntime({
    engines: deterministicRegistry(),
    authority: authorityFor(),
    clock: { now: () => NOW },
  });
}

function facts() {
  return {
    mission: testMission(),
    brains: [localBrain()],
    ownership: testOwnership(),
    grants: [],
    revocations: [],
  };
}

describe('local D1 durable adapter and restart recovery', () => {
  const db = new HttpD1Database(BASE);
  const adapter = new D1DurablePersistence(db, { now: () => NOW });
  const coordinator = new ExecutionCoordinator({ persistence: adapter, now: () => NOW });

  beforeAll(async () => {
    rmSync(`${WORKER_DIR}/.wrangler/state`, { recursive: true, force: true });
    await startWorker();
    const migrated = await adapter.migrate();
    expect(migrated.ok).toBe(true);
  }, 120_000);

  afterAll(async () => {
    await stopWorker();
  }, 60_000);

  it('runs a real cycle, survives a process restart and resumes from D1', async () => {
    const runner = new DurableMissionRunner({ runtime: runtime(), coordinator, now: () => NOW });
    const started = await runner.start(baseCycleRequest({ pause_before_stage: 'execution' }), {
      owner_id: 'worker-a',
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe('paused');
    expect(started.value.revision).toBe(1);

    const firstCheckpoint = await adapter.latestCheckpoint('msn_test');
    expect(firstCheckpoint.ok && firstCheckpoint.value?.revision).toBe(1);
    const firstDigest = firstCheckpoint.ok ? firstCheckpoint.value!.digest : '';

    await restartWorker();

    const afterRestart = await adapter.loadMission('msn_test');
    expect(afterRestart.ok && afterRestart.value?.revision).toBe(1);
    const journal = await adapter.readJournal('msn_test');
    expect(journal.ok && journal.value.map((event) => [event.sequence, event.event_type])).toEqual([
      [1, 'mission.paused'],
    ]);

    const resumed = await runner.resume({
      owner_id: 'worker-b',
      request_id: 'recover-1',
      mission: testMission(),
      brain: localBrain(),
      ownership: testOwnership(),
      brains: [localBrain()],
      grants: [],
      revocations: [],
    });
    expect(resumed.ok, resumed.ok ? '' : JSON.stringify(resumed.error)).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.value.status).toBe('completed');
    expect(resumed.value.revision).toBe(2);

    const mission = await adapter.loadMission('msn_test');
    expect(mission.ok && mission.value?.state).toBe('completed');
    const events = await adapter.readJournal('msn_test');
    expect(events.ok && events.value.map((event) => event.sequence)).toEqual([1, 2]);
    const checkpoints = await adapter.listCheckpoints('msn_test');
    expect(checkpoints.ok && checkpoints.value).toHaveLength(2);
    if (!checkpoints.ok) return;
    const [second, first] = checkpoints.value;
    expect(first?.digest).toBe(firstDigest);
    const envelope = JSON.parse(second!.envelope_json) as { integrity: { previous_digest: string | null; digest: string } };
    expect(envelope.integrity.previous_digest).toBe(first!.digest);
    expect(envelope.integrity.digest).toBe(second!.digest);

    const recovery = await adapter.readRecovery('msn_test');
    expect(recovery.ok && recovery.value?.state).toBe('recovered');
    expect(recovery.ok && recovery.value?.checkpoint_id).toBe(firstCheckpoint.ok ? firstCheckpoint.value!.checkpoint_id : undefined);

    // Evidence stays inside neuromesh/ and records the observed values only.
    const evidenceDir = `${WORKER_DIR}/evidence`;
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(
      `${evidenceDir}/durable-d1-last-run.json`,
      JSON.stringify(
        {
          generated_at: new Date().toISOString(),
          backend: 'local D1 (wrangler dev, .wrangler/state inside tests/d1)',
          mission_id: 'msn_test',
          revisions_observed: [afterRestart.ok ? afterRestart.value?.revision : null, mission.ok ? mission.value?.revision : null],
          journal_sequences: events.ok ? events.value.map((event) => event.sequence) : [],
          checkpoint_digests: checkpoints.ok ? checkpoints.value.map((entry) => entry.digest) : [],
          recovery_state: recovery.ok ? recovery.value?.state : null,
          max_bound_parameters: db.maxParameters,
          restart_count: 1,
        },
        null,
        2,
      ),
    );

    // Every commit statement stays well inside the D1 parameter limit.
    expect(db.maxParameters).toBeLessThanOrEqual(100);

    // Repeating the resume must not execute anything again.
    const repeated = await runner.resume({
      owner_id: 'worker-b',
      request_id: 'recover-1',
      mission: testMission(),
      brain: localBrain(),
      ownership: testOwnership(),
      brains: [localBrain()],
      grants: [],
      revocations: [],
    });
    expect(repeated.ok).toBe(false);
    const unchanged = await adapter.loadMission('msn_test');
    expect(unchanged.ok && unchanged.value?.revision).toBe(2);
  }, 120_000);

  it('enforces foreign keys in real SQLite', async () => {
    await expect(
      db.batch([
        db
          .prepare(
            `INSERT INTO mission_events (event_id, mission_id, revision, sequence, event_kind, event_type, stage_id,
              brain_id, correlation_id, idempotency_key, recorded_at, logical_sequence, payload_json, schema_version)
             VALUES ('evt_orphan', 'msn_missing', 1, 1, 'domain_event', 'mission.failed', NULL, 'brn_local',
              'cyc_x', NULL, '2026-12-05T00:00:00.000Z', 1, '{}', '1.0.0')`,
          ),
      ]),
    ).rejects.toThrow();
  }, 60_000);

  it('classifies a missing checkpoint as recovery_pending after a crash before commit', async () => {
    const manager = new RecoveryManager({ persistence: adapter, now: () => NOW });
    const created = await coordinator.createMission({ mission_id: 'msn_crash', brain_id: 'brn_local' });
    expect(created.ok).toBe(true);
    const assessment = await manager.assess('msn_crash', facts(), 'worker-a');
    expect(assessment.ok && assessment.value.state).toBe('recovery_pending');
  }, 60_000);
});
