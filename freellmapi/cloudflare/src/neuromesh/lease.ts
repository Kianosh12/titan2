/**
 * Durable, attempt-scoped execution ownership for NeuroMesh missions.
 *
 * The lease is an ownership/fencing token, not a second mission state machine:
 * `neuromesh_missions` stays the only lifecycle authority (`mission_execution_lease`,
 * migration 0018). Every Runner attempt holds one lease row keyed by
 * `mission_id`; `attempt_id` is immutable for that attempt's lifetime and every
 * execution-owned write carries it in the same SQL statement (see
 * `fenceCondition` in `store.ts`).
 *
 * Rules this module enforces:
 * - acquire is one atomic statement: insert when absent, replace only an
 *   expired row (and only when the caller passed `replace_expired` after the
 *   explicit recovery gate), never replace an unexpired row;
 * - renew, release and fence all match `mission_id` AND `attempt_id`, so a
 *   stale attempt can never renew, release or write over a newer attempt;
 * - a database error is a typed `LeaseUnavailableError`, never "held" and
 *   never "expired".
 *
 * A lease never proves a CLI turn stopped: expiry only means no one renewed
 * it. Recovery past an expired lease is gated on the bridge session status
 * (`recovery-gate.ts`), never on the clock alone.
 */
import type { EngineExecutionFence } from '../agent-core/mission-store.js';
import { ExecutionOwnershipLostError } from '../agent-core/mission-store.js';
import type { NeuromeshStore } from './store.js';

/** Table name (kept here so the migration and the SQL cannot drift apart). */
export const LEASE_TABLE = 'mission_execution_lease';

/**
 * Timestamp format for every lease column: fixed-width UTC ISO-8601 with
 * milliseconds (`2026-12-13T02:45:00.000Z`), so string comparison is a correct
 * time comparison in SQLite.
 */
export function leaseTimestamp(ms: number = Date.now()): string {
  return new Date(ms).toISOString();
}

export function leaseExpiry(now: string, ttlMs: number): string {
  const started = Date.parse(now);
  if (!Number.isFinite(started)) throw new Error(`lease: invalid timestamp ${now}`);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('lease: ttl_ms must be a positive number');
  return leaseTimestamp(started + ttlMs);
}

export const DEFAULT_LEASE_TTL_MS = 120_000;

/** The ownership token a fenced write carries. */
export interface ExecutionFence {
  /** The attempt that must still own the mission when the write lands. */
  attempt_id: string;
  /** Optional fixed "now" for deterministic tests. */
  now?: string;
}

export interface LeaseAcquireInput {
  mission_id: string;
  attempt_id: string;
  /** Runner identity, e.g. isolate or process name — informational only. */
  owner: string;
  now: string;
  ttl_ms?: number;
  /**
   * Replacing an *expired* lease is an explicit recovery decision. Without
   * this flag an expired row is still "held": expiry alone is never proof
   * that the previous attempt's CLI turn stopped.
   */
  replace_expired?: boolean;
}

export type LeaseOutcome = 'acquired' | 'already_owned' | 'held_by_other';

export interface LeaseAcquireResult {
  acquired: boolean;
  outcome: LeaseOutcome;
  holder_attempt_id: string | null;
  holder_expires_at: string | null;
  /** True when the current holder's lease is expired (classification only). */
  expired: boolean;
}

/** The lease table could not be read or written; ownership is unproven. */
export class LeaseUnavailableError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'LeaseUnavailableError';
  }
}

/** The attempt no longer owns the mission: every further write must stop. */
export class OwnershipLostError extends ExecutionOwnershipLostError {
  constructor(
    readonly mission_id: string,
    attempt_id: string,
    readonly reason: string,
  ) {
    super(mission_id, attempt_id);
    this.message = `execution ownership lost for mission ${mission_id} (attempt ${attempt_id}): ${reason}`;
    this.name = 'OwnershipLostError';
  }
}

export interface LeaseRow {
  mission_id: string;
  attempt_id: string;
  owner: string;
  created_at: string;
  expires_at: string;
}

function unavailable(error: unknown, action: string): LeaseUnavailableError {
  const detail = error instanceof Error ? error.message : String(error);
  return new LeaseUnavailableError(`mission_execution_lease ${action} failed: ${detail}`, error);
}

/** The lease store: every operation is one atomic SQL statement. */
export class MissionLeaseStore {
  constructor(private readonly db: D1Database) {}

  /** The current lease row for a mission, or null when no attempt holds one. */
  async current(missionId: string): Promise<LeaseRow | null> {
    try {
      const row = await this.db
        .prepare(
          `SELECT mission_id, attempt_id, owner, created_at, expires_at
             FROM ${LEASE_TABLE} WHERE mission_id = ?`,
        )
        .bind(missionId)
        .first<LeaseRow>();
      return row ?? null;
    } catch (error) {
      throw unavailable(error, 'read');
    }
  }

