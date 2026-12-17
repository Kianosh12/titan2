/**
 * L2 — D1-compatible persistence adapter (M2.3).
 *
 * The adapter accepts any object shaped like a D1 database (`prepare`/`batch`),
 * so the same code runs against a local D1 instance and against a test double
 * that forwards to it over HTTP. Vendor-specific SQL stays in this file.
 *
 * Atomicity comes from `batch()`: D1 executes a batch as one transaction. The
 * adapter never uses `changes()` to decide success; it re-reads the mission row
 * and compares the revision and commit token it wrote.
 */

import type {
  CommitOutcome,
  CommitRequest,
  DurablePersistence,
  ExecutionLease,
  IdempotencyRecord,
  JournalEvent,
  JournalReadOptions,
  LeaseRenewRequest,
  LeaseRequest,
  MissionSnapshot,
  RecoveryMetadata,
  StoredCheckpoint,
} from '../../contracts.js';
import { MAX_LEASE_RENEWALS, MAX_LEASE_TTL_MS } from '../../contracts.js';
import { pageLimit } from '../../journal.js';
import { fail, ok, type DurableResult } from '../../errors.js';
import { DURABLE_MIGRATIONS } from './migrations.js';

/** The subset of the D1 API this adapter uses. */
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface D1BatchResult {
  success: boolean;
  results?: unknown[];
  /** Driver metadata; `changes` is the number of rows the statement wrote. */
  meta?: Record<string, unknown>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<D1BatchResult[]>;
}

/** M2.0 established that D1 rejects statements with more than 100 bound parameters. */
export const D1_MAX_PARAMETERS = 100;

interface MissionRow {
  mission_id: string;
  revision: number;
  commit_token: string;
  state: string;
  plan_version: number;
  next_unit_index: number;
  brain_id: string;
  updated_at: string;
}

interface CheckpointRow {
  checkpoint_id: string;
  mission_id: string;
  revision: number;
  sequence: number;
  idempotency_key: string;
  commit_token: string;
  schema_version: string;
  contract_version: string;
  envelope_json: string;
  digest: string;
}

interface EventRow {
  event_id: string;
  mission_id: string;
  revision: number;
  sequence: number;
  event_kind: string;
  event_type: string;
  stage_id: string | null;
  brain_id: string;
  correlation_id: string;
  idempotency_key: string | null;
  recorded_at: string;
  logical_sequence: number;
  payload_json: string;
  schema_version: string;
}

interface IdempotencyRow {
  mission_id: string;
  idempotency_key: string;
  plan_version: number;
  unit_index: number;
  stage_id: string;
  payload_digest: string;
  checkpoint_id: string;
  commit_token: string;
  revision: number;
  sequence: number;
  created_at: string;
}

interface LeaseRow {
  mission_id: string;
  lease_id: string;
  owner_id: string;
  fencing_token: number;
  revision: number;
  acquired_at: string;
  expires_at: string;
  renewals: number;
}

interface RecoveryRow {
  mission_id: string;
  request_id: string;
  state: string;
  attempts: number;
  checkpoint_id: string | null;
  reasons_json: string;
  updated_at: string;
}

const FENCE_SQL =
  'EXISTS (SELECT 1 FROM execution_leases l WHERE l.mission_id = ? AND l.lease_id = ? AND l.fencing_token = ? AND l.expires_at > ?)';

const HEAD_SQL = 'EXISTS (SELECT 1 FROM missions m WHERE m.mission_id = ? AND m.revision = ? AND m.commit_token = ?)';

function assertParameterLimit(statement: string, values: readonly unknown[]): void {
  if (values.length > D1_MAX_PARAMETERS) {
    throw new Error(`D1 statement binds ${values.length} parameters; the limit is ${D1_MAX_PARAMETERS}: ${statement}`);
  }
}

export class D1DurablePersistence implements DurablePersistence {
  readonly backend = 'l2-d1-local';
  readonly durable = true;

  readonly #db: D1DatabaseLike;
  readonly #now: () => string;

