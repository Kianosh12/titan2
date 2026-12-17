import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { D1DurablePersistence } from '../src/durable/adapters/d1/adapter.js';
import { D1MeshStore, DurableCollaboration, storedMessageFromEnvelope } from '../src/mesh/durable.js';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import { runMeshCollaboration, type MeshWorker } from '../src/mesh/collaboration.js';
import { HttpD1Database } from './d1/http-d1.js';
import { MISSION, NOW, meshWorld, scopeOf } from './mesh-fixtures.js';

const PORT = 8798;
const BASE = `http://127.0.0.1:${PORT}`;
const WORKER_DIR = fileURLToPath(new URL('./d1-mesh', import.meta.url));
const EVIDENCE_DIR = fileURLToPath(new URL('./d1-mesh/evidence', import.meta.url));
const LEASE_ID = 'lease_d1_mesh';

let worker: ChildProcess | null = null;
let log = '';

async function startWorker(): Promise<void> {
  worker = spawn('wrangler', ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '9232'], {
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
  for (let attempt = 0; attempt < 160; attempt += 1) {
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

describe('mesh durable collaboration on real local D1', () => {
  const db = new HttpD1Database(BASE);
  const durable = new D1DurablePersistence(db, { now: () => NOW });
  const mesh = new D1MeshStore(db, { now: () => NOW });

  beforeAll(async () => {
    rmSync(`${WORKER_DIR}/.wrangler/state`, { recursive: true, force: true });
    await startWorker();
    const m23 = await durable.migrate();
    expect(m23.ok, m23.ok ? '' : JSON.stringify(m23.error)).toBe(true);
    await mesh.migrate();
    const created = await durable.createMission({
      mission_id: MISSION,
      revision: 0,
      commit_token: 'tok_mesh_init',
      state: 'created',
      plan_version: 0,
      next_unit_index: 0,
      brain_id: 'brn_core',
      updated_at: NOW,
    });
    expect(created.ok, created.ok ? '' : JSON.stringify(created.error)).toBe(true);
    const lease = await durable.acquireLease({ mission_id: MISSION, lease_id: LEASE_ID, owner_id: 'mesh-d1-test', ttl_ms: 300_000, now: NOW });
    expect(lease.ok, lease.ok ? '' : JSON.stringify(lease.error)).toBe(true);
  }, 120_000);

  afterAll(async () => {
    await stopWorker();
  });

  it('records messages idempotently and fences checkpoints with the M2.3 lease', async () => {
    const world = meshWorld();
    const runtime = new MeshRuntime({
      membership: world.membership,
      transport: new LocalMeshTransport({ now: () => NOW }),
      mission_id: MISSION,
      now: () => NOW,
    });
    const workers = new Map<string, MeshWorker>([
      [
        'brn_local',
        {
          brain_id: 'brn_local',
          work: (unit) => ({
            brain_id: 'brn_local',
            unit_id: unit.unit_id,
            status: 'succeeded',
            claims: [{ claim_id: 'clm_local', topic: 'throughput', value: '100', confidence: 'high', evidence_ids: ['ev_local'] }],
            evidence_refs: ['ev_local'],
            failure_reason: null,
            uncertainty: 'low',
          }),
        },
      ],
      [
        'brn_ops',
        {
          brain_id: 'brn_ops',
          work: (unit) => ({
            brain_id: 'brn_ops',
            unit_id: unit.unit_id,
            status: 'succeeded',
            claims: [{ claim_id: 'clm_ops', topic: 'throughput', value: '80', confidence: 'medium', evidence_ids: ['ev_ops'] }],
            evidence_refs: ['ev_ops'],
            failure_reason: null,
            uncertainty: 'medium',
          }),
        },
      ],
    ]);
    const units = [
      { unit_id: 'unit_core', capability: { capability_id: 'analysis', action: 'analyze' }, scope: scopeOf('core'), description: 'core' },
      { unit_id: 'unit_ops', capability: { capability_id: 'analysis', action: 'analyze' }, scope: scopeOf('ops'), description: 'ops' },
    ];
    const run = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-d1-0001', coordinator_brain_id: 'brn_core', units },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority: { brains: world.brains },
      workers,
      arbiter: { brain_id: 'brn_core', decide: () => ({ value: '100', rationale: 'verified evidence wins' }) },
      now: () => NOW,
    });
    expect(run.aggregate.status).toBe('conflicted');
    expect(run.arbitrations[0]?.status).toBe('resolved');

    const accepted = runtime.acceptedMessages();
    expect(accepted.length).toBeGreaterThan(0);
    for (const message of accepted) {
      const recipient = message.route.kind === 'direct' ? message.route.brain_id : 'brn_core';
      const stored = await mesh.appendMessage(storedMessageFromEnvelope({ message, recipient_brain_id: recipient, delivery_attempt: 0 }, NOW));
      expect(stored.ok, stored.ok ? '' : `${stored.code}: ${stored.message}`).toBe(true);
    }

    // Same message + same idempotency key is accepted again without a second row.
    const first = accepted[0]!;
    const recipient = first.route.kind === 'direct' ? first.route.brain_id : 'brn_core';
    const replayed = await mesh.appendMessage(storedMessageFromEnvelope({ message: first, recipient_brain_id: recipient, delivery_attempt: 0 }, NOW));
    expect(replayed.ok).toBe(true);
    const all = await mesh.readMessages(MISSION);
    expect(all.ok && all.value.length).toBe(accepted.length);

    // Same message id with another idempotency key is a duplicate, not a new message.
    const conflicting = await mesh.appendMessage({
      ...storedMessageFromEnvelope({ message: first, recipient_brain_id: recipient, delivery_attempt: 0 }, NOW),
      idempotency_key: 'idem-conflicting-key',
    });
    expect(conflicting.ok).toBe(false);
    if (!conflicting.ok) expect(conflicting.code).toBe('duplicate');

    const checkpoint = await new DurableCollaboration({
      persistence: mesh,
      runtime,
      mission_id: MISSION,
      lease: { lease_id: LEASE_ID, fencing_token: 1 },
      now: () => NOW,
    }).checkpoint({ completed_units: ['unit_core', 'unit_ops'], applied_messages: accepted.map((message) => message.message_id) });
    expect(checkpoint.ok, checkpoint.ok ? '' : `${checkpoint.code}: ${checkpoint.message}`).toBe(true);
    if (checkpoint.ok) expect(checkpoint.value.revision).toBe(0);

    const staleRevision = await mesh.writeCheckpoint(
      {
        checkpoint_id: 'mch_d1_cas',
        mission_id: MISSION,
        state_digest: '0'.repeat(64),
        state_json: '{}',
        lease_id: LEASE_ID,
        fencing_token: 1,
        created_at: NOW,
      },
      0,
    );
    expect(staleRevision.ok).toBe(false);
    if (!staleRevision.ok) expect(staleRevision.code).toBe('revision_conflict');
  }, 120_000);

  it('survives a wrangler restart and replays without duplicating work', async () => {
    await restartWorker();
    const world = meshWorld();
    const runtime = new MeshRuntime({
      membership: world.membership,
      transport: new LocalMeshTransport({ now: () => NOW }),
      mission_id: MISSION,
      now: () => NOW,
    });
    const collaboration = new DurableCollaboration({
      persistence: mesh,
      runtime,
      mission_id: MISSION,
      lease: { lease_id: LEASE_ID, fencing_token: 1 },
      now: () => NOW,
    });
    const recovered = await collaboration.recover();
    expect(recovered.replayed).toBeGreaterThan(0);
    expect(recovered.completed_units).toEqual(['unit_core', 'unit_ops']);
    expect(recovered.checkpoint?.revision).toBe(0);
    const second = await collaboration.recover();
    expect(second.replayed).toBe(0);
    expect(second.duplicates).toBe(recovered.replayed);
    expect(runtime.acceptedMessages().length).toBe(recovered.replayed);

    const head = await mesh.latestCheckpoint(MISSION);
    expect(head.ok && head.value?.revision).toBe(0);

    const released = await durable.releaseLease(MISSION, LEASE_ID);
    expect(released.ok).toBe(true);
    const unfenced = await collaboration.checkpoint({ completed_units: ['unit_core'], applied_messages: [] });
    expect(unfenced.ok).toBe(false);
    if (!unfenced.ok) expect(unfenced.code).toBe('lease_lost');

    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(
      `${EVIDENCE_DIR}/mesh-d1-last-run.json`,
      JSON.stringify(
        {
          milestone: 'M2.4',
          backend: 'local D1 via wrangler dev',
          captured_at: new Date().toISOString(),
          mission_id: MISSION,
          replayed_after_restart: recovered.replayed,
          duplicates_on_second_replay: second.duplicates,
          checkpoint_revision: recovered.checkpoint?.revision ?? null,
          completed_units: recovered.completed_units,
          unfenced_write: unfenced.ok ? 'allowed' : unfenced.code,
        },
        null,
        2,
      ),
    );
  }, 120_000);
});