  /**
   * Acquire ownership for one attempt.
   *
   * Without `replace_expired`, one statement inserts when no row exists and
   * does nothing when any row exists. With `replace_expired`, the same
   * statement replaces the row only while the stored `expires_at <= now`;
   * an unexpired lease is never replaced. The decision is the statement's own
   * — the follow-up read only classifies who holds the row, and a failed read
   * never becomes an "expired" answer.
   */
  async acquire(input: LeaseAcquireInput): Promise<LeaseAcquireResult> {
    const ttl = input.ttl_ms ?? DEFAULT_LEASE_TTL_MS;
    const expiresAt = leaseExpiry(input.now, ttl);
    const values = [input.mission_id, input.attempt_id, input.owner, input.now, expiresAt];
    let written: { attempt_id: string } | null = null;
    try {
      written = input.replace_expired
        ? await this.db
            .prepare(
              `INSERT INTO ${LEASE_TABLE} (mission_id, attempt_id, owner, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(mission_id) DO UPDATE SET
                 attempt_id = excluded.attempt_id,
                 owner = excluded.owner,
                 created_at = excluded.created_at,
                 expires_at = excluded.expires_at
               WHERE ${LEASE_TABLE}.expires_at <= ?
               RETURNING attempt_id`,
            )
            .bind(...values, input.now)
            .first<{ attempt_id: string }>()
        : await this.db
            .prepare(
              `INSERT INTO ${LEASE_TABLE} (mission_id, attempt_id, owner, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(mission_id) DO NOTHING
               RETURNING attempt_id`,
            )
            .bind(...values)
            .first<{ attempt_id: string }>();
    } catch (error) {
      throw unavailable(error, 'acquire');
    }
    if (written?.attempt_id === input.attempt_id) {
      return {
        acquired: true,
        outcome: 'acquired',
        holder_attempt_id: input.attempt_id,
        holder_expires_at: expiresAt,
        expired: false,
      };
    }
    const holder = await this.current(input.mission_id);
    if (!holder) {
      // The row moved between the statement and the read: another attempt
      // owns it now. Classification only — never retried here.
      return {
        acquired: false,
        outcome: 'held_by_other',
        holder_attempt_id: null,
        holder_expires_at: null,
        expired: false,
      };
    }
    return {
      acquired: false,
      outcome: holder.attempt_id === input.attempt_id ? 'already_owned' : 'held_by_other',
      holder_attempt_id: holder.attempt_id,
      holder_expires_at: holder.expires_at,
      expired: holder.expires_at <= input.now,
    };
  }

  /**
   * Extend the lease's expiry. Only the owning attempt, and only while the
   * lease is still valid (`expires_at > now`): a lease left to expire is a
   * lost lease, not a renewable one.
   */
  async renew(input: { mission_id: string; attempt_id: string; now: string; ttl_ms?: number }): Promise<boolean> {
    const ttl = input.ttl_ms ?? DEFAULT_LEASE_TTL_MS;
    const expiresAt = leaseExpiry(input.now, ttl);
    try {
      const row = await this.db
        .prepare(
          `UPDATE ${LEASE_TABLE} SET expires_at = ?
             WHERE mission_id = ? AND attempt_id = ? AND expires_at > ?
             RETURNING attempt_id`,
        )
        .bind(expiresAt, input.mission_id, input.attempt_id, input.now)
        .first<{ attempt_id: string }>();
      return row?.attempt_id === input.attempt_id;
    } catch (error) {
      throw unavailable(error, 'renew');
    }
  }

  /** Delete only this attempt's lease. A newer attempt's row is never touched. */
  async release(missionId: string, attemptId: string): Promise<boolean> {
    try {
      const row = await this.db
        .prepare(`DELETE FROM ${LEASE_TABLE} WHERE mission_id = ? AND attempt_id = ? RETURNING attempt_id`)
        .bind(missionId, attemptId)
        .first<{ attempt_id: string }>();
      return row?.attempt_id === attemptId;
    } catch (error) {
      throw unavailable(error, 'release');
    }
  }

  /**
   * Whether a fence token still owns the mission *and* the lease is valid.
   * A lease-table failure answers `false`: ownership the code cannot prove is
   * ownership it must not act on.
   */
  async owned(fence: ExecutionFence & { mission_id: string }): Promise<boolean> {
    const now = fence.now ?? leaseTimestamp();
    try {
      const row = await this.db
        .prepare(
          `SELECT 1 AS owned FROM ${LEASE_TABLE}
            WHERE mission_id = ? AND attempt_id = ? AND expires_at > ?`,
        )
        .bind(fence.mission_id, fence.attempt_id, now)
        .first<{ owned: number }>();
      return row?.owned === 1;
    } catch {
      return false;
    }
  }
}