  constructor(db: D1DatabaseLike, options: { now?: () => string } = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async migrate(): Promise<DurableResult<{ statements: number }>> {
    const statements = DURABLE_MIGRATIONS.flatMap((migration) =>
      migration.statements.map((statement) => ({ version: migration.version, statement })),
    );
    try {
      await this.#db.batch(statements.map((entry) => this.#db.prepare(entry.statement)));
      return ok({ statements: statements.length });
    } catch (error) {
      return fail('storage_failure', `migration failed: ${(error as Error).message}`);
    }
  }

  async createMission(mission: MissionSnapshot): Promise<DurableResult<MissionSnapshot>> {
    const existing = await this.loadMission(mission.mission_id);
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      return fail('revision_conflict', `mission ${mission.mission_id} already exists`);
    }
    try {
      await this.#db
        .prepare(
          `INSERT INTO missions (mission_id, revision, commit_token, state, plan_version, next_unit_index, brain_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          mission.mission_id,
          mission.revision,
          mission.commit_token,
          mission.state,
          mission.plan_version,
          mission.next_unit_index,
          mission.brain_id,
          mission.updated_at,
        )
        .all();
    } catch (error) {
      return fail('storage_failure', `could not create mission: ${(error as Error).message}`);
    }
    return ok({ ...mission });
  }

  async loadMission(missionId: string): Promise<DurableResult<MissionSnapshot | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT mission_id, revision, commit_token, state, plan_version, next_unit_index, brain_id, updated_at
           FROM missions WHERE mission_id = ?`,
        )
        .bind(missionId)
        .first<MissionRow>();
      return ok(row === null ? null : mapMission(row));
    } catch (error) {
      return fail('storage_failure', `could not read mission: ${(error as Error).message}`);
    }
  }

