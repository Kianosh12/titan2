/**
 * Durable collaboration (M2.4).
 *
 * Two new records, no more:
 *
 * - `mesh_messages` — the inbox/outbox ledger. One row per accepted delivery,
 *   keyed by `(mission_id, message_id)` with a unique `(mission_id,
 *   idempotency_key)`. It is what makes replay after a crash idempotent.
 * - `mesh_checkpoints` — collaboration checkpoints, revision-monotonic, written
 *   only while holding the M2.3 execution lease and fenced by its fencing token.
 *
 * There is no second journal and no second lease table: both new writes reuse
 * the M2.3 rules (single batch, revision CAS, lease fence, read-back
 * verification) and the existing `execution_leases` table.
 *
 * The in-memory adapter is a test double and is never called durable.
 */

import type { MeshEnvelope } from './transport.js';
import type { MeshMessage } from './contracts.js';
import type { MeshReceiveResult, MeshRuntime } from './runtime.js';
import type { CollaborationRunResult, DispatchReport } from './collaboration.js';
import type { D1DatabaseLike, D1StatementLike } from '../durable/adapters/d1/adapter.js';

export interface MeshStoredMessage {
  mission_id: string;
  message_id: string;
  idempotency_key: string;
  sender_brain_id: string;
  recipient_brain_id: string;
  message_type: string;
  correlation_id: string;
  causation_id: string | null;
  sender_sequence: number;
  depth: number;
  payload_digest: string;
  payload_bytes: number;
  created_at: string;
  expires_at: string | null;
  recorded_at: string;
  status: 'accepted' | 'quarantined';
  message_json: string;
}

export interface MeshCheckpoint {
  checkpoint_id: string;
  mission_id: string;
  revision: number;
  state_digest: string;
  state_json: string;
  lease_id: string;
  fencing_token: number;
  created_at: string;
}

export interface MeshLease {
  lease_id: string;
  fencing_token: number;
  expires_at: string;
}

export type MeshStoreCode = 'duplicate' | 'revision_conflict' | 'lease_lost' | 'storage_failure';

export type MeshStoreResult<T> = { ok: true; value: T } | { ok: false; code: MeshStoreCode; message: string };

export interface MeshPersistence {
  appendMessage(record: MeshStoredMessage): Promise<MeshStoreResult<MeshStoredMessage>>;
  readMessages(mission_id: string): Promise<MeshStoreResult<readonly MeshStoredMessage[]>>;
  writeCheckpoint(
    checkpoint: Omit<MeshCheckpoint, 'revision'>,
    expected_revision: number,
  ): Promise<MeshStoreResult<MeshCheckpoint>>;
  latestCheckpoint(mission_id: string): Promise<MeshStoreResult<MeshCheckpoint | null>>;
}

function fail<T>(code: MeshStoreCode, message: string): MeshStoreResult<T> {
  return { ok: false, code, message };
}

export const MESH_MIGRATIONS_VERSION = '0001_mesh';

