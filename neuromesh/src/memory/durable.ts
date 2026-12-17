/**
 * Phase 6 durable memory persistence.
 *
 * The D1 adapter for `MemoryPort`. Two append-only tables carry the whole
 * fabric: one row per memory revision and one row per governed tombstone.
 * The fabric itself stays stateless, so swapping `InMemoryMemoryPort` for this
 * port is the entire persistence change.
 *
 * Every row stores a SHA-256 digest over the canonical record. A read recomputes
 * it; a mismatch means the row was altered outside the port and is refused
 * rather than served. Revisions are written with a compare-and-swap on the
 * current maximum revision, so two workers cannot fork a chain.
 */

import type { D1BatchResult, D1DatabaseLike } from '../durable/adapters/d1/adapter.js';
import { digestOf } from '../durable/canonical.js';
import { HierarchyError } from '../hierarchy/errors.js';
import { validateMemoryRecord, type MemoryRecordV1, type MemoryTombstoneV1 } from './contracts.js';
import {
  validateMemorySource,
  type MemoryProducerKind,
  type MemorySourceKind,
  type MemorySourceV1,
} from './provenance.js';
import {
  memoryPageSize,
  tombstoneDifference,
  validateMemoryCursor,
  type MemoryFilter,
  type MemoryPage,
  type MemoryPort,
} from './fabric.js';

const TOMBSTONE_SELECT = `SELECT tombstone_id, memory_id, last_revision, reason, record_digest, granted_by, tombstoned_at
  FROM phase6_memory_tombstones`;

/** Rows a batched insert actually wrote, or null when the driver reports no count. */
function extractedChanges(result: D1BatchResult | undefined): number | null {
  const changes = result?.meta?.changes;
  return typeof changes === 'number' && Number.isInteger(changes) ? changes : null;
}

export interface MemoryMigration {
  id: string;
  statements: string[];
}

export const MEMORY_MIGRATIONS: MemoryMigration[] = [
  {
    id: '0001_phase6_memory',
    statements: [
      `CREATE TABLE IF NOT EXISTS phase6_memory_records (
         memory_id TEXT NOT NULL,
         revision INTEGER NOT NULL,
         category TEXT NOT NULL,
         stage TEXT NOT NULL,
         lifecycle TEXT NOT NULL,
         owner_brain_id TEXT NOT NULL,
         mission_id TEXT NOT NULL,
         subject TEXT NOT NULL,
         content_digest TEXT NOT NULL,
         digest TEXT NOT NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         record_json TEXT NOT NULL,
         PRIMARY KEY (memory_id, revision)
       )`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_owner ON phase6_memory_records (owner_brain_id, memory_id)`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_mission ON phase6_memory_records (mission_id, memory_id)`,
      `CREATE TABLE IF NOT EXISTS phase6_memory_tombstones (
         tombstone_id TEXT PRIMARY KEY,
         memory_id TEXT NOT NULL,
         last_revision INTEGER NOT NULL,
         reason TEXT NOT NULL,
         record_digest TEXT NOT NULL,
         granted_by TEXT NOT NULL,
         tombstoned_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_tombstone_memory ON phase6_memory_tombstones (memory_id)`,
    ],
  },
  {
    id: '0002_phase6_tombstone_integrity',
    statements: [
      // One governed tombstone per memory: two concurrent forgets cannot both insert.
      `CREATE UNIQUE INDEX IF NOT EXISTS phase6_memory_tombstone_one_per_memory ON phase6_memory_tombstones (memory_id)`,
      // Canonical digest of the tombstone payload, so a read verifies content, not presence.
      `CREATE TABLE IF NOT EXISTS phase6_memory_tombstone_digests (
         tombstone_id TEXT PRIMARY KEY,
         memory_id TEXT NOT NULL,
         digest TEXT NOT NULL
       )`,
    ],
  },
  {
    id: '0003_phase6_memory_sources',
    statements: [
      // Provenance lineage: one append-only row per cited origin of a revision.
      `CREATE TABLE IF NOT EXISTS phase6_memory_sources (
         memory_id TEXT NOT NULL,
         revision INTEGER NOT NULL,
         source_digest TEXT NOT NULL,
         root_digest TEXT NOT NULL,
         kind TEXT NOT NULL,
         ref TEXT NOT NULL,
         producer_kind TEXT NOT NULL,
         producer_id TEXT NOT NULL,
         model_id TEXT,
         provider TEXT,
         mission_id TEXT NOT NULL,
         task_id TEXT,
         observed_at TEXT NOT NULL,
         PRIMARY KEY (memory_id, revision, source_digest)
       )`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_sources_root ON phase6_memory_sources (root_digest, memory_id)`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_sources_digest ON phase6_memory_sources (source_digest, memory_id)`,
      `CREATE INDEX IF NOT EXISTS phase6_memory_sources_mission ON phase6_memory_sources (mission_id, producer_id)`,
    ],
  },
];