  async commit(request: CommitRequest): Promise<DurableResult<CommitOutcome>> {
    const statements: D1StatementLike[] = [];
    const now = this.#now();
    try {
      // S1 — compare-and-swap on the mission head, guarded by the key, the
      // token and the lease fence.
      statements.push(
        this.#db
          .prepare(
            `UPDATE missions
             SET revision = revision + 1, commit_token = ?, state = ?, plan_version = ?, next_unit_index = ?, updated_at = ?
             WHERE mission_id = ? AND revision = ?
               AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE mission_id = ? AND idempotency_key = ?)
               AND NOT EXISTS (SELECT 1 FROM commit_tokens WHERE commit_token = ?)
               AND ${FENCE_SQL}`,
          )
          .bind(
            request.commit_token,
            request.progress.state,
            request.progress.plan_version,
            request.progress.next_unit_index,
            request.progress.updated_at,
            request.mission_id,
            request.expected_revision,
            request.mission_id,
            request.idempotency.idempotency_key,
            request.commit_token,
            request.mission_id,
            request.lease.lease_id,
            request.lease.fencing_token,
            now,
          ),
      );

      // S2 — checkpoint, only if S1 landed.
      statements.push(
        this.#db
          .prepare(
            `INSERT INTO checkpoints
               (checkpoint_id, mission_id, revision, sequence, idempotency_key, commit_token,
                schema_version, contract_version, envelope_json, digest, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE ${HEAD_SQL}`,
          )
          .bind(
            request.checkpoint.checkpoint_id,
            request.checkpoint.mission_id,
            request.checkpoint.revision,
            request.checkpoint.sequence,
            request.checkpoint.idempotency_key,
            request.checkpoint.commit_token,
            request.checkpoint.schema_version,
            request.checkpoint.contract_version,
            request.checkpoint.envelope_json,
            request.checkpoint.digest,
            now,
            request.mission_id,
            request.expected_revision + 1,
            request.commit_token,
          ),
      );

      // S3 — journal events, same fence.
      for (const event of request.events) {
        statements.push(
          this.#db
            .prepare(
              `INSERT INTO mission_events
                 (event_id, mission_id, revision, sequence, event_kind, event_type, stage_id, brain_id,
                  correlation_id, idempotency_key, recorded_at, logical_sequence, payload_json, schema_version)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE ${HEAD_SQL}`,
            )
            .bind(
              event.event_id,
              event.mission_id,
              event.revision,
              event.sequence,
              event.event_kind,
              event.event_type,
              event.stage_id,
              event.brain_id,
              event.correlation_id,
              event.idempotency_key,
              event.recorded_at,
              event.logical_sequence,
              JSON.stringify(event.payload),
              event.schema_version,
              request.mission_id,
              request.expected_revision + 1,
              request.commit_token,
            ),
        );
      }

      // S4 — idempotency record.
      statements.push(
        this.#db
          .prepare(
            `INSERT INTO idempotency_records
               (mission_id, idempotency_key, plan_version, unit_index, stage_id, payload_digest,
                checkpoint_id, commit_token, revision, sequence, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE ${HEAD_SQL}`,
          )
          .bind(
            request.idempotency.mission_id,
            request.idempotency.idempotency_key,
            request.idempotency.plan_version,
            request.idempotency.unit_index,
            request.idempotency.stage_id,
            request.idempotency.payload_digest,
            request.idempotency.checkpoint_id,
            request.idempotency.commit_token,
            request.idempotency.revision,
            request.idempotency.sequence,
            request.idempotency.created_at,
            request.mission_id,
            request.expected_revision + 1,
            request.commit_token,
          ),
      );

      // S5 — consume the commit token.
      statements.push(
        this.#db
          .prepare(
            `INSERT INTO commit_tokens (commit_token, mission_id, created_at)
             SELECT ?, ?, ? WHERE ${HEAD_SQL}`,
          )
          .bind(request.commit_token, request.mission_id, now, request.mission_id, request.expected_revision + 1, request.commit_token),
      );

      // S6 — recovery metadata travels in the same commit, never beside it.
      if (request.recovery !== undefined) {
        statements.push(
          this.#db
            .prepare(
              `INSERT INTO recovery_metadata (mission_id, request_id, state, attempts, checkpoint_id, reasons_json, updated_at)
               SELECT ?, ?, ?, ?, ?, ?, ?
               WHERE ${HEAD_SQL}
               ON CONFLICT (mission_id) DO UPDATE SET
                 request_id = excluded.request_id,
                 state = excluded.state,
                 attempts = excluded.attempts,
                 checkpoint_id = excluded.checkpoint_id,
                 reasons_json = excluded.reasons_json,
                 updated_at = excluded.updated_at`,
            )
            .bind(
              request.recovery.mission_id,
              request.recovery.request_id,
              request.recovery.state,
              request.recovery.attempts,
              request.recovery.checkpoint_id,
              JSON.stringify(request.recovery.reasons),
              request.recovery.updated_at,
              request.mission_id,
              request.expected_revision + 1,
              request.commit_token,
            ),
        );
      }

      // Every statement above binds at most 18 parameters, well under the
      // 100-parameter D1 limit established by M2.0. The compliance suite also
      // counts them on a recording database.
      await this.#db.batch(statements);
    } catch (error) {
      return fail('storage_failure', `commit batch failed: ${(error as Error).message}`);
    }

    // Verify with a read, not with `changes()`.
    const mission = await this.loadMission(request.mission_id);
    if (!mission.ok) return mission;
    const row = mission.value;
    if (row !== null && row.revision === request.expected_revision + 1 && row.commit_token === request.commit_token) {
      return ok({ kind: 'committed', revision: row.revision });
    }

    const idempotency = await this.getIdempotency(request.mission_id, request.idempotency.idempotency_key);
    if (idempotency.ok && idempotency.value !== null) {
      return ok({ kind: 'conflict', reason: 'duplicate_key', revision: row?.revision ?? null });
    }
    if (row !== null && row.revision !== request.expected_revision) {
      return ok({ kind: 'conflict', reason: 'stale_revision', revision: row.revision });
    }
    const lease = await this.readLease(request.mission_id);
    if (lease.ok) {
      if (lease.value === null || lease.value.lease_id !== request.lease.lease_id) {
        return ok({ kind: 'conflict', reason: 'fence_violation', revision: row?.revision ?? null });
      }
      if (lease.value.fencing_token !== request.lease.fencing_token) {
        return ok({ kind: 'conflict', reason: 'fence_violation', revision: row?.revision ?? null });
      }
      if (Date.parse(lease.value.expires_at) <= Date.parse(now)) {
        return ok({ kind: 'conflict', reason: 'lease_expired', revision: row?.revision ?? null });
      }
    }
    return ok({ kind: 'conflict', reason: 'commit_token_consumed', revision: row?.revision ?? null });
  }