export const MESH_MIGRATIONS: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS mesh_messages (
     mission_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     idempotency_key TEXT NOT NULL,
     sender_brain_id TEXT NOT NULL,
     recipient_brain_id TEXT NOT NULL,
     message_type TEXT NOT NULL,
     correlation_id TEXT NOT NULL,
     causation_id TEXT,
     sender_sequence INTEGER NOT NULL,
     depth INTEGER NOT NULL,
     payload_digest TEXT NOT NULL,
     payload_bytes INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     expires_at TEXT,
     recorded_at TEXT NOT NULL,
     status TEXT NOT NULL,
     message_json TEXT NOT NULL,
     PRIMARY KEY (mission_id, message_id),
     UNIQUE (mission_id, idempotency_key)
   )`,
  `CREATE TABLE IF NOT EXISTS mesh_checkpoints (
     checkpoint_id TEXT PRIMARY KEY,
     mission_id TEXT NOT NULL,
     revision INTEGER NOT NULL,
     state_digest TEXT NOT NULL,
     state_json TEXT NOT NULL,
     lease_id TEXT NOT NULL,
     fencing_token INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (mission_id, revision)
   )`,
  `CREATE INDEX IF NOT EXISTS mesh_messages_by_correlation ON mesh_messages (mission_id, correlation_id, sender_sequence)`,
]);

export function storedMessageFromEnvelope(envelope: MeshEnvelope, recordedAt: string): MeshStoredMessage {
  const message = envelope.message;
  return {
    mission_id: message.mission_id,
    message_id: message.message_id,
    idempotency_key: message.idempotency_key,
    sender_brain_id: message.sender_brain_id,
    recipient_brain_id: envelope.recipient_brain_id,
    message_type: message.type,
    correlation_id: message.correlation_id,
    causation_id: message.causation_id,
    sender_sequence: message.sequence,
    depth: message.depth,
    payload_digest: message.payload.digest,
    payload_bytes: message.payload.bytes,
    created_at: message.created_at,
    expires_at: message.expires_at,
    recorded_at: recordedAt,
    status: 'accepted',
    message_json: JSON.stringify(message),
  };
}

export class InMemoryMeshStore implements MeshPersistence {
  readonly #messages = new Map<string, MeshStoredMessage[]>();
  readonly #checkpoints = new Map<string, MeshCheckpoint[]>();
  readonly #leases = new Map<string, MeshLease>();
  readonly #now: () => string;

  constructor(options: { now?: () => string } = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  holdLease(missionId: string, lease: MeshLease): void {
    this.#leases.set(missionId, lease);
  }

  releaseLease(missionId: string): void {
    this.#leases.delete(missionId);
  }

  async appendMessage(record: MeshStoredMessage): Promise<MeshStoreResult<MeshStoredMessage>> {
    const existing = this.#messages.get(record.mission_id) ?? [];
    const byId = existing.find((candidate) => candidate.message_id === record.message_id);
    if (byId) {
      return byId.idempotency_key === record.idempotency_key
        ? { ok: true, value: byId }
        : fail('duplicate', `message ${record.message_id} already exists with a different idempotency key`);
    }
    const byKey = existing.find((candidate) => candidate.idempotency_key === record.idempotency_key);
    if (byKey) {
      return byKey.message_id === record.message_id
        ? { ok: true, value: byKey }
        : fail('duplicate', `idempotency key ${record.idempotency_key} already belongs to ${byKey.message_id}`);
    }
    this.#messages.set(record.mission_id, [...existing, record]);
    return { ok: true, value: record };
  }

  async readMessages(missionId: string): Promise<MeshStoreResult<readonly MeshStoredMessage[]>> {
    return {
      ok: true,
      value: [...(this.#messages.get(missionId) ?? [])].sort(
        (a, b) => a.sender_brain_id.localeCompare(b.sender_brain_id) || a.sender_sequence - b.sender_sequence,
      ),
    };
  }

  async writeCheckpoint(
    checkpoint: Omit<MeshCheckpoint, 'revision'>,
    expectedRevision: number,
  ): Promise<MeshStoreResult<MeshCheckpoint>> {
    const lease = this.#leases.get(checkpoint.mission_id);
    if (
      !lease ||
      lease.lease_id !== checkpoint.lease_id ||
      lease.fencing_token !== checkpoint.fencing_token ||
      Date.parse(lease.expires_at) <= Date.parse(this.#now())
    ) {
      return fail('lease_lost', 'checkpoint refused: the execution lease is not held or has expired');
    }
    const existing = this.#checkpoints.get(checkpoint.mission_id) ?? [];
    const head = existing.reduce((max, candidate) => Math.max(max, candidate.revision), -1);
    if (head >= expectedRevision) {
      return fail('revision_conflict', `checkpoint head is ${head}, expected revision ${expectedRevision}`);
    }
    const row: MeshCheckpoint = { ...checkpoint, revision: expectedRevision };
    this.#checkpoints.set(checkpoint.mission_id, [...existing, row]);
    return { ok: true, value: row };
  }

  async latestCheckpoint(missionId: string): Promise<MeshStoreResult<MeshCheckpoint | null>> {
    const existing = this.#checkpoints.get(missionId) ?? [];
    const row = existing.reduce<MeshCheckpoint | null>(
      (latest, candidate) => (!latest || candidate.revision > latest.revision ? candidate : latest),
      null,
    );
    return { ok: true, value: row };
  }
}

interface MeshMessageRow {
  mission_id: string;
  message_id: string;
  idempotency_key: string;
  sender_brain_id: string;
  recipient_brain_id: string;
  message_type: string;
  correlation_id: string;
  causation_id: string | null;
  sender_sequence: number;
  depth: number;
  payload_digest: string;
  payload_bytes: number;
  created_at: string;
  expires_at: string | null;
  recorded_at: string;
  status: 'accepted' | 'quarantined';
  message_json: string;
}

interface MeshCheckpointRow {
  checkpoint_id: string;
  mission_id: string;
  revision: number;
  state_digest: string;
  state_json: string;
  lease_id: string;
  fencing_token: number;
  created_at: string;
}

function mapMessageRow(row: MeshMessageRow): MeshStoredMessage {
  return { ...row };
}

function mapCheckpointRow(row: MeshCheckpointRow): MeshCheckpoint {
  return { ...row };
}

/** Real local D1 adapter for the two mesh tables (same batch/fence rules as M2.3). */
export class D1MeshStore implements MeshPersistence {
  readonly #db: D1DatabaseLike;
  readonly #now: () => string;

  constructor(db: D1DatabaseLike, options: { now?: () => string } = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async migrate(): Promise<void> {
    await this.#db.batch(MESH_MIGRATIONS.map((statement) => this.#db.prepare(statement)));
  }

  async appendMessage(record: MeshStoredMessage): Promise<MeshStoreResult<MeshStoredMessage>> {
    try {
      await this.#db.batch([
        this.#db
          .prepare(
            `INSERT INTO mesh_messages
               (mission_id, message_id, idempotency_key, sender_brain_id, recipient_brain_id, message_type,
                correlation_id, causation_id, sender_sequence, depth, payload_digest, payload_bytes,
                created_at, expires_at, recorded_at, status, message_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            record.mission_id,
            record.message_id,
            record.idempotency_key,
            record.sender_brain_id,
            record.recipient_brain_id,
            record.message_type,
            record.correlation_id,
            record.causation_id,
            record.sender_sequence,
            record.depth,
            record.payload_digest,
            record.payload_bytes,
            record.created_at,
            record.expires_at,
            record.recorded_at,
            record.status,
            record.message_json,
          ),
      ]);
    } catch (error) {
      return fail('storage_failure', `mesh message insert failed: ${(error as Error).message}`);
    }
    const row = await this.#db
      .prepare(
        `SELECT mission_id, message_id, idempotency_key, sender_brain_id, recipient_brain_id, message_type,
                correlation_id, causation_id, sender_sequence, depth, payload_digest, payload_bytes,
                created_at, expires_at, recorded_at, status, message_json
         FROM mesh_messages WHERE mission_id = ? AND message_id = ?`,
      )
      .bind(record.mission_id, record.message_id)
      .first<MeshMessageRow>();
    if (!row) return fail('storage_failure', 'mesh message insert was not visible on read-back');
    if (row.idempotency_key !== record.idempotency_key) {
      return fail('duplicate', `message ${record.message_id} already exists with a different idempotency key`);
    }
    return { ok: true, value: mapMessageRow(row) };
  }

  async readMessages(missionId: string): Promise<MeshStoreResult<readonly MeshStoredMessage[]>> {
    try {
      const result = await this.#db
        .prepare(
          `SELECT mission_id, message_id, idempotency_key, sender_brain_id, recipient_brain_id, message_type,
                  correlation_id, causation_id, sender_sequence, depth, payload_digest, payload_bytes,
                  created_at, expires_at, recorded_at, status, message_json
           FROM mesh_messages WHERE mission_id = ? ORDER BY sender_brain_id ASC, sender_sequence ASC`,
        )
        .bind(missionId)
        .all<MeshMessageRow>();
      return { ok: true, value: result.results.map(mapMessageRow) };
    } catch (error) {
      return fail('storage_failure', `could not read mesh messages: ${(error as Error).message}`);
    }
  }

  async writeCheckpoint(
    checkpoint: Omit<MeshCheckpoint, 'revision'>,
    expectedRevision: number,
  ): Promise<MeshStoreResult<MeshCheckpoint>> {
    const fence = `EXISTS (SELECT 1 FROM execution_leases l
       WHERE l.mission_id = ? AND l.lease_id = ? AND l.fencing_token = ? AND l.expires_at > ?)`;
    const statements: D1StatementLike[] = [
      this.#db
        .prepare(
          `INSERT INTO mesh_checkpoints
             (checkpoint_id, mission_id, revision, state_digest, state_json, lease_id, fencing_token, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM mesh_checkpoints c WHERE c.mission_id = ? AND c.revision >= ?
           ) AND ${fence}`,
        )
        .bind(
          checkpoint.checkpoint_id,
          checkpoint.mission_id,
          expectedRevision,
          checkpoint.state_digest,
          checkpoint.state_json,
          checkpoint.lease_id,
          checkpoint.fencing_token,
          checkpoint.created_at,
          checkpoint.mission_id,
          expectedRevision,
          checkpoint.mission_id,
          checkpoint.lease_id,
          checkpoint.fencing_token,
          this.#now(),
        ),
    ];
    try {
      await this.#db.batch(statements);
    } catch (error) {
      return fail('storage_failure', `mesh checkpoint batch failed: ${(error as Error).message}`);
    }
    const row = await this.#db
      .prepare(
        `SELECT checkpoint_id, mission_id, revision, state_digest, state_json, lease_id, fencing_token, created_at
         FROM mesh_checkpoints WHERE checkpoint_id = ?`,
      )
      .bind(checkpoint.checkpoint_id)
      .first<MeshCheckpointRow>();
    if (row) return { ok: true, value: mapCheckpointRow(row) };

    const head = await this.latestCheckpoint(checkpoint.mission_id);
    if (head.ok && head.value !== null && head.value.revision >= expectedRevision) {
      return fail('revision_conflict', `checkpoint head is ${head.value.revision}, expected revision ${expectedRevision}`);
    }
    const lease = await this.#db
      .prepare('SELECT lease_id, fencing_token, expires_at FROM execution_leases WHERE mission_id = ?')
      .bind(checkpoint.mission_id)
      .first<{ lease_id: string; fencing_token: number; expires_at: string }>();
    if (
      !lease ||
      lease.lease_id !== checkpoint.lease_id ||
      lease.fencing_token !== checkpoint.fencing_token ||
      Date.parse(lease.expires_at) <= Date.parse(this.#now())
    ) {
      return fail('lease_lost', 'checkpoint refused: the execution lease is not held or has expired');
    }
    return fail('revision_conflict', 'checkpoint insert was not visible on read-back');
  }

  async latestCheckpoint(missionId: string): Promise<MeshStoreResult<MeshCheckpoint | null>> {
    try {
      const row = await this.#db
        .prepare(
          `SELECT checkpoint_id, mission_id, revision, state_digest, state_json, lease_id, fencing_token, created_at
           FROM mesh_checkpoints WHERE mission_id = ? ORDER BY revision DESC LIMIT 1`,
        )
        .bind(missionId)
        .first<MeshCheckpointRow>();
      return { ok: true, value: row === null ? null : mapCheckpointRow(row) };
    } catch (error) {
      return fail('storage_failure', `could not read mesh checkpoint: ${(error as Error).message}`);
    }
  }
}

