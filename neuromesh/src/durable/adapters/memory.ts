/**
 * L1 — deterministic in-memory persistence adapter (M2.3).
 *
 * It implements the same commit rules as the D1 adapter so contract tests can
 * run without a database, and it can inject the failures those tests need. It
 * is NOT durable: every record dies with the process. `durable` is `false`.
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
} from '../contracts.js';
import { MAX_LEASE_RENEWALS, MAX_LEASE_TTL_MS } from '../contracts.js';
import { checkEventSequence, pageLimit } from '../journal.js';
import { fail, ok, type DurableResult } from '../errors.js';

export type InjectedFault =
  | 'commit_before_write'
  | 'commit_storage_failure'
  /** Simulates a backend that is not transactional: mission + checkpoint land, events do not. */
  | 'commit_partial_write';

export interface MemoryAdapterOptions {
  now?: () => string;
  clock?: { now(): string };
}

export class InMemoryDurablePersistence implements DurablePersistence {
  readonly backend = 'l1-memory';
  readonly durable = false;

  readonly #missions = new Map<string, MissionSnapshot>();
  readonly #checkpoints = new Map<string, StoredCheckpoint>();
  readonly #journal = new Map<string, JournalEvent[]>();
  readonly #idempotency = new Map<string, IdempotencyRecord>();
  readonly #leases = new Map<string, ExecutionLease>();
  readonly #recovery = new Map<string, RecoveryMetadata>();
  readonly #commitTokens = new Set<string>();
  readonly #now: () => string;

  faults: Set<InjectedFault> = new Set();
  commitCount = 0;