  async readCheckpoint(missionId: string, checkpointId: string): Promise<DurableResult<StoredCheckpoint | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT checkpoint_id, mission_id, revision, sequence, idempotency_key, commit_token,
                  schema_version, contract_version, envelope_json, digest
           FROM checkpoints WHERE mission_id = ? AND checkpoint_id = ?`,
        )
        .bind(missionId, checkpointId)
        .first<CheckpointRow>();
      return ok(row === null ? null : mapCheckpoint(row));
    } catch (error) {
      return fail('storage_failure', `could not read checkpoint: ${(error as Error).message}`);
    }
  }

  async latestCheckpoint(missionId: string): Promise<DurableResult<StoredCheckpoint | null>> {
    const list = await this.listCheckpoints(missionId, 1);
    if (!list.ok) return list;
    return ok(list.value[0] ?? null);
  }

  async listCheckpoints(missionId: string, limit = 100): Promise<DurableResult<StoredCheckpoint[]>> {
    try {
      const result = await this.#db
        .prepare(
          `SELECT checkpoint_id, mission_id, revision, sequence, idempotency_key, commit_token,
                  schema_version, contract_version, envelope_json, digest
           FROM checkpoints WHERE mission_id = ? ORDER BY sequence DESC LIMIT ?`,
        )
        .bind(missionId, pageLimit(limit))
        .all<CheckpointRow>();
      return ok(result.results.map(mapCheckpoint));
    } catch (error) {
      return fail('storage_failure', `could not list checkpoints: ${(error as Error).message}`);
    }
  }

  async readJournal(missionId: string, options: JournalReadOptions = {}): Promise<DurableResult<JournalEvent[]>> {
    try {
      const result = await this.#db
        .prepare(
          `SELECT event_id, mission_id, revision, sequence, event_kind, event_type, stage_id, brain_id,
                  correlation_id, idempotency_key, recorded_at, logical_sequence, payload_json, schema_version
           FROM mission_events WHERE mission_id = ? AND sequence >= ?
           ORDER BY sequence ASC LIMIT ?`,
        )
        .bind(missionId, options.from_sequence ?? 1, pageLimit(options.limit))
        .all<EventRow>();
      return ok(result.results.map(mapEvent));
    } catch (error) {
      return fail('storage_failure', `could not read journal: ${(error as Error).message}`);
    }
  }

  async lastJournalSequence(missionId: string): Promise<DurableResult<number>> {
    try {
      const row = await this.#db
        .prepare('SELECT COALESCE(MAX(sequence), 0) AS head FROM mission_events WHERE mission_id = ?')
        .bind(missionId)
        .first<{ head: number }>();
      return ok(row?.head ?? 0);
    } catch (error) {
      return fail('storage_failure', `could not read journal head: ${(error as Error).message}`);
    }
  }

  async getIdempotency(missionId: string, key: string): Promise<DurableResult<IdempotencyRecord | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT mission_id, idempotency_key, plan_version, unit_index, stage_id, payload_digest,
                  checkpoint_id, commit_token, revision, sequence, created_at
           FROM idempotency_records WHERE mission_id = ? AND idempotency_key = ?`,
        )
        .bind(missionId, key)
        .first<IdempotencyRow>();
      return ok(row === null ? null : mapIdempotency(row));
    } catch (error) {
      return fail('storage_failure', `could not read idempotency record: ${(error as Error).message}`);
    }
  }

  async readLease(missionId: string): Promise<DurableResult<ExecutionLease | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT mission_id, lease_id, owner_id, fencing_token, revision, acquired_at, expires_at, renewals
           FROM execution_leases WHERE mission_id = ?`,
        )
        .bind(missionId)
        .first<LeaseRow>();
      return ok(row === null ? null : mapLease(row));
    } catch (error) {
      return fail('storage_failure', `could not read lease: ${(error as Error).message}`);
    }
  }

  async acquireLease(request: LeaseRequest): Promise<DurableResult<ExecutionLease>> {
    if (request.ttl_ms < 1 || request.ttl_ms > MAX_LEASE_TTL_MS) {
      return fail('invalid_input', `lease ttl must be between 1 and ${MAX_LEASE_TTL_MS} ms`);
    }
    const revision = await this.loadMission(request.mission_id);
    if (!revision.ok) return revision;
    if (revision.value === null) return fail('not_found', `mission ${request.mission_id} does not exist`);
    const expiresAt = new Date(Date.parse(request.now) + request.ttl_ms).toISOString();
    try {
      await this.#db.batch([
        this.#db
          .prepare(
            `UPDATE execution_leases
             SET lease_id = ?, owner_id = ?, fencing_token = fencing_token + 1,
                 revision = ?, acquired_at = ?, expires_at = ?, renewals = 0
             WHERE mission_id = ? AND (owner_id = ? OR expires_at <= ?)`,
          )
          .bind(
            request.lease_id,
            request.owner_id,
            revision.value.revision,
            request.now,
            expiresAt,
            request.mission_id,
            request.owner_id,
            request.now,
          ),
        this.#db
          .prepare(
            `INSERT INTO execution_leases (mission_id, lease_id, owner_id, fencing_token, revision, acquired_at, expires_at, renewals)
             SELECT ?, ?, ?, 1, ?, ?, ?, 0
             WHERE NOT EXISTS (SELECT 1 FROM execution_leases WHERE mission_id = ?)`,
          )
          .bind(
            request.mission_id,
            request.lease_id,
            request.owner_id,
            revision.value.revision,
            request.now,
            expiresAt,
            request.mission_id,
          ),
      ]);
    } catch (error) {
      return fail('storage_failure', `lease acquisition failed: ${(error as Error).message}`);
    }
    const lease = await this.readLease(request.mission_id);
    if (!lease.ok) return lease;
    if (lease.value === null || lease.value.lease_id !== request.lease_id || lease.value.owner_id !== request.owner_id) {
      return fail('lease_conflict', 'another holder owns a live lease on this mission');
    }
    return ok(lease.value);
  }

  async renewLease(request: LeaseRenewRequest): Promise<DurableResult<ExecutionLease>> {
    const ttl = Math.min(request.ttl_ms, MAX_LEASE_TTL_MS);
    const expiresAt = new Date(Date.parse(request.now) + ttl).toISOString();
    try {
      await this.#db
        .prepare(
          `UPDATE execution_leases
           SET expires_at = ?, renewals = renewals + 1
           WHERE mission_id = ? AND lease_id = ? AND fencing_token = ? AND expires_at > ? AND renewals < ?`,
        )
        .bind(
          expiresAt,
          request.mission_id,
          request.lease_id,
          request.fencing_token,
          request.now,
          Math.min(request.max_renewals, MAX_LEASE_RENEWALS),
        )
        .all();
    } catch (error) {
      return fail('storage_failure', `lease renewal failed: ${(error as Error).message}`);
    }
    const lease = await this.readLease(request.mission_id);
    if (!lease.ok) return lease;
    if (lease.value === null || lease.value.lease_id !== request.lease_id) {
      return fail('lease_conflict', 'lease is not held by this holder');
    }
    if (lease.value.fencing_token !== request.fencing_token) {
      return fail('fence_violation', 'a newer lease holder exists');
    }
    if (lease.value.renewals === 0 || Date.parse(lease.value.expires_at) <= Date.parse(request.now)) {
      return fail('lease_expired', 'lease expired before renewal');
    }
    return ok(lease.value);
  }

  async releaseLease(missionId: string, leaseId: string): Promise<DurableResult<{ released: boolean }>> {
    try {
      await this.#db
        .prepare('DELETE FROM execution_leases WHERE mission_id = ? AND lease_id = ?')
        .bind(missionId, leaseId)
        .all();
    } catch (error) {
      return fail('storage_failure', `lease release failed: ${(error as Error).message}`);
    }
    const lease = await this.readLease(missionId);
    if (!lease.ok) return lease;
    return ok({ released: lease.value === null });
  }

  async readRecovery(missionId: string): Promise<DurableResult<RecoveryMetadata | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT mission_id, request_id, state, attempts, checkpoint_id, reasons_json, updated_at
           FROM recovery_metadata WHERE mission_id = ?`,
        )
        .bind(missionId)
        .first<RecoveryRow>();
      if (row === null) return ok(null);
      return ok({
        mission_id: row.mission_id,
        request_id: row.request_id,
        state: row.state as RecoveryMetadata['state'],
        attempts: row.attempts,
        checkpoint_id: row.checkpoint_id,
        reasons: parseReasons(row.reasons_json),
        updated_at: row.updated_at,
      });
    } catch (error) {
      return fail('storage_failure', `could not read recovery metadata: ${(error as Error).message}`);
    }
  }

  async writeRecovery(metadata: RecoveryMetadata): Promise<DurableResult<RecoveryMetadata>> {
    try {
      await this.#db
        .prepare(
          `INSERT INTO recovery_metadata (mission_id, request_id, state, attempts, checkpoint_id, reasons_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (mission_id) DO UPDATE SET
             request_id = excluded.request_id,
             state = excluded.state,
             attempts = excluded.attempts,
             checkpoint_id = excluded.checkpoint_id,
             reasons_json = excluded.reasons_json,
             updated_at = excluded.updated_at`,
        )
        .bind(
          metadata.mission_id,
          metadata.request_id,
          metadata.state,
          metadata.attempts,
          metadata.checkpoint_id,
          JSON.stringify(metadata.reasons),
          metadata.updated_at,
        )
        .all();
    } catch (error) {
      return fail('storage_failure', `could not write recovery metadata: ${(error as Error).message}`);
    }
    return ok(metadata);
  }
}