export interface DurableCollaborationOptions {
  persistence: MeshPersistence;
  runtime: MeshRuntime;
  mission_id: string;
  lease: { lease_id: string; fencing_token: number };
  now?: () => string;
}

export interface MeshCheckpointState {
  completed_units: readonly string[];
  applied_messages: readonly string[];
}

export class DurableCollaboration {
  readonly #persistence: MeshPersistence;
  readonly #runtime: MeshRuntime;
  readonly #missionId: string;
  readonly #lease: { lease_id: string; fencing_token: number };
  readonly #now: () => string;

  constructor(options: DurableCollaborationOptions) {
    this.#persistence = options.persistence;
    this.#runtime = options.runtime;
    this.#missionId = options.mission_id;
    this.#lease = options.lease;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** Receive first (protocol truth), then persist; a rejected message is never recorded. */
  async accept(envelope: MeshEnvelope): Promise<{
    receive: MeshReceiveResult;
    stored: 'recorded' | 'duplicate' | 'not_accepted' | 'storage_failed';
    code?: MeshStoreCode;
  }> {
    const receive = this.#runtime.receive(envelope);
    if (receive.status === 'duplicate') {
      return { receive, stored: 'duplicate' };
    }
    if (receive.status !== 'accepted') {
      return { receive, stored: 'not_accepted' };
    }
    const stored = await this.#persistence.appendMessage(storedMessageFromEnvelope(envelope, this.#now()));
    if (!stored.ok) return { receive, stored: 'storage_failed', code: stored.code };
    return { receive, stored: 'recorded' };
  }

  async checkpoint(state: MeshCheckpointState): Promise<MeshStoreResult<MeshCheckpoint>> {
    const head = await this.#persistence.latestCheckpoint(this.#missionId);
    if (!head.ok) return head;
    const revision = (head.value?.revision ?? -1) + 1;
    const stateJson = JSON.stringify({
      completed_units: [...state.completed_units].sort(),
      applied_messages: [...state.applied_messages].sort(),
    });
    const { digestOf } = await import('../durable/canonical.js');
    const stateDigest = await digestOf({ completed_units: [...state.completed_units].sort() });
    return this.#persistence.writeCheckpoint(
      {
        checkpoint_id: `mch_${this.#missionId}_${revision}`,
        mission_id: this.#missionId,
        state_digest: stateDigest,
        state_json: stateJson,
        lease_id: this.#lease.lease_id,
        fencing_token: this.#lease.fencing_token,
        created_at: this.#now(),
      },
      revision,
    );
  }