interface RecordRow {
  memory_id: string;
  revision: number;
  mission_id: string;
  digest: string;
  record_json: string;
}

interface MemorySourceRow {
  memory_id: string;
  revision: number;
  source_digest: string;
  root_digest: string;
  kind: string;
  ref: string;
  producer_kind: string;
  producer_id: string;
  model_id: string | null;
  provider: string | null;
  mission_id: string;
  task_id: string | null;
  observed_at: string;
}

function corrupt(memoryId: string, revision: number | null, reason: string): HierarchyError {
  return new HierarchyError('recovery_rejected', `memory ${memoryId} failed integrity verification: ${reason}`, {
    memory_id: memoryId,
    revision,
  });
}

export class D1MemoryPort implements MemoryPort {
  readonly #db: D1DatabaseLike;

  constructor(db: D1DatabaseLike) {
    this.#db = db;
  }

  async migrate(): Promise<void> {
    for (const migration of MEMORY_MIGRATIONS) {
      await this.#db.batch(migration.statements.map((statement) => this.#db.prepare(statement)));
    }
  }

  async append(record: MemoryRecordV1, expectedRevision: number): Promise<'created' | 'revision_conflict'> {
    validateMemoryRecord(record);
    if (record.revision !== expectedRevision + 1) return 'revision_conflict';
    const digest = await digestOf(record);
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO phase6_memory_records
             (memory_id, revision, category, stage, lifecycle, owner_brain_id, mission_id, subject,
              content_digest, digest, created_at, updated_at, record_json)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COALESCE(MAX(m.revision), 0) FROM phase6_memory_records m WHERE m.memory_id = ?) = ?`,
        )
        .bind(
          record.memory_id,
          record.revision,
          record.category,
          record.stage,
          record.lifecycle,
          record.owner_brain_id,
          record.mission_id,
          record.subject,
          record.content_digest,
          digest,
          record.created_at,
          record.updated_at,
          JSON.stringify(record),
          record.memory_id,
          expectedRevision,
        ),
    ]);
    const row = await this.#db
      .prepare('SELECT memory_id, revision, mission_id, digest, record_json FROM phase6_memory_records WHERE memory_id = ? AND revision = ?')
      .bind(record.memory_id, record.revision)
      .first<RecordRow>();
    if (!row) return 'revision_conflict';
    return row.digest === digest ? 'created' : 'revision_conflict';
  }

  async get(memoryId: string): Promise<MemoryRecordV1 | null> {
    const row = await this.#db
      .prepare('SELECT memory_id, revision, mission_id, digest, record_json FROM phase6_memory_records WHERE memory_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(memoryId)
      .first<RecordRow>();
    return row ? await this.#verified(row, memoryId) : null;
  }

  async revisions(memoryId: string): Promise<MemoryRecordV1[]> {
    const result = await this.#db
      .prepare('SELECT memory_id, revision, mission_id, digest, record_json FROM phase6_memory_records WHERE memory_id = ? ORDER BY revision ASC')
      .bind(memoryId)
      .all<RecordRow>();
    const out: MemoryRecordV1[] = [];
    for (const row of result.results) out.push(await this.#verified(row, memoryId));
    return out;
  }

  async appendSource(source: MemorySourceV1): Promise<'created' | 'duplicate'> {
    validateMemorySource(source);
    const [result] = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO phase6_memory_sources
             (memory_id, revision, source_digest, root_digest, kind, ref, producer_kind, producer_id,
              model_id, provider, mission_id, task_id, observed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (memory_id, revision, source_digest) DO NOTHING`,
        )
        .bind(
          source.memory_id,
          source.revision,
          source.source_digest,
          source.root_digest,
          source.kind,
          source.ref,
          source.producer_kind,
          source.producer_id,
          source.model_id,
          source.provider,
          source.mission_id,
          source.task_id,
          source.observed_at,
        ),
    ]);
    const row = await this.#db
      .prepare(
        `SELECT memory_id, revision, source_digest, root_digest, kind, ref, producer_kind, producer_id,
                model_id, provider, mission_id, task_id, observed_at
           FROM phase6_memory_sources WHERE memory_id = ? AND revision = ? AND source_digest = ?`,
      )
      .bind(source.memory_id, source.revision, source.source_digest)
      .first<MemorySourceRow>();
    if (!row) throw corrupt(source.memory_id, source.revision, 'source row missing after insert');
    if (row.root_digest !== source.root_digest || row.producer_id !== source.producer_id || row.ref !== source.ref) {
      throw new HierarchyError('revision_conflict', `source ${source.source_digest} exists with another payload`, {
        memory_id: source.memory_id,
        revision: source.revision,
      });
    }
    return extractedChanges(result) === 0 ? 'duplicate' : 'created';
  }

  async sources(memoryId: string, revision?: number): Promise<MemorySourceV1[]> {
    const sql = revision === undefined
      ? `SELECT memory_id, revision, source_digest, root_digest, kind, ref, producer_kind, producer_id,
                model_id, provider, mission_id, task_id, observed_at
           FROM phase6_memory_sources WHERE memory_id = ? ORDER BY revision ASC, source_digest ASC`
      : `SELECT memory_id, revision, source_digest, root_digest, kind, ref, producer_kind, producer_id,
                model_id, provider, mission_id, task_id, observed_at
           FROM phase6_memory_sources WHERE memory_id = ? AND revision = ? ORDER BY source_digest ASC`;
    const statement = this.#db.prepare(sql);
    const bound = revision === undefined ? statement.bind(memoryId) : statement.bind(memoryId, revision);
    const result = await bound.all<MemorySourceRow>();
    return result.results.map((row) => ({
      memory_id: row.memory_id,
      revision: row.revision,
      source_digest: row.source_digest,
      root_digest: row.root_digest,
      kind: row.kind as MemorySourceKind,
      ref: row.ref,
      producer_kind: row.producer_kind as MemoryProducerKind,
      producer_id: row.producer_id,
      model_id: row.model_id ?? null,
      provider: row.provider ?? null,
      mission_id: row.mission_id,
      task_id: row.task_id ?? null,
      observed_at: row.observed_at,
    }));
  }

  #filterClauses(filter: MemoryFilter): { clauses: string[]; params: unknown[] } {
    const clauses = ['m.revision = (SELECT MAX(x.revision) FROM phase6_memory_records x WHERE x.memory_id = m.memory_id)'];
    const params: unknown[] = [];
    if (filter.category) {
      clauses.push('m.category = ?');
      params.push(filter.category);
    }
    if (filter.lifecycle) {
      clauses.push('m.lifecycle = ?');
      params.push(filter.lifecycle);
    }
    if (filter.stage) {
      clauses.push('m.stage = ?');
      params.push(filter.stage);
    }
    if (filter.owner_brain_id) {
      clauses.push('m.owner_brain_id = ?');
      params.push(filter.owner_brain_id);
    }
    if (filter.mission_id) {
      clauses.push('m.mission_id = ?');
      params.push(filter.mission_id);
    }
    if (filter.subject) {
      clauses.push('m.subject = ?');
      params.push(filter.subject);
    }
    if (!filter.include_tombstoned) {
      clauses.push('NOT EXISTS (SELECT 1 FROM phase6_memory_tombstones t WHERE t.memory_id = m.memory_id)');
    }
    return { clauses, params };
  }

  async #countWhere(clauses: string[], params: unknown[]): Promise<number> {
    const row = await this.#db
      .prepare(`SELECT COUNT(*) AS n FROM phase6_memory_records m WHERE ${clauses.join(' AND ')}`)
      .bind(...params)
      .first<{ n: number | string }>();
    return Number(row?.n ?? 0);
  }

  /**
   * Complete listing. Without a filter limit every matching record is read,
   * page by page; with one the caller gets that page and nothing is claimed
   * about the rest (use `count()` or `listPage()` for the exact total).
   */
  async list(filter: MemoryFilter = {}): Promise<MemoryRecordV1[]> {
    if (filter.limit !== undefined) return (await this.listPage(filter, null)).records;
    const all: MemoryRecordV1[] = [];
    let page = await this.listPage(filter, null);
    all.push(...page.records);
    while (page.next_cursor !== null && all.length < page.total) {
      page = await this.listPage(filter, page.next_cursor);
      all.push(...page.records);
    }
    return all;
  }

  async listPage(filter: MemoryFilter = {}, cursor: string | null = null): Promise<MemoryPage> {
    const { clauses, params } = this.#filterClauses(filter);
    const total = await this.#countWhere(clauses, params);
    const pageClauses = [...clauses];
    const pageParams = [...params];
    if (cursor !== null) {
      pageClauses.push('m.memory_id > ?');
      pageParams.push(validateMemoryCursor(cursor));
    }
    const size = memoryPageSize(filter.limit);
    const result = await this.#db
      .prepare(
        `SELECT m.memory_id, m.revision, m.mission_id, m.digest, m.record_json FROM phase6_memory_records m
         WHERE ${pageClauses.join(' AND ')}
         ORDER BY m.memory_id ASC LIMIT ?`,
      )
      .bind(...pageParams, size)
      .all<RecordRow>();
    const records: MemoryRecordV1[] = [];
    for (const row of result.results) records.push(await this.#verified(row, row.memory_id));
    const last = records.at(-1);
    return {
      records,
      total,
      next_cursor: result.results.length === size && last ? last.memory_id : null,
    };
  }

  async count(filter: MemoryFilter = {}): Promise<number> {
    const { clauses, params } = this.#filterClauses(filter);
    return this.#countWhere(clauses, params);
  }

  async appendTombstone(tombstone: MemoryTombstoneV1): Promise<'created' | 'duplicate'> {
    const digest = await digestOf(tombstone);
    const [inserted] = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO phase6_memory_tombstones
             (tombstone_id, memory_id, last_revision, reason, record_digest, granted_by, tombstoned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .bind(
          tombstone.tombstone_id,
          tombstone.memory_id,
          tombstone.last_revision,
          tombstone.reason,
          tombstone.record_digest,
          tombstone.granted_by,
          tombstone.tombstoned_at,
        ),
      // A digest row exists only for the payload that is actually stored, so a
      // losing concurrent insert cannot leave a digest describing nothing.
      this.#db
        .prepare(
          `INSERT INTO phase6_memory_tombstone_digests (tombstone_id, memory_id, digest)
           SELECT ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM phase6_memory_tombstone_digests d WHERE d.tombstone_id = ?)
             AND EXISTS (
               SELECT 1 FROM phase6_memory_tombstones t
               WHERE t.tombstone_id = ? AND t.memory_id = ? AND t.last_revision = ?
                 AND t.reason = ? AND t.record_digest = ? AND t.granted_by = ? AND t.tombstoned_at = ?
             )`,
        )
        .bind(
          tombstone.tombstone_id,
          tombstone.memory_id,
          digest,
          tombstone.tombstone_id,
          tombstone.tombstone_id,
          tombstone.memory_id,
          tombstone.last_revision,
          tombstone.reason,
          tombstone.record_digest,
          tombstone.granted_by,
          tombstone.tombstoned_at,
        ),
    ]);
    const changes = extractedChanges(inserted);
    if (changes === null) {
      throw new HierarchyError('recovery_rejected', 'the driver reported no write count for the tombstone insert, so creation cannot be told from a duplicate');
    }
    const row =
      (await this.#db
        .prepare(`${TOMBSTONE_SELECT} WHERE tombstone_id = ?`)
        .bind(tombstone.tombstone_id)
        .first<MemoryTombstoneV1>()) ??
      (await this.#db
        .prepare(`${TOMBSTONE_SELECT} WHERE memory_id = ?`)
        .bind(tombstone.memory_id)
        .first<MemoryTombstoneV1>());
    if (!row) {
      throw new HierarchyError('recovery_rejected', `tombstone ${tombstone.tombstone_id} insert was not visible on read-back`);
    }
    const difference = tombstoneDifference(row, tombstone);
    if (difference !== null) {
      throw new HierarchyError(
        'revision_conflict',
        `memory ${tombstone.memory_id} already carries tombstone ${row.tombstone_id} with a different ${difference}`,
      );
    }
    const stored = await this.#db
      .prepare('SELECT memory_id, digest FROM phase6_memory_tombstone_digests WHERE tombstone_id = ?')
      .bind(row.tombstone_id)
      .first<{ memory_id: string; digest: string }>();
    if (!stored) {
      // A row written before migration 0002 has no digest record; its identity was
      // verified field by field above, but a digest we never stored cannot be checked.
      if (changes > 0) throw corrupt(row.memory_id, null, 'tombstone was written without its digest record');
      return 'duplicate';
    }
    if (stored.memory_id !== row.memory_id) throw corrupt(row.memory_id, null, 'tombstone digest record names another memory');
    const recomputed = await digestOf(row);
    if (stored.digest !== recomputed || recomputed !== digest) {
      throw corrupt(row.memory_id, null, 'tombstone digest mismatch');
    }
    return changes > 0 ? 'created' : 'duplicate';
  }

  async getTombstone(memoryId: string): Promise<MemoryTombstoneV1 | null> {
    const row = await this.#db
      .prepare(`${TOMBSTONE_SELECT} WHERE memory_id = ? ORDER BY tombstoned_at ASC, tombstone_id ASC LIMIT 1`)
      .bind(memoryId)
      .first<MemoryTombstoneV1>();
    if (!row) return null;
    const stored = await this.#db
      .prepare('SELECT memory_id, digest FROM phase6_memory_tombstone_digests WHERE tombstone_id = ?')
      .bind(row.tombstone_id)
      .first<{ memory_id: string; digest: string }>();
    if (stored) {
      if (stored.memory_id !== row.memory_id) throw corrupt(memoryId, null, 'tombstone digest record names another memory');
      const recomputed = await digestOf(row);
      if (stored.digest !== recomputed) throw corrupt(memoryId, null, 'tombstone digest mismatch');
    }
    return row;
  }

  async #verified(row: RecordRow, hint: string): Promise<MemoryRecordV1> {
    let parsed: MemoryRecordV1;
    try {
      parsed = JSON.parse(row.record_json) as MemoryRecordV1;
    } catch {
      throw corrupt(hint || '?', null, 'record_json is not valid JSON');
    }
    const digest = await digestOf(parsed);
    if (digest !== row.digest) throw corrupt(parsed.memory_id ?? hint, parsed.revision ?? null, 'digest mismatch');
    if (
      parsed.memory_id !== row.memory_id ||
      parsed.revision !== row.revision ||
      parsed.mission_id !== row.mission_id
    ) {
      throw corrupt(row.memory_id, row.revision, 'row identity does not match the verified payload');
    }
    return parsed;
  }
}