function mapMission(row: MissionRow): MissionSnapshot {
  return {
    mission_id: row.mission_id,
    revision: row.revision,
    commit_token: row.commit_token,
    state: row.state,
    plan_version: row.plan_version,
    next_unit_index: row.next_unit_index,
    brain_id: row.brain_id,
    updated_at: row.updated_at,
  };
}

function mapCheckpoint(row: CheckpointRow): StoredCheckpoint {
  return {
    checkpoint_id: row.checkpoint_id,
    mission_id: row.mission_id,
    revision: row.revision,
    sequence: row.sequence,
    idempotency_key: row.idempotency_key,
    commit_token: row.commit_token,
    schema_version: row.schema_version,
    contract_version: row.contract_version,
    envelope_json: row.envelope_json,
    digest: row.digest,
  };
}

function mapEvent(row: EventRow): JournalEvent {
  return {
    event_id: row.event_id,
    mission_id: row.mission_id,
    revision: row.revision,
    sequence: row.sequence,
    event_kind: row.event_kind as JournalEvent['event_kind'],
    event_type: row.event_type as JournalEvent['event_type'],
    stage_id: row.stage_id,
    brain_id: row.brain_id,
    correlation_id: row.correlation_id,
    idempotency_key: row.idempotency_key,
    recorded_at: row.recorded_at,
    logical_sequence: row.logical_sequence,
    payload: parseJsonObject(row.payload_json),
    schema_version: row.schema_version,
  };
}

function mapIdempotency(row: IdempotencyRow): IdempotencyRecord {
  return {
    mission_id: row.mission_id,
    idempotency_key: row.idempotency_key,
    plan_version: row.plan_version,
    unit_index: row.unit_index,
    stage_id: row.stage_id,
    payload_digest: row.payload_digest,
    checkpoint_id: row.checkpoint_id,
    commit_token: row.commit_token,
    revision: row.revision,
    sequence: row.sequence,
    created_at: row.created_at,
  };
}

function mapLease(row: LeaseRow): ExecutionLease {
  return {
    mission_id: row.mission_id,
    lease_id: row.lease_id,
    owner_id: row.owner_id,
    fencing_token: row.fencing_token,
    revision: row.revision,
    acquired_at: row.acquired_at,
    expires_at: row.expires_at,
    renewals: row.renewals,
  };
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseReasons(text: string): string[] {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
  } catch {
    return [];
  }
}