  /**
   * Replay persisted accepted messages into a fresh runtime in sender order.
   * Completed units come from the checkpoint, so replayed work is never re-run.
   */
  async recover(): Promise<{
    replayed: number;
    duplicates: number;
    completed_units: readonly string[];
    checkpoint: MeshCheckpoint | null;
  }> {
    const messages = await this.#persistence.readMessages(this.#missionId);
    if (!messages.ok) throw new Error(messages.message);
    const checkpoint = await this.#persistence.latestCheckpoint(this.#missionId);
    if (!checkpoint.ok) throw new Error(checkpoint.message);
    let replayed = 0;
    let duplicates = 0;
    for (const record of messages.value) {
      const message = JSON.parse(record.message_json) as MeshMessage;
      const outcome = this.#runtime.receive({ message, recipient_brain_id: record.recipient_brain_id, delivery_attempt: 0 });
      if (outcome.status === 'accepted') replayed += 1;
      else if (outcome.status === 'duplicate') duplicates += 1;
    }
    let state: MeshCheckpointState = { completed_units: [], applied_messages: [] };
    if (checkpoint.value) {
      try {
        const parsed = JSON.parse(checkpoint.value.state_json) as Partial<MeshCheckpointState>;
        state = {
          completed_units: [...(parsed.completed_units ?? [])],
          applied_messages: [...(parsed.applied_messages ?? [])],
        };
      } catch {
        state = { completed_units: [], applied_messages: [] };
      }
    }
    return {
      replayed,
      duplicates,
      completed_units: state.completed_units,
      checkpoint: checkpoint.value,
    };
  }
}

/** Units still worth dispatching after a recovery; completed work is not repeated. */
export function pendingUnits<T extends { unit_id: string }>(
  units: readonly T[],
  completedUnits: readonly string[],
): T[] {
  const done = new Set(completedUnits);
  return units.filter((unit) => !done.has(unit.unit_id));
}

export function completedUnitIds(report: DispatchReport): string[] {
  return report.units
    .filter((unit) => unit.status === 'completed')
    .map((unit) => unit.unit_id)
    .sort();
}

export function runCompletedUnits(result: CollaborationRunResult): string[] {
  return completedUnitIds(result.dispatch);
}