/**
 * One attempt's renewal bookkeeping: the timer that keeps the lease alive and
 * the one place that decides a renewal failure is ownership loss.
 */
export class MissionLeaseOwner {
  readonly fence: ExecutionFence;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lost: OwnershipLostError | null = null;

  constructor(
    private readonly lease: MissionLeaseStore,
    readonly mission_id: string,
    readonly attempt_id: string,
    private readonly ttl_ms: number = DEFAULT_LEASE_TTL_MS,
    /** Clock for renew and fence timestamps; tests inject a fixed one. */
    private readonly clock: () => string = leaseTimestamp,
  ) {
    this.fence = { attempt_id };
  }

  /** The "now" this attempt's fenced writes are compared against. */
  now(): string {
    return this.clock();
  }

  get lostError(): OwnershipLostError | null {
    return this.lost;
  }

  /** Renew now. `false` means this attempt no longer owns the mission. */
  async renew(): Promise<boolean> {
    if (this.lost) return false;
    let renewed = false;
    try {
      renewed = await this.lease.renew({
        mission_id: this.mission_id,
        attempt_id: this.attempt_id,
        now: this.now(),
        ttl_ms: this.ttl_ms,
      });
    } catch {
      // An unreadable lease is not proof of ownership: stop writing.
      renewed = false;
    }
    if (!renewed) this.markLost('lease_renew_failed');
    return renewed;
  }

  /** Current ownership, straight from the lease row. */
  async owned(): Promise<boolean> {
    if (this.lost) return false;
    return this.lease.owned({ mission_id: this.mission_id, attempt_id: this.attempt_id });
  }

  /**
   * This attempt's ownership as the engine's `MissionStore` consumes it: the
   * same lease row, so there is one ownership authority for host and engine
   * writes alike.
   */
  fenceFor(host_mission_id: string = this.mission_id): EngineExecutionFence {
    return {
      host_mission_id,
      attempt_id: this.attempt_id,
      now: () => this.now(),
      owned: () => this.owned(),
    };
  }

  /**
   * Start renewing at a third of the TTL. A failed renewal reports ownership
   * loss once; the callback is where the runner aborts model/tool work.
   */
  startRenewal(onLost: (error: OwnershipLostError) => void): void {
    if (this.timer) return;
    const interval = Math.max(250, Math.floor(this.ttl_ms / 3));
    this.timer = setInterval(() => {
      void this.renew().then((renewed) => {
        if (!renewed && this.lost) onLost(this.lost);
      });
    }, interval);
  }

  markLost(reason: string): OwnershipLostError {
    if (!this.lost) this.lost = new OwnershipLostError(this.mission_id, this.attempt_id, reason);
    return this.lost;
  }

  /** Stop renewing and give the lease back — only this attempt's row. */
  async finish(): Promise<boolean> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      return await this.lease.release(this.mission_id, this.attempt_id);
    } catch {
      // Release is best effort: an unreleased lease expires on its own, and a
      // failed release must never fail the mission's own outcome.
      return false;
    }
  }
}

/** Methods on `NeuromeshStore` that mutate execution-owned state. */
const FENCED_METHODS: ReadonlyMap<string, number> = new Map([
  ['claim', 2],
  ['releaseClaim', 3],
  ['attachRun', 3],
  ['setStatus', 4],
  ['transition', 5],
  ['patchExecution', 3],
  ['appendEvent', 4],
  ['recordEvidence', 3],
]);

/**
 * Wrap a mission store so every execution-owned write carries this attempt's
 * fence. A write that lands zero rows (or a null event) is classified against
 * the lease: while the lease is still ours the result is the caller's own CAS
 * outcome, and once it is not, the attempt is marked lost and every later
 * write throws `OwnershipLostError` before touching the database.
 */
export function fenceStore(
  store: NeuromeshStore,
  owner: MissionLeaseOwner,
  onLost: (error: OwnershipLostError) => void,
): NeuromeshStore {
  const lease = owner;
  return new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof property !== 'string' || !FENCED_METHODS.has(property) || typeof value !== 'function') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      const fenceSlot = FENCED_METHODS.get(property) as number;
      return async (...args: unknown[]) => {
        if (lease.lostError) throw lease.lostError;
        const before = args.slice(0, fenceSlot);
        while (before.length < fenceSlot) before.push(undefined);
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, [
          ...before,
          { attempt_id: lease.attempt_id, now: lease.now() } satisfies ExecutionFence,
        ]);
        if (result !== false && result !== null && result !== undefined) return result;
        const stillOwned = await lease.owned();
        if (stillOwned) return result;
        const lost = lease.lostError ?? lease.markLost(`${property}_fenced_out`);
        onLost(lost);
        throw lost;
      };
    },
  });
}