  constructor(options: MemoryAdapterOptions = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  injectFault(fault: InjectedFault): void {
    this.faults.add(fault);
  }

  clearFaults(): void {
    this.faults.clear();
  }

  async createMission(mission: MissionSnapshot): Promise<DurableResult<MissionSnapshot>> {
    if (this.#missions.has(mission.mission_id)) {
      return fail('revision_conflict', `mission ${mission.mission_id} already exists`);
    }
    this.#missions.set(mission.mission_id, { ...mission });
    return ok({ ...mission });
  }

  async loadMission(missionId: string): Promise<DurableResult<MissionSnapshot | null>> {
    const mission = this.#missions.get(missionId);
    return ok(mission === undefined ? null : { ...mission });
  }

  async commit(request: CommitRequest): Promise<DurableResult<CommitOutcome>> {
    this.commitCount += 1;
    if (this.faults.has('commit_before_write')) {
      return fail('storage_failure', 'injected failure before any write');
    }
    if (this.faults.has('commit_storage_failure')) {
      return fail('storage_failure', 'injected storage failure');
    }

    const mission = this.#missions.get(request.mission_id);
    if (mission === undefined) return ok({ kind: 'conflict', reason: 'stale_revision', revision: null });

    if (mission.revision !== request.expected_revision) {
      return ok({ kind: 'conflict', reason: 'stale_revision', revision: mission.revision });
    }
    const keyId = idempotencyId(request.mission_id, request.idempotency.idempotency_key);
    if (this.#idempotency.has(keyId)) {
      return ok({ kind: 'conflict', reason: 'duplicate_key', revision: mission.revision });
    }
    if (this.#commitTokens.has(request.commit_token)) {
      return ok({ kind: 'conflict', reason: 'commit_token_consumed', revision: mission.revision });
    }

    const lease = this.#leases.get(request.mission_id);
    if (lease === undefined) return ok({ kind: 'conflict', reason: 'fence_violation', revision: mission.revision });
    if (lease.lease_id !== request.lease.lease_id) {
      return ok({ kind: 'conflict', reason: 'fence_violation', revision: mission.revision });
    }
    if (lease.fencing_token !== request.lease.fencing_token) {
      return ok({ kind: 'conflict', reason: 'fence_violation', revision: mission.revision });
    }
    if (Date.parse(lease.expires_at) <= Date.parse(this.#now())) {
      return ok({ kind: 'conflict', reason: 'lease_expired', revision: mission.revision });
    }

    const events = this.#journal.get(request.mission_id) ?? [];
    const sequence = checkEventSequence(request.events, events.length);
    if (!sequence.ok) return fail('sequence_gap', sequence.detail);
    if (this.#checkpoints.has(request.checkpoint.checkpoint_id)) {
      return ok({ kind: 'conflict', reason: 'duplicate_key', revision: mission.revision });
    }
    if (request.events.some((event) => events.some((stored) => stored.event_id === event.event_id))) {
      return ok({ kind: 'conflict', reason: 'duplicate_key', revision: mission.revision });
    }

    const nextRevision = mission.revision + 1;
    const updated: MissionSnapshot = {
      ...mission,
      revision: nextRevision,
      commit_token: request.commit_token,
      state: request.progress.state,
      plan_version: request.progress.plan_version,
      next_unit_index: request.progress.next_unit_index,
      updated_at: request.progress.updated_at,
    };

    const partial = this.faults.has('commit_partial_write');
    this.#missions.set(request.mission_id, updated);
    this.#checkpoints.set(request.checkpoint.checkpoint_id, { ...request.checkpoint });
    if (partial) {
      // No events, no idempotency record and no token: exactly the torn state a
      // non-atomic backend can leave behind.
      return fail('storage_failure', 'injected partial write: mission and checkpoint landed without the journal');
    }
    this.#journal.set(request.mission_id, [...events, ...request.events]);
    this.#idempotency.set(keyId, { ...request.idempotency });
    this.#commitTokens.add(request.commit_token);
    if (request.recovery !== undefined) {
      this.#recovery.set(request.mission_id, { ...request.recovery });
    }
    return ok({ kind: 'committed', revision: nextRevision });
  }

  async readCheckpoint(missionId: string, checkpointId: string): Promise<DurableResult<StoredCheckpoint | null>> {
    const checkpoint = this.#checkpoints.get(checkpointId);
    if (checkpoint === undefined || checkpoint.mission_id !== missionId) return ok(null);
    return ok({ ...checkpoint });
  }

  async latestCheckpoint(missionId: string): Promise<DurableResult<StoredCheckpoint | null>> {
    const list = await this.listCheckpoints(missionId, 1);
    if (!list.ok) return list;
    return ok(list.value[0] ?? null);
  }

  async listCheckpoints(missionId: string, limit = 100): Promise<DurableResult<StoredCheckpoint[]>> {
    const list = [...this.#checkpoints.values()]
      .filter((entry) => entry.mission_id === missionId)
      .sort((left, right) => right.sequence - left.sequence)
      .slice(0, pageLimit(limit))
      .map((entry) => ({ ...entry }));
    return ok(list);
  }

  async readJournal(missionId: string, options: JournalReadOptions = {}): Promise<DurableResult<JournalEvent[]>> {
    const events = this.#journal.get(missionId) ?? [];
    const from = options.from_sequence ?? 1;
    const page = events.filter((event) => event.sequence >= from).slice(0, pageLimit(options.limit));
    return ok(page.map((event) => ({ ...event })));
  }

  async lastJournalSequence(missionId: string): Promise<DurableResult<number>> {
    const events = this.#journal.get(missionId) ?? [];
    return ok(events.length === 0 ? 0 : events[events.length - 1]!.sequence);
  }

  async getIdempotency(missionId: string, key: string): Promise<DurableResult<IdempotencyRecord | null>> {
    const record = this.#idempotency.get(idempotencyId(missionId, key));
    return ok(record === undefined ? null : { ...record });
  }

  async readLease(missionId: string): Promise<DurableResult<ExecutionLease | null>> {
    const lease = this.#leases.get(missionId);
    return ok(lease === undefined ? null : { ...lease });
  }

  async acquireLease(request: LeaseRequest): Promise<DurableResult<ExecutionLease>> {
    if (request.ttl_ms < 1 || request.ttl_ms > MAX_LEASE_TTL_MS) {
      return fail('invalid_input', `lease ttl must be between 1 and ${MAX_LEASE_TTL_MS} ms`);
    }
    const existing = this.#leases.get(request.mission_id);
    const nowMs = Date.parse(request.now);
    const reacquirable = existing === undefined || existing.owner_id === request.owner_id || Date.parse(existing.expires_at) <= nowMs;
    if (!reacquirable) {
      return fail('lease_conflict', `mission is leased by ${existing.owner_id} until ${existing.expires_at}`);
    }
    const lease: ExecutionLease = {
      mission_id: request.mission_id,
      lease_id: request.lease_id,
      owner_id: request.owner_id,
      fencing_token: (existing?.fencing_token ?? 0) + 1,
      revision: this.#missions.get(request.mission_id)?.revision ?? 0,
      acquired_at: request.now,
      expires_at: new Date(nowMs + request.ttl_ms).toISOString(),
      renewals: 0,
    };
    this.#leases.set(request.mission_id, lease);
    return ok({ ...lease });
  }

  async renewLease(request: LeaseRenewRequest): Promise<DurableResult<ExecutionLease>> {
    const lease = this.#leases.get(request.mission_id);
    if (lease === undefined || lease.lease_id !== request.lease_id) {
      return fail('lease_conflict', 'lease is not held by this holder');
    }
    if (lease.fencing_token !== request.fencing_token) {
      return fail('fence_violation', 'a newer lease holder exists');
    }
    if (Date.parse(lease.expires_at) <= Date.parse(request.now)) {
      return fail('lease_expired', 'lease expired before renewal');
    }
    if (lease.renewals >= Math.min(request.max_renewals, MAX_LEASE_RENEWALS)) {
      return fail('lease_conflict', 'lease renewal limit reached');
    }
    const ttl = Math.min(request.ttl_ms, MAX_LEASE_TTL_MS);
    const renewed: ExecutionLease = {
      ...lease,
      expires_at: new Date(Date.parse(request.now) + ttl).toISOString(),
      renewals: lease.renewals + 1,
    };
    this.#leases.set(request.mission_id, renewed);
    return ok({ ...renewed });
  }

  async releaseLease(missionId: string, leaseId: string): Promise<DurableResult<{ released: boolean }>> {
    const lease = this.#leases.get(missionId);
    if (lease === undefined || lease.lease_id !== leaseId) return ok({ released: false });
    this.#leases.delete(missionId);
    return ok({ released: true });
  }

  async readRecovery(missionId: string): Promise<DurableResult<RecoveryMetadata | null>> {
    const record = this.#recovery.get(missionId);
    return ok(record === undefined ? null : { ...record, reasons: [...record.reasons] });
  }

  async writeRecovery(metadata: RecoveryMetadata): Promise<DurableResult<RecoveryMetadata>> {
    this.#recovery.set(metadata.mission_id, { ...metadata, reasons: [...metadata.reasons] });
    return ok({ ...metadata, reasons: [...metadata.reasons] });
  }

  /** Test helper: read the raw journal without the adapter's paging rules. */
  rawJournal(missionId: string): JournalEvent[] {
    return [...(this.#journal.get(missionId) ?? [])];
  }
}

function idempotencyId(missionId: string, key: string): string {
  return `${missionId}::${key}`;
}
