/**
 * Durable learning persistence (M2.6 §6, §13).
 *
 * Five append-only tables, one row per revision. The store reuses the M2.3
 * conventions rather than inventing new ones:
 *
 * - the payload digest decides idempotency (same id + same bytes = replay);
 * - knowledge and adaptation writes are CAS on `revision`;
 * - a write attributed to a mission can require the M2.3 lease fence, so a
 *   recovered worker with a stale lease cannot append learning state.
 *
 * No table here is mutable: a correction is a new row.
 */
import { digestOf } from '../durable/canonical.js';
import type { D1DatabaseLike, D1StatementLike } from '../durable/adapters/d1/adapter.js';
import type {
  AdaptationRecord,
  ExperimentRecord,
  ExperienceFilter,
  ExperienceRecord,
  KnowledgeFilter,
  KnowledgeRecord,
  KnowledgeTombstone,
  LearningStore,
  RewardRecord,
} from './contracts.js';
import { LearningError } from './errors.js';

export interface LearningMigration {
  version: string;
  statements: string[];
}

export const LEARNING_MIGRATIONS: LearningMigration[] = [
  {
    version: '0001_learning',
    statements: [
      `CREATE TABLE IF NOT EXISTS learning_experiences (
        experience_id TEXT PRIMARY KEY,
        mission_id    TEXT NOT NULL,
        brain_id      TEXT NOT NULL,
        kind          TEXT NOT NULL,
        outcome       TEXT NOT NULL,
        strategy_id   TEXT,
        quarantined   INTEGER NOT NULL,
        digest        TEXT NOT NULL,
        captured_at   TEXT NOT NULL,
        record_json   TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS learning_knowledge (
        memory_id   TEXT NOT NULL,
        revision    INTEGER NOT NULL,
        mission_id  TEXT NOT NULL,
        brain_id    TEXT NOT NULL,
        tier        TEXT NOT NULL,
        state       TEXT NOT NULL,
        subject     TEXT NOT NULL,
        digest      TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY (memory_id, revision)
      )`,
      `CREATE TABLE IF NOT EXISTS learning_tombstones (
        tombstone_id TEXT PRIMARY KEY,
        memory_id    TEXT NOT NULL,
        last_revision INTEGER NOT NULL,
        reason       TEXT NOT NULL,
        record_digest TEXT NOT NULL,
        tombstoned_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS learning_rewards (
        reward_id      TEXT PRIMARY KEY,
        mission_id     TEXT NOT NULL,
        brain_id       TEXT NOT NULL,
        subject_id     TEXT NOT NULL,
        domain         TEXT NOT NULL,
        policy_id      TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        aggregate      REAL,
        digest         TEXT NOT NULL,
        recorded_at    TEXT NOT NULL,
        record_json    TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS learning_adaptations (
        adaptation_id TEXT NOT NULL,
        revision      INTEGER NOT NULL,
        mission_id    TEXT NOT NULL,
        state         TEXT NOT NULL,
        target_kind   TEXT NOT NULL,
        risk          TEXT NOT NULL,
        config_digest TEXT NOT NULL,
        digest        TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        record_json   TEXT NOT NULL,
        PRIMARY KEY (adaptation_id, revision)
      )`,
      `CREATE TABLE IF NOT EXISTS learning_experiments (
        experiment_id TEXT NOT NULL,
        revision      INTEGER NOT NULL,
        mission_id    TEXT NOT NULL,
        state         TEXT NOT NULL,
        verdict       TEXT,
        digest        TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        record_json   TEXT NOT NULL,
        PRIMARY KEY (experiment_id, revision)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_learning_experiences_mission ON learning_experiences (mission_id, brain_id, captured_at)',
      'CREATE INDEX IF NOT EXISTS idx_learning_knowledge_mission ON learning_knowledge (mission_id, brain_id, tier)',
      'CREATE INDEX IF NOT EXISTS idx_learning_rewards_mission ON learning_rewards (mission_id, recorded_at)',
      'CREATE INDEX IF NOT EXISTS idx_learning_adaptations_mission ON learning_adaptations (mission_id, created_at)',
    ],
  },
];

interface RecordRow {
  digest: string;
  record_json: string;
}

export interface LeaseFence {
  mission_id: string;
  lease_id: string;
  fencing_token: number;
}

export class D1LearningStore implements LearningStore {
  readonly #db: D1DatabaseLike;
  readonly #now: () => string;
  readonly #fence: LeaseFence | null;

  constructor(db: D1DatabaseLike, options: { now?: () => string; fence?: LeaseFence | null } = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#fence = options.fence ?? null;
  }

  /** Bind this store to a lease so stale workers cannot append. */
  withFence(fence: LeaseFence | null): D1LearningStore {
    return new D1LearningStore(this.#db, { now: this.#now, fence });
  }

  async migrate(): Promise<void> {
    for (const migration of LEARNING_MIGRATIONS) {
      await this.#db.batch(migration.statements.map((statement) => this.#db.prepare(statement)));
    }
  }

  async #assertFence(): Promise<void> {
    if (!this.#fence) return;
    const row = await this.#db
      .prepare(
        `SELECT lease_id, fencing_token, expires_at FROM execution_leases
         WHERE mission_id = ? AND lease_id = ? AND fencing_token = ? AND expires_at > ?`,
      )
      .bind(this.#fence.mission_id, this.#fence.lease_id, this.#fence.fencing_token, this.#now())
      .first<{ lease_id: string; fencing_token: number; expires_at: string }>();
    if (!row) throw new LearningError('guard_violation', 'learning write refused: lease fence is not held');
  }

  async appendExperience(record: ExperienceRecord): Promise<'created' | 'duplicate'> {
    const digest = await digestOf(record);
    const existing = await this.#readDigest('learning_experiences', 'experience_id', record.experience_id);
    if (existing) {
      if (existing.digest !== digest) {
        throw new LearningError('conflict', `experience ${record.experience_id} exists with a different payload`);
      }
      return 'duplicate';
    }
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_experiences
             (experience_id, mission_id, brain_id, kind, outcome, strategy_id, quarantined, digest, captured_at, record_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (experience_id) DO NOTHING`,
        )
        .bind(
          record.experience_id,
          record.mission_id,
          record.brain_id,
          record.kind,
          record.outcome,
          record.strategy_id,
          record.quarantined ? 1 : 0,
          digest,
          record.captured_at,
          JSON.stringify(record),
        ),
    ]);
    const row = await this.#readDigest('learning_experiences', 'experience_id', record.experience_id);
    if (!row) throw new LearningError('storage_failure', 'experience insert was not visible on read-back');
    return 'created';
  }

  async getExperience(experienceId: string): Promise<ExperienceRecord | null> {
    const row = await this.#readRow('learning_experiences', 'experience_id', experienceId);
    return row ? (JSON.parse(row.record_json) as ExperienceRecord) : null;
  }

  async listExperiences(filter: ExperienceFilter): Promise<ExperienceRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.mission_id) {
      clauses.push('mission_id = ?');
      params.push(filter.mission_id);
    }
    if (filter.brain_id) {
      clauses.push('brain_id = ?');
      params.push(filter.brain_id);
    }
    if (filter.outcome) {
      clauses.push('outcome = ?');
      params.push(filter.outcome);
    }
    if (filter.kind) {
      clauses.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.strategy_id) {
      clauses.push('strategy_id = ?');
      params.push(filter.strategy_id);
    }
    if (!filter.include_quarantined) clauses.push('quarantined = 0');
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await this.#db
      .prepare(`SELECT record_json FROM learning_experiences ${where} ORDER BY captured_at ASC, experience_id ASC LIMIT ?`)
      .bind(...params, limit)
      .all<{ record_json: string }>();
    return result.results
      .map((row) => JSON.parse(row.record_json) as ExperienceRecord)
      .filter((record) => (filter.capability_id ? record.capability_ids.includes(filter.capability_id) : true))
      .filter((record) => (filter.captured_after ? record.captured_at >= filter.captured_after : true))
      .filter((record) => (filter.captured_before ? record.captured_at <= filter.captured_before : true));
  }

  async appendKnowledgeRevision(record: KnowledgeRecord, expectedRevision: number): Promise<'created' | 'revision_conflict'> {
    const digest = await digestOf(record);
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_knowledge
             (memory_id, revision, mission_id, brain_id, tier, state, subject, digest, created_at, updated_at, record_json)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COALESCE(MAX(k.revision), 0) FROM learning_knowledge k WHERE k.memory_id = ?) = ?`,
        )
        .bind(
          record.memory_id,
          record.revision,
          record.mission_id,
          record.brain_id,
          record.tier,
          record.state,
          record.subject,
          digest,
          record.created_at,
          record.updated_at,
          JSON.stringify(record),
          record.memory_id,
          expectedRevision,
        ),
    ]);
    const row = await this.#db
      .prepare('SELECT digest, record_json FROM learning_knowledge WHERE memory_id = ? AND revision = ?')
      .bind(record.memory_id, record.revision)
      .first<RecordRow>();
    if (row) return row.digest === digest ? 'created' : 'revision_conflict';
    return 'revision_conflict';
  }

  async getKnowledge(memoryId: string): Promise<KnowledgeRecord | null> {
    const tombstone = await this.#db
      .prepare('SELECT tombstone_id FROM learning_tombstones WHERE memory_id = ? LIMIT 1')
      .bind(memoryId)
      .first<{ tombstone_id: string }>();
    if (tombstone) return null;
    const row = await this.#db
      .prepare('SELECT record_json FROM learning_knowledge WHERE memory_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(memoryId)
      .first<{ record_json: string }>();
    return row ? (JSON.parse(row.record_json) as KnowledgeRecord) : null;
  }

  async listKnowledgeRevisions(memoryId: string): Promise<KnowledgeRecord[]> {
    const result = await this.#db
      .prepare('SELECT record_json FROM learning_knowledge WHERE memory_id = ? ORDER BY revision ASC')
      .bind(memoryId)
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as KnowledgeRecord);
  }

  async listKnowledge(filter: KnowledgeFilter): Promise<KnowledgeRecord[]> {
    const clauses = ['k.revision = (SELECT MAX(x.revision) FROM learning_knowledge x WHERE x.memory_id = k.memory_id)'];
    const params: unknown[] = [];
    if (filter.mission_id) {
      clauses.push('k.mission_id = ?');
      params.push(filter.mission_id);
    }
    if (filter.brain_id) {
      clauses.push('k.brain_id = ?');
      params.push(filter.brain_id);
    }
    if (filter.tier) {
      clauses.push('k.tier = ?');
      params.push(filter.tier);
    }
    if (filter.state) {
      clauses.push('k.state = ?');
      params.push(filter.state);
    }
    if (filter.subject) {
      clauses.push('k.subject = ?');
      params.push(filter.subject);
    }
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    const result = await this.#db
      .prepare(
        `SELECT k.record_json FROM learning_knowledge k
         WHERE ${clauses.join(' AND ')}
           AND NOT EXISTS (SELECT 1 FROM learning_tombstones t WHERE t.memory_id = k.memory_id)
         ORDER BY k.created_at ASC, k.memory_id ASC LIMIT ?`,
      )
      .bind(...params, limit)
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as KnowledgeRecord);
  }

  async appendTombstone(tombstone: KnowledgeTombstone): Promise<'created' | 'duplicate'> {
    const existing = await this.#db
      .prepare('SELECT record_digest FROM learning_tombstones WHERE tombstone_id = ?')
      .bind(tombstone.tombstone_id)
      .first<{ record_digest: string }>();
    if (existing) {
      if (existing.record_digest !== tombstone.record_digest) {
        throw new LearningError('conflict', `tombstone ${tombstone.tombstone_id} exists with a different payload`);
      }
      return 'duplicate';
    }
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_tombstones (tombstone_id, memory_id, last_revision, reason, record_digest, tombstoned_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tombstone_id) DO NOTHING`,
        )
        .bind(
          tombstone.tombstone_id,
          tombstone.memory_id,
          tombstone.last_revision,
          tombstone.reason,
          tombstone.record_digest,
          tombstone.tombstoned_at,
        ),
    ]);
    const row = await this.#db
      .prepare('SELECT record_digest FROM learning_tombstones WHERE tombstone_id = ?')
      .bind(tombstone.tombstone_id)
      .first<{ record_digest: string }>();
    if (!row) throw new LearningError('storage_failure', 'tombstone insert was not visible on read-back');
    return 'created';
  }

  async appendReward(record: RewardRecord): Promise<'created' | 'duplicate'> {
    const digest = await digestOf(record);
    const existing = await this.#readDigest('learning_rewards', 'reward_id', record.reward_id);
    if (existing) {
      if (existing.digest !== digest) throw new LearningError('conflict', `reward ${record.reward_id} exists with a different payload`);
      return 'duplicate';
    }
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_rewards
             (reward_id, mission_id, brain_id, subject_id, domain, policy_id, policy_version, aggregate, digest, recorded_at, record_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (reward_id) DO NOTHING`,
        )
        .bind(
          record.reward_id,
          record.mission_id,
          record.brain_id,
          record.subject_id,
          record.domain,
          record.policy_id,
          record.policy_version,
          record.aggregate,
          digest,
          record.recorded_at,
          JSON.stringify(record),
        ),
    ]);
    const row = await this.#readDigest('learning_rewards', 'reward_id', record.reward_id);
    if (!row) throw new LearningError('storage_failure', 'reward insert was not visible on read-back');
    return row.digest === digest ? 'created' : 'duplicate';
  }

  async getReward(rewardId: string): Promise<RewardRecord | null> {
    const row = await this.#readRow('learning_rewards', 'reward_id', rewardId);
    return row ? (JSON.parse(row.record_json) as RewardRecord) : null;
  }

  async listRewards(missionId: string, limit: number): Promise<RewardRecord[]> {
    const result = await this.#db
      .prepare('SELECT record_json FROM learning_rewards WHERE mission_id = ? ORDER BY recorded_at ASC, reward_id ASC LIMIT ?')
      .bind(missionId, Math.max(1, Math.min(limit, 1000)))
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as RewardRecord);
  }

  async appendAdaptation(record: AdaptationRecord, expectedRevision: number): Promise<'created' | 'revision_conflict'> {
    await this.#assertFence();
    const digest = await digestOf(record);
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_adaptations
             (adaptation_id, revision, mission_id, state, target_kind, risk, config_digest, digest, created_at, updated_at, record_json)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COALESCE(MAX(a.revision), 0) FROM learning_adaptations a WHERE a.adaptation_id = ?) = ?`,
        )
        .bind(
          record.adaptation_id,
          record.revision,
          record.mission_id,
          record.state,
          record.target_kind,
          record.risk,
          record.proposed_config.digest,
          digest,
          record.created_at,
          record.updated_at,
          JSON.stringify(record),
          record.adaptation_id,
          expectedRevision,
        ),
    ]);
    const row = await this.#db
      .prepare('SELECT digest FROM learning_adaptations WHERE adaptation_id = ? AND revision = ?')
      .bind(record.adaptation_id, record.revision)
      .first<{ digest: string }>();
    return row && row.digest === digest ? 'created' : 'revision_conflict';
  }

  async getAdaptation(adaptationId: string): Promise<AdaptationRecord | null> {
    const row = await this.#db
      .prepare('SELECT record_json FROM learning_adaptations WHERE adaptation_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(adaptationId)
      .first<{ record_json: string }>();
    return row ? (JSON.parse(row.record_json) as AdaptationRecord) : null;
  }

  async listAdaptationRevisions(adaptationId: string): Promise<AdaptationRecord[]> {
    const result = await this.#db
      .prepare('SELECT record_json FROM learning_adaptations WHERE adaptation_id = ? ORDER BY revision ASC')
      .bind(adaptationId)
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as AdaptationRecord);
  }

  async listAdaptations(missionId: string, limit: number): Promise<AdaptationRecord[]> {
    const result = await this.#db
      .prepare(
        `SELECT record_json FROM learning_adaptations a
         WHERE a.mission_id = ?
           AND a.revision = (SELECT MAX(x.revision) FROM learning_adaptations x WHERE x.adaptation_id = a.adaptation_id)
         ORDER BY a.created_at ASC, a.adaptation_id ASC LIMIT ?`,
      )
      .bind(missionId, Math.max(1, Math.min(limit, 1000)))
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as AdaptationRecord);
  }

  async appendExperimentRevision(record: ExperimentRecord, expectedRevision: number): Promise<'created' | 'revision_conflict'> {
    if (expectedRevision > 0) {
      const first = await this.#db
        .prepare('SELECT record_json FROM learning_experiments WHERE experiment_id = ? AND revision = 1')
        .bind(record.experiment_id)
        .first<{ record_json: string }>();
      if (first) {
        const frozen = (JSON.parse(first.record_json) as ExperimentRecord).guard_tolerance ?? null;
        if (frozen !== (record.guard_tolerance ?? null)) return 'revision_conflict';
      }
    }
    const digest = await digestOf(record);
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO learning_experiments
             (experiment_id, revision, mission_id, state, verdict, digest, created_at, updated_at, record_json)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COALESCE(MAX(e.revision), 0) FROM learning_experiments e WHERE e.experiment_id = ?) = ?`,
        )
        .bind(
          record.experiment_id,
          record.revision,
          record.mission_id,
          record.state,
          record.verdict,
          digest,
          record.created_at,
          record.updated_at,
          JSON.stringify(record),
          record.experiment_id,
          expectedRevision,
        ),
    ]);
    const row = await this.#db
      .prepare('SELECT digest FROM learning_experiments WHERE experiment_id = ? AND revision = ?')
      .bind(record.experiment_id, record.revision)
      .first<{ digest: string }>();
    return row && row.digest === digest ? 'created' : 'revision_conflict';
  }

  async getExperiment(experimentId: string): Promise<ExperimentRecord | null> {
    const row = await this.#db
      .prepare('SELECT record_json FROM learning_experiments WHERE experiment_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(experimentId)
      .first<{ record_json: string }>();
    return row ? (JSON.parse(row.record_json) as ExperimentRecord) : null;
  }

  async listExperiments(missionId: string, limit: number): Promise<ExperimentRecord[]> {
    const result = await this.#db
      .prepare(
        `SELECT record_json FROM learning_experiments e
         WHERE e.mission_id = ?
           AND e.revision = (SELECT MAX(x.revision) FROM learning_experiments x WHERE x.experiment_id = e.experiment_id)
         ORDER BY e.created_at ASC, e.experiment_id ASC LIMIT ?`,
      )
      .bind(missionId, Math.max(1, Math.min(limit, 1000)))
      .all<{ record_json: string }>();
    return result.results.map((row) => JSON.parse(row.record_json) as ExperimentRecord);
  }

  async #readDigest(table: string, key: string, id: string): Promise<{ digest: string } | null> {
    return this.#db.prepare(`SELECT digest FROM ${table} WHERE ${key} = ?`).bind(id).first<{ digest: string }>();
  }

  async #readRow(table: string, key: string, id: string): Promise<RecordRow | null> {
    return this.#db.prepare(`SELECT digest, record_json FROM ${table} WHERE ${key} = ?`).bind(id).first<RecordRow>();
  }

  async #countRows(table: string, key: string, id: string): Promise<number> {
    const row = await this.#db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${key} = ?`).bind(id).first<{ n: number }>();
    return row?.n ?? 0;
  }
}

/** Read-only helper for tests and operators: table names are fixed, never caller input. */
export const LEARNING_TABLES = [
  'learning_experiences',
  'learning_knowledge',
  'learning_tombstones',
  'learning_rewards',
  'learning_adaptations',
  'learning_experiments',
] as const;
