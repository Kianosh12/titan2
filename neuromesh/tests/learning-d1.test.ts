import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { D1DurablePersistence } from '../src/durable/adapters/d1/adapter.js';
import { D1LearningStore } from '../src/learning/durable.js';
import { LearningMemory } from '../src/learning/memory.js';
import { NeuroplasticityController, type ProposeAdaptationInput } from '../src/learning/plasticity.js';
import { DEFAULT_LEARNING_POLICY } from '../src/learning/contracts.js';
import type { ExperienceInput } from '../src/learning/memory.js';
import { HttpD1Database } from './d1/http-d1.js';

const PORT = 8801;
const BASE = `http://127.0.0.1:${PORT}`;
const WORKER_DIR = fileURLToPath(new URL('./d1-learning', import.meta.url));
const EVIDENCE_DIR = fileURLToPath(new URL('./d1-learning/evidence', import.meta.url));
const LEASE_ID = 'lease_d1_learning';
const MISSION = 'msn_m26_d1';
const BRAIN = 'brn_d1';
const NOW = '2026-12-05T12:00:00.000Z';

let worker: ChildProcess | null = null;
let log = '';

async function startWorker(): Promise<void> {
  worker = spawn('wrangler', ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '9234'], {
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

function experienceInput(id: string, outcome: 'success' | 'failure', summary = 'durable experience recorded during the D1 suite'): ExperienceInput {
  return {
    experience_id: id,
    mission_id: MISSION,
    brain_id: BRAIN,
    kind: 'mission',
    outcome,
    strategy_id: 'strategy.plan_first',
    capability_ids: ['analysis'],
    plan_version: 1,
    summary,
    context: { domain: 'mission', task_type: 'analysis' },
    evidence_ids: ['ev_d1_1'],
    attestations: [
      {
        evidence_id: 'ev_d1_1',
        level: 'verified',
        producer_kind: 'evaluator',
        producer_id: 'eval_d1',
        producer_group: 'eval_d1',
        independent: true,
        observed_at: NOW,
      },
    ],
    provenance: { origin: 'generated', sources: [], notes: 'd1 suite' },
    captured_at: NOW,
  };
}

function proposal(overrides: Partial<ProposeAdaptationInput> = {}): ProposeAdaptationInput {
  return {
    adaptation_id: 'adp_d1_1',
    mission_id: MISSION,
    brain_id: BRAIN,
    target_kind: 'strategy_selection',
    target_id: 'strategy.plan_first',
    risk: 'low',
    rationale: 'durable evidence supports planning first',
    evidence_ids: ['ev_d1_1'],
    previous_config: { config_id: 'strategy.order', value: { order: ['plan_last', 'plan_first'] } },
    proposed_config: { config_id: 'strategy.order', value: { order: ['plan_first', 'plan_last'] } },
    expected_benefit: 'fewer rework cycles',
    expected_risks: ['planning overhead'],
    evaluation_method: 'shadow comparison',
    ...overrides,
  };
}

describe('learning durability on real local D1', () => {
  const db = new HttpD1Database(BASE);
  const durable = new D1DurablePersistence(db, { now: () => NOW });
  const store = new D1LearningStore(db, { now: () => NOW });
  const memory = new LearningMemory(store, DEFAULT_LEARNING_POLICY, () => NOW);

  beforeAll(async () => {
    rmSync(`${WORKER_DIR}/.wrangler/state`, { recursive: true, force: true });
    await startWorker();
    const m23 = await durable.migrate();
    expect(m23.ok, m23.ok ? '' : JSON.stringify(m23.error)).toBe(true);
    await store.migrate();
    const created = await durable.createMission({
      mission_id: MISSION,
      revision: 0,
      commit_token: 'tok_learning_init',
      state: 'created',
      plan_version: 0,
      next_unit_index: 0,
      brain_id: BRAIN,
      updated_at: NOW,
    });
    expect(created.ok, created.ok ? '' : JSON.stringify(created.error)).toBe(true);
  }, 120_000);

  afterAll(async () => {
    await stopWorker();
  });

  it('records experiences idempotently and refuses a changed payload for the same id', async () => {
    const first = await memory.recordExperience(experienceInput('exp_d1_0001', 'success'));
    expect(first.status).toBe('created');
    const replay = await memory.recordExperience(experienceInput('exp_d1_0001', 'success'));
    expect(replay.status).toBe('duplicate');
    await expect(memory.recordExperience(experienceInput('exp_d1_0001', 'success', 'a different summary for the same id'))).rejects.toThrow(
      /different payload|conflict/,
    );
    const rows = await store.listExperiences({ mission_id: MISSION, limit: 10 });
    expect(rows).toHaveLength(1);
  });

  it('enforces revision CAS on knowledge and keeps every revision', async () => {
    const proposed = await memory.proposeKnowledge({
      memory_id: 'knw_d1_1',
      tier: 'semantic',
      subject: 'strategy:plan_first',
      statement: 'Planning first succeeds on durable analysis missions.',
      confidence: 0.6,
      uncertainty: 0.4,
      evidence_ids: ['ev_d1_1'],
      provenance: { origin: 'generated', sources: [], notes: 'd1 suite' },
      mission_id: MISSION,
      brain_id: BRAIN,
      proposed_by: 'local.repeated_outcome',
      created_at: NOW,
    });
    expect(proposed.record.revision).toBe(1);
    expect(await store.appendKnowledgeRevision(proposed.record, 0)).toBe('created');
    expect(await store.appendKnowledgeRevision(proposed.record, 0)).toBe('created');

    const validated = await memory.validateKnowledge('knw_d1_1', {
      validator_id: 'eval_d1',
      validator_kind: 'evaluator',
      validated_at: NOW,
      evidence_ids: ['ev_d1_1', 'ev_d1_2'],
      confidence: 0.8,
      independent_sources: 2,
    });
    expect(validated.revision).toBe(2);
    expect(await store.appendKnowledgeRevision({ ...validated, revision: 3 }, 1)).toBe('revision_conflict');
    expect((await memory.revisions('knw_d1_1')).map((record) => record.revision)).toEqual([1, 2]);
  });

  it('survives a worker restart with the same knowledge and revision chain', async () => {
    await restartWorker();
    const latest = await memory.get('knw_d1_1');
    expect(latest?.state).toBe('validated');
    expect(latest?.revision).toBe(2);
    expect((await memory.revisions('knw_d1_1')).map((record) => record.state)).toEqual(['hypothesis', 'validated']);
  });

  it('fences adaptation writes with the M2.3 lease and refuses a stale writer', async () => {
    const lease = await durable.acquireLease({ mission_id: MISSION, lease_id: LEASE_ID, owner_id: 'd1-learning', ttl_ms: 300_000, now: NOW });
    expect(lease.ok, lease.ok ? '' : JSON.stringify(lease.error)).toBe(true);
    const fencing = lease.ok ? lease.value.fencing_token : 0;

    const fenced = store.withFence({ mission_id: MISSION, lease_id: LEASE_ID, fencing_token: fencing });
    const controller = new NeuroplasticityController(fenced, DEFAULT_LEARNING_POLICY, () => NOW);
    const record = await controller.propose(proposal());
    expect(record.state).toBe('proposed');
    const experiment = await controller.startExperiment('adp_d1_1');
    expect(experiment.state).toBe('running');
    expect((await controller.current('adp_d1_1'))?.revision).toBe(2);
    expect((await store.getExperiment(experiment.experiment_id))?.state).toBe('running');

    const released = await durable.releaseLease(MISSION, LEASE_ID);
    expect(released.ok && released.value.released).toBe(true);
    await expect(
      controller.propose(
        proposal({ adaptation_id: 'adp_d1_2', previous_config: { config_id: 'retrieval.limit', value: { limit: 10 } }, proposed_config: { config_id: 'retrieval.limit', value: { limit: 20 } }, target_kind: 'retrieval_policy', target_id: 'retrieval.default' }),
      ),
    ).rejects.toThrow(/lease fence/);

    const stale = store.withFence({ mission_id: MISSION, lease_id: LEASE_ID, fencing_token: fencing });
    await expect(
      new NeuroplasticityController(stale, DEFAULT_LEARNING_POLICY, () => NOW).propose(
        proposal({ adaptation_id: 'adp_d1_3', target_kind: 'collaboration_pattern', target_id: 'collab.default' }),
      ),
    ).rejects.toThrow(/lease fence/);
  });

  it('tombstones governed deletions and hides the record', async () => {
    const tombstone = await memory.forget('knw_d1_1', {
      granted_by: 'human_operator',
      scope: 'memory_deletion',
      reason: 'd1 suite cleanup',
      granted_at: NOW,
    });
    expect(await memory.get('knw_d1_1')).toBeNull();
    expect(tombstone.record_digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('writes the query evidence used by the acceptance report', async () => {
    const counts = {
      experiences: await db.prepare('SELECT COUNT(*) AS n FROM learning_experiences').first<{ n: number }>(),
      knowledge: await db.prepare('SELECT COUNT(*) AS n FROM learning_knowledge').first<{ n: number }>(),
      tombstones: await db.prepare('SELECT COUNT(*) AS n FROM learning_tombstones').first<{ n: number }>(),
      adaptations: await db.prepare('SELECT COUNT(*) AS n FROM learning_adaptations').first<{ n: number }>(),
      experiments: await db.prepare('SELECT COUNT(*) AS n FROM learning_experiments').first<{ n: number }>(),
    };
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(
      `${EVIDENCE_DIR}/learning-d1.json`,
      JSON.stringify(
        {
          captured_at: new Date().toISOString(),
          runtime: 'wrangler dev, real local D1 (SQLite-backed)',
          tables: counts,
          assertions: {
            idempotent_experience: true,
            revision_cas: true,
            restart_recovery: true,
            lease_fencing: true,
            tombstoned_deletion: true,
          },
        },
        null,
        2,
      ),
    );
    expect(counts.experiences?.n).toBe(1);
    expect(counts.knowledge?.n).toBe(2);
    expect(counts.tombstones?.n).toBe(1);
    expect(counts.adaptations?.n).toBe(2);
    expect(counts.experiments?.n).toBe(1);
  });
});
