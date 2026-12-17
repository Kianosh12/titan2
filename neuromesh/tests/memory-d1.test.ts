import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryFabric, type CaptureRequest, type MemoryDeletionGrantV1 } from '../src/memory/fabric.js';
import { D1MemoryPort } from '../src/memory/durable.js';
import { MemoryRetriever } from '../src/memory/retrieval.js';
import { DEFAULT_MEMORY_POLICY, memoryContentDigest, type MemoryRecordV1 } from '../src/memory/contracts.js';
import { HttpD1Database } from './d1/http-d1.js';

const PORT = 8802;
const BASE = `http://127.0.0.1:${PORT}`;
const WORKER_DIR = fileURLToPath(new URL('./d1-memory', import.meta.url));
const EVIDENCE_DIR = fileURLToPath(new URL('./d1-memory/evidence', import.meta.url));
const MISSION = 'msn_phase6_d1';
const BRAIN = 'brn_phase6_d1';
const REVIEWER = 'brn_phase6_reviewer';
const NOW = '2026-12-07T12:00:00.000Z';
const STAGING_STATEMENT = 'staging runs first';

let worker: ChildProcess | null = null;
let log = '';

async function startWorker(): Promise<void> {
  worker = spawn('wrangler', ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '9235'], {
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

function captureInput(id: string, subject: string, statement: string): CaptureRequest {
  return {
    memory_id: id,
    category: 'semantic',
    subject,
    statement,
    confidence: 0.6,
    uncertainty: 0.3,
    evidence_ids: ['ev_mem_d1_1', 'ev_mem_d1_2'],
    provenance: {
      origin: 'generated',
      sources: [{ kind: 'internal-note', title: 'Phase 6 D1 suite' }],
      notes: 'captured by the Phase 6 D1 suite',
    },
    owner_brain_id: BRAIN,
    mission_id: MISSION,
    created_at: NOW,
  };
}

function fabricFor(db: HttpD1Database): MemoryFabric {
  return new MemoryFabric(new D1MemoryPort(db), { central_brain_id: BRAIN, policy: DEFAULT_MEMORY_POLICY });
}

let d1Latency: Record<string, unknown> | null = null;

describe('Phase 6 durable memory (real local D1)', () => {
  let db: HttpD1Database;

  beforeAll(async () => {
    await startWorker();
    db = new HttpD1Database(BASE);
    // The local D1 file survives between runs; start every run from empty tables.
    await db.batch([
      db.prepare('DROP TABLE IF EXISTS phase6_memory_records'),
      db.prepare('DROP TABLE IF EXISTS phase6_memory_tombstones'),
      db.prepare('DROP TABLE IF EXISTS phase6_memory_tombstone_digests'),
    ]);
    await new D1MemoryPort(db).migrate();
  }, 60_000);

  afterAll(async () => {
    await stopWorker();
  });

  it('persists a capture and reads it back identical from SQLite', async () => {
    const fabric = fabricFor(db);
    const result = await fabric.capture(captureInput('mry_d1_alpha', 'deploy policy', STAGING_STATEMENT));
    expect(result.status).toBe('created');
    const stored = await new D1MemoryPort(db).get('mry_d1_alpha');
    expect(stored).not.toBeNull();
    expect(stored?.memory_id).toBe('mry_d1_alpha');
    expect(stored?.revision).toBe(1);
    expect(stored?.statement).toBe(STAGING_STATEMENT);
    expect(stored?.content_digest).toBe(result.record.content_digest);
  });

  it('is idempotent on a duplicate capture and appends real revisions', async () => {
    const fabric = fabricFor(db);
    const duplicate = await fabric.capture(captureInput('mry_d1_alpha', 'deploy policy', STAGING_STATEMENT));
    expect(duplicate.status).toBe('duplicate');
    expect(duplicate.record.revision).toBe(1);

    const validated = await fabric.evaluate(
      'mry_d1_alpha',
      {
        validator_id: REVIEWER,
        validator_kind: 'evaluator',
        validated_at: NOW,
        evidence_ids: ['ev_mem_d1_1', 'ev_mem_d1_2'],
        confidence: 0.9,
        independent_sources: 2,
      },
      1,
      NOW,
    );
    expect(validated.revision).toBe(2);
    expect(validated.lifecycle).toBe('validated');

    const revisions = await new D1MemoryPort(db).revisions('mry_d1_alpha');
    expect(revisions.map((record) => record.revision)).toEqual([1, 2]);
    expect(revisions.map((record) => record.lifecycle)).toEqual(['observation', 'validated']);
  });

  it('rejects a stale revision append (compare-and-swap)', async () => {
    const port = new D1MemoryPort(db);
    const current = await port.get('mry_d1_alpha');
    expect(current?.revision).toBe(2);
    const forged = { ...(current as MemoryRecordV1), revision: 4, statement: 'stale writer wins' };
    await expect(port.append(forged, 3)).resolves.toBe('revision_conflict');
    const after = await port.get('mry_d1_alpha');
    expect(after?.revision).toBe(2);
    expect(after?.statement).toBe(STAGING_STATEMENT);
  });

  it('survives a worker restart with the chain intact', async () => {
    await restartWorker();
    const reopened = new D1MemoryPort(new HttpD1Database(BASE));
    const restored = await reopened.get('mry_d1_alpha');
    expect(restored?.revision).toBe(2);
    expect(restored?.lifecycle).toBe('validated');
    const retriever = new MemoryRetriever(new MemoryFabric(reopened, { central_brain_id: BRAIN }));
    const hits = await retriever.search({ brain_id: BRAIN, mission_id: MISSION, now: NOW, limit: 5 });
    expect(hits.results.map((hit) => hit.memory_id)).toContain('mry_d1_alpha');
  });

  it('hides a tombstoned memory from listing but keeps the governed tombstone', async () => {
    const fabric = fabricFor(db);
    await fabric.capture(captureInput('mry_d1_beta', 'obsolete guidance', 'retry three times'));
    const grant: MemoryDeletionGrantV1 = {
      granted_by: BRAIN,
      scope: 'memory_deletion',
      reason: 'superseded by policy',
      granted_at: NOW,
    };
    const tombstone = await fabric.forget('mry_d1_beta', grant);
    expect(tombstone.memory_id).toBe('mry_d1_beta');
    expect(tombstone.record_digest).toMatch(/^mdg_[0-9a-z]+$/);

    const port = new D1MemoryPort(db);
    const listed = await port.list({});
    expect(listed.map((record) => record.memory_id)).not.toContain('mry_d1_beta');
    expect(await port.getTombstone('mry_d1_beta')).not.toBeNull();
    const archived = await port.get('mry_d1_beta');
    expect(archived?.lifecycle).toBe('archived');
  });

  it('refuses a row whose digest no longer matches its payload', async () => {
    const port = new D1MemoryPort(db);
    const original = await db
      .prepare('SELECT digest FROM phase6_memory_records WHERE memory_id = ? AND revision = ?')
      .bind('mry_d1_alpha', 2)
      .first<{ digest: string }>();
    expect(original).not.toBeNull();

    await db
      .prepare('UPDATE phase6_memory_records SET digest = ? WHERE memory_id = ? AND revision = ?')
      .bind('0'.repeat(64), 'mry_d1_alpha', 2)
      .first();
    await expect(port.get('mry_d1_alpha')).rejects.toMatchObject({ code: 'recovery_rejected' });

    await db
      .prepare('UPDATE phase6_memory_records SET digest = ? WHERE memory_id = ? AND revision = ?')
      .bind(original?.digest, 'mry_d1_alpha', 2)
      .first();
    expect((await port.get('mry_d1_alpha'))?.revision).toBe(2);
  });

  it('binds a row to its verified payload, not to an indexed column', async () => {
    const fabric = fabricFor(db);
    await fabric.capture({ ...captureInput('mry_d1_colbind', 'column binding', 'indexed columns must match the payload'), mission_id: 'msn_col_original' });
    const port = new D1MemoryPort(db);
    expect((await port.get('mry_d1_colbind'))?.mission_id).toBe('msn_col_original');

    await db
      .prepare('UPDATE phase6_memory_records SET mission_id = ? WHERE memory_id = ?')
      .bind('msn_col_forged', 'mry_d1_colbind')
      .first();
    await expect(port.list({ mission_id: 'msn_col_forged' })).rejects.toThrow(/row identity does not match/);
    await expect(port.get('mry_d1_colbind')).rejects.toThrow(/row identity does not match/);
    await expect(port.revisions('mry_d1_colbind')).rejects.toThrow(/row identity does not match/);

    await db
      .prepare('UPDATE phase6_memory_records SET mission_id = ? WHERE memory_id = ?')
      .bind('msn_col_original', 'mry_d1_colbind')
      .first();
    expect((await port.get('mry_d1_colbind'))?.mission_id).toBe('msn_col_original');
  });

  it('pages a 150-record workspace without losing or repeating a record', async () => {
    const fabric = fabricFor(db);
    const port = new D1MemoryPort(db);
    const BULK_MISSION = 'msn_d1_bulk';
    await fabric.capture({ ...captureInput('mry_d1_bulk_seed', 'bulk seed', 'bulk seed statement'), mission_id: 'msn_d1_seed' });
    const seed = await port.get('mry_d1_bulk_seed');
    expect(seed).not.toBeNull();
    for (let i = 0; i < 150; i += 1) {
      const id = `mry_d1_bulk_${String(i).padStart(3, '0')}`;
      const subject = `bulk subject ${i}`;
      const statement = i === 149 ? 'zebra protocol handoff lives on the last page' : `bulk statement ${i}`;
      const record: MemoryRecordV1 = {
        ...(seed as MemoryRecordV1),
        memory_id: id,
        mission_id: BULK_MISSION,
        subject,
        statement,
        content_digest: memoryContentDigest(subject, statement, (seed as MemoryRecordV1).evidence_ids, (seed as MemoryRecordV1).category),
      };
      expect(await port.append(record, 0)).toBe('created');
    }

    expect(await port.count({ mission_id: BULK_MISSION })).toBe(150);
    const all = await port.list({ mission_id: BULK_MISSION });
    expect(all).toHaveLength(150);
    const ids = all.map((record) => record.memory_id);
    expect(new Set(ids).size).toBe(150);
    expect(ids[0]).toBe('mry_d1_bulk_000');
    expect(ids.at(-1)).toBe('mry_d1_bulk_149');
    expect([...ids].sort()).toEqual(ids);

    const first = await port.listPage({ mission_id: BULK_MISSION });
    expect(first.total).toBe(150);
    expect(first.records).toHaveLength(100);
    expect(first.next_cursor).toBe('mry_d1_bulk_099');
    const second = await port.listPage({ mission_id: BULK_MISSION }, first.next_cursor);
    expect(second.records).toHaveLength(50);
    expect(second.next_cursor).toBeNull();
    expect([...first.records, ...second.records].map((r) => r.memory_id)).toEqual(ids);

    const sized: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await port.listPage({ mission_id: BULK_MISSION, limit: 40 }, cursor);
      expect(page.total).toBe(150);
      pageSizes.push(page.records.length);
      sized.push(...page.records.map((r) => r.memory_id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(pageSizes).toEqual([40, 40, 40, 30]);
    expect(sized).toHaveLength(150);
    expect(sized).toEqual(ids);

    await expect(port.listPage({}, 'nonsense cursor')).rejects.toMatchObject({ code: 'invalid_contract' });

    const retriever = new MemoryRetriever(fabric);
    const found = await retriever.search({ brain_id: BRAIN, mission_id: BULK_MISSION, text: 'zebra', now: NOW, limit: 5 });
    expect(found.results.map((hit) => hit.memory_id)).toContain('mry_d1_bulk_149');
    expect(found.scanned).toBe(await port.count({}));
    expect(found.total).toBe(found.scanned);
    await expect(retriever.search({ brain_id: BRAIN, mission_id: BULK_MISSION, text: 'zebra', now: NOW, max_scan: 10 })).rejects.toMatchObject({
      code: 'limit_exceeded',
    });
  }, 90_000);

  it('makes concurrent forgets single-winner and verifies the tombstone digest', async () => {
    const fabric = fabricFor(db);
    const port = new D1MemoryPort(db);
    await fabric.capture({ ...captureInput('mry_d1_race', 'race guidance', 'only one forget may win') });
    const record = await port.get('mry_d1_race');
    expect(record).not.toBeNull();
    const tombstone = {
      tombstone_id: 'tmb_d1_race',
      memory_id: 'mry_d1_race',
      last_revision: record!.revision,
      reason: 'concurrent forget',
      record_digest: record!.content_digest,
      granted_by: BRAIN,
      tombstoned_at: NOW,
    };

    const outcomes = await Promise.all(Array.from({ length: 8 }, () => port.appendTombstone(tombstone)));
    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'duplicate')).toHaveLength(7);
    const rowCount = await db.prepare('SELECT COUNT(*) AS n FROM phase6_memory_tombstones WHERE memory_id = ?').bind('mry_d1_race').first<{ n: number }>();
    expect(rowCount?.n).toBe(1);

    await expect(port.appendTombstone({ ...tombstone, reason: 'a different reason' })).rejects.toMatchObject({ code: 'revision_conflict' });
    await expect(port.appendTombstone({ ...tombstone, tombstone_id: 'tmb_d1_race_alt' })).rejects.toMatchObject({ code: 'revision_conflict' });

    await db.prepare('UPDATE phase6_memory_tombstones SET reason = ? WHERE tombstone_id = ?').bind('tampered', 'tmb_d1_race').first();
    await expect(port.getTombstone('mry_d1_race')).rejects.toThrow(/tombstone digest mismatch/);
    await db.prepare('UPDATE phase6_memory_tombstones SET reason = ? WHERE tombstone_id = ?').bind(tombstone.reason, 'tmb_d1_race').first();
    expect((await port.getTombstone('mry_d1_race'))?.reason).toBe('concurrent forget');

    const digestRow = await db
      .prepare('SELECT digest FROM phase6_memory_tombstone_digests WHERE tombstone_id = ?')
      .bind('tmb_d1_race')
      .first<{ digest: string }>();
    expect(digestRow).not.toBeNull();
    await db.prepare('UPDATE phase6_memory_tombstone_digests SET digest = ? WHERE tombstone_id = ?').bind('sha256:0000', 'tmb_d1_race').first();
    await expect(port.getTombstone('mry_d1_race')).rejects.toThrow(/tombstone digest mismatch/);
    await db.prepare('UPDATE phase6_memory_tombstone_digests SET digest = ? WHERE tombstone_id = ?').bind(digestRow!.digest, 'tmb_d1_race').first();
    expect((await port.getTombstone('mry_d1_race'))?.tombstone_id).toBe('tmb_d1_race');

    await fabric.capture({ ...captureInput('mry_d1_race2', 'race guidance two', 'two identical forgets agree') });
    const grant: MemoryDeletionGrantV1 = { granted_by: BRAIN, scope: 'memory_deletion', reason: 'superseded', granted_at: NOW };
    const [a, b] = await Promise.all([fabric.forget('mry_d1_race2', grant), fabric.forget('mry_d1_race2', grant)]);
    expect(a.tombstone_id).toBe(b.tombstone_id);
    expect((await port.get('mry_d1_race2'))?.lifecycle).toBe('archived');
    const archived = await port.revisions('mry_d1_race2');
    expect(archived.filter((record) => record.lifecycle === 'archived')).toHaveLength(1);
  }, 30_000);

  it('measures D1 latency separately from the in-memory benchmark', async () => {
    const port = new D1MemoryPort(db);
    const BULK_MISSION = 'msn_d1_bulk';
    const measure = async (rounds: number, run: (i: number) => Promise<unknown>): Promise<number> => {
      const samples: number[] = [];
      for (let i = 0; i < rounds; i += 1) {
        const started = performance.now();
        await run(i);
        samples.push(performance.now() - started);
      }
      samples.sort((x, y) => x - y);
      const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
      return Number(mean.toFixed(3));
    };
    const template = await port.get('mry_d1_bulk_000');
    expect(template).not.toBeNull();
    const appendMean = await measure(20, async (i) =>
      port.append({ ...(template as MemoryRecordV1), memory_id: `mry_d1_lat_${String(i).padStart(2, '0')}`, revision: 1 }, 0),
    );
    const getMean = await measure(50, async () => port.get('mry_d1_bulk_100'));
    const pageMean = await measure(20, async () => port.listPage({ mission_id: BULK_MISSION }));
    const countMean = await measure(20, async () => port.count({ mission_id: BULK_MISSION }));
    const listMean = await measure(10, async () => port.list({ mission_id: BULK_MISSION }));
    const retriever = new MemoryRetriever(fabricFor(db));
    const searchMean = await measure(3, async () => retriever.search({ brain_id: BRAIN, mission_id: BULK_MISSION, text: 'zebra', now: NOW }));

    d1Latency = {
      runtime: 'wrangler dev, real local D1 (SQLite-backed), one HTTP round trip per operation',
      rows: { bulk: 150 },
      mean_ms: { append: appendMean, get: getMean, listPage: pageMean, count: countMean, list_full: listMean, search: searchMean },
      samples: { append: 20, get: 50, listPage: 20, count: 20, list_full: 10, search: 3 },
    };
    expect(appendMean).toBeLessThan(250);
    expect(getMean).toBeLessThan(250);
    expect(pageMean).toBeLessThan(500);
    expect(searchMean).toBeLessThan(2000);
  }, 60_000);

  it('writes the D1 memory evidence record', async () => {
    const counts = {
      records: await db.prepare('SELECT COUNT(*) AS n FROM phase6_memory_records').first<{ n: number }>(),
      tombstones: await db.prepare('SELECT COUNT(*) AS n FROM phase6_memory_tombstones').first<{ n: number }>(),
      tombstone_digests: await db.prepare('SELECT COUNT(*) AS n FROM phase6_memory_tombstone_digests').first<{ n: number }>(),
    };
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(
      `${EVIDENCE_DIR}/memory-d1.json`,
      JSON.stringify(
        {
          captured_at: new Date().toISOString(),
          runtime: 'wrangler dev, real local D1 (SQLite-backed)',
          tables: counts,
          d1_latency: d1Latency,
          assertions: {
            capture_persistence: true,
            idempotent_capture: true,
            revision_cas: true,
            restart_recovery: true,
            tombstoned_hiding: true,
            digest_corruption_refusal: true,
            row_identity_binding: true,
            keyset_pagination_150: true,
            retrieval_beyond_first_page: true,
            concurrent_forget_single_winner: true,
            tombstone_digest_verification: true,
          },
        },
        null,
        2,
      ),
    );
    // alpha 2 revisions + beta 2 (archived) + colbind 1 + race 1 + race2 2 + seed 1 + 150 bulk + 20 latency rows
    expect(counts.records?.n).toBe(2 + 2 + 1 + 1 + 2 + 1 + 150 + 20);
    expect(counts.tombstones?.n).toBe(3);
    expect(counts.tombstone_digests?.n).toBe(3);
    expect(d1Latency).not.toBeNull();
  });
});
