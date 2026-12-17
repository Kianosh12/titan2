/**
 * Durable ToolInvocationStore on SQLite (node:sqlite).
 * Schema: migrations/0007_tool_invocations.sql and
 * migrations/0011_tool_invocation_leases.sql. Owner-scoped; the unique
 * (owner_id, idempotency_key) index, BEGIN IMMEDIATE transactions and
 * per-invocation leases with monotonic fencing tokens make claim and
 * completion atomic across connections and processes.
 *
 * Limitation: SQLite cannot make an external side effect atomic with the
 * invocation row. A crash after the side effect but before complete()
 * leaves the invocation `running`; once its lease expires an idempotent
 * invocation may be reclaimed (relying on the tool's own idempotency
 * key), while a non-idempotent invocation is marked `outcome_unknown`
 * and stays fail-closed.
 */

import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type {
  ToolInvocationClaimInput,
  ToolInvocationClaimResult,
  ToolInvocationCompletion,
  ToolInvocationError,
  ToolInvocationRecord,
  ToolInvocationStatus,
} from '../../domain/tools/tool-invocation.js'
import { DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS, toolInvocationIdOf } from '../../domain/tools/tool-invocation.js'
import type { ToolInvocationStore } from '../../engine/contracts/tool-invocation-store.js'

const RECORD_SELECT = `SELECT i.*,
  l.lease_owner AS lease_owner,
  l.lease_expires_at AS lease_expires_at,
  l.fencing_token AS fencing_token
FROM tool_invocations i
LEFT JOIN tool_invocation_leases l
  ON l.invocation_id = i.invocation_id AND l.owner_id = i.owner_id`

function persistenceError(message: string): NoraError {
  return new NoraError({ category: 'persistence_error', message })
}

function fencingError(message: string): NoraError {
  return new NoraError({ category: 'invalid_state_transition', message })
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

function leaseIsActive(expiresAt: string | undefined, now: string): boolean {
  if (expiresAt === undefined) return false
  const expires = Date.parse(expiresAt)
  const current = Date.parse(now)
  if (!Number.isFinite(expires) || !Number.isFinite(current)) return false
  return expires > current
}

function leaseExpiryOf(now: string, ttlMs: number): string {
  const base = Date.parse(now)
  if (!Number.isFinite(base)) throw persistenceError(`invalid lease timestamp "${now}"`)
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw persistenceError('leaseTtlMs must be a positive number')
  return new Date(base + ttlMs).toISOString()
}

export class SqliteToolInvocationStore implements ToolInvocationStore {
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec(readFileSync(join(migrationsDir, '0007_tool_invocations.sql'), 'utf8'))
    db.exec(readFileSync(join(migrationsDir, '0011_tool_invocation_leases.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteToolInvocationStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqliteToolInvocationStore.ensureSchema(db, migrationsDir)
    return new SqliteToolInvocationStore(db)
  }

  constructor(private readonly db: DatabaseSync) {}

  close(): void {
    this.db.close()
  }

  private static rowToRecord(row: Record<string, unknown>): ToolInvocationRecord {
    const resultJson = row['result_json']
    const errorJson = row['error_json']
    const result = typeof resultJson === 'string' && resultJson.length > 0
      ? JSON.parse(resultJson) as unknown
      : undefined
    const error = typeof errorJson === 'string' && errorJson.length > 0
      ? JSON.parse(errorJson) as ToolInvocationError
      : undefined
    const completedAt = row['completed_at']
    const planStepId = row['plan_step_id']
    const leaseOwner = row['lease_owner']
    const leaseExpiresAt = row['lease_expires_at']
    const fencingToken = row['fencing_token']
    return {
      invocationId: String(row['invocation_id']),
      ownerId: String(row['owner_id']) as OwnerId,
      executionId: String(row['execution_id']) as ExecutionId,
      lineageRootId: String(row['lineage_root_id']) as ExecutionId,
      ...(typeof planStepId === 'string' && planStepId.length > 0 && { planStepId }),
      toolId: String(row['tool_id']),
      idempotencyKey: String(row['idempotency_key']),
      argsDigest: String(row['args_digest']),
      status: String(row['status']) as ToolInvocationStatus,
      idempotent: Number(row['idempotent']) === 1,
      attempt: Number(row['attempt']),
      ...(result !== undefined && { result }),
      ...(error !== undefined && { error }),
      ...(typeof leaseOwner === 'string' && leaseOwner.length > 0 && { leaseOwner }),
      ...(typeof leaseExpiresAt === 'string' && leaseExpiresAt.length > 0 && { leaseExpiresAt }),
      ...(typeof fencingToken === 'number' && fencingToken > 0 && { fencingToken }),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
      ...(typeof completedAt === 'string' && completedAt.length > 0 && { completedAt }),
    }
  }

  private selectByKey(ownerId: OwnerId, idempotencyKey: string): Record<string, unknown> | undefined {
    return this.db
      .prepare(`${RECORD_SELECT} WHERE i.owner_id = ? AND i.idempotency_key = ?`)
      .get(ownerId, idempotencyKey) as Record<string, unknown> | undefined
  }

  private selectById(ownerId: OwnerId, invocationId: string): Record<string, unknown> | undefined {
    return this.db
      .prepare(`${RECORD_SELECT} WHERE i.owner_id = ? AND i.invocation_id = ?`)
      .get(ownerId, invocationId) as Record<string, unknown> | undefined
  }

  private writeLease(
    ownerId: OwnerId,
    invocationId: string,
    leaseOwner: string,
    leaseExpiresAt: string,
    fencingToken: number,
    now: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO tool_invocation_leases
           (invocation_id, owner_id, lease_owner, lease_expires_at, fencing_token, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(invocation_id) DO UPDATE SET
           lease_owner = excluded.lease_owner,
           lease_expires_at = excluded.lease_expires_at,
           fencing_token = excluded.fencing_token,
           updated_at = excluded.updated_at`,
      )
      .run(invocationId, ownerId, leaseOwner, leaseExpiresAt, fencingToken, now)
  }

  private expireLease(ownerId: OwnerId, invocationId: string, now: string): void {
    this.db
      .prepare(
        `UPDATE tool_invocation_leases
         SET lease_expires_at = ?, updated_at = ?
         WHERE owner_id = ? AND invocation_id = ?`,
      )
      .run(now, now, ownerId, invocationId)
  }

  private assertLeaseHolder(
    record: ToolInvocationRecord,
    fencingToken: number,
    now: string,
    operation: string,
  ): void {
    if (
      record.fencingToken === undefined ||
      record.fencingToken !== fencingToken
    ) {
      throw fencingError(
        `${operation} rejected: stale or invalid fencing token for invocation "${record.invocationId}"`,
      )
    }
    if (!leaseIsActive(record.leaseExpiresAt, now)) {
      throw fencingError(`${operation} rejected: lease expired for invocation "${record.invocationId}"`)
    }
  }

  private claimedResult(
    ownerId: OwnerId,
    invocationId: string,
    fencingToken: number,
    operation: string,
  ): ToolInvocationClaimResult {
    const row = this.selectById(ownerId, invocationId)
    if (row === undefined) throw persistenceError(`${operation}: invocation disappeared`)
    return {
      record: SqliteToolInvocationStore.rowToRecord(row),
      claimed: true,
      fencingToken,
    }
  }

  private withTransaction<T>(fn: () => T, operation: string): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      if (error instanceof NoraError) throw error
      const message = error instanceof Error ? error.message : String(error)
      throw persistenceError(`${operation}: ${message}`)
    }
  }

  async claim(input: ToolInvocationClaimInput): Promise<ToolInvocationClaimResult> {
    try {
      return this.withTransaction(() => {
        const leaseOwner = input.leaseOwner ?? `lease_${randomUUID()}`
        const ttlMs = input.leaseTtlMs ?? DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS
        const leaseExpiresAt = leaseExpiryOf(input.now, ttlMs)
        const existingRow = this.selectByKey(input.ownerId, input.idempotencyKey)

        if (existingRow === undefined) {
          const invocationId = toolInvocationIdOf(input.ownerId, input.idempotencyKey)
          this.db
            .prepare(
              `INSERT INTO tool_invocations
                 (invocation_id, owner_id, execution_id, lineage_root_id, plan_step_id,
                  tool_id, idempotency_key, args_digest, status, idempotent, attempt,
                  created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?, ?)`,
            )
            .run(
              invocationId,
              input.ownerId,
              input.executionId,
              input.lineageRootId,
              input.planStepId ?? null,
              input.toolId,
              input.idempotencyKey,
              input.argsDigest,
              input.idempotent ? 1 : 0,
              input.now,
              input.now,
            )
          this.db
            .prepare(
              `UPDATE tool_invocations
               SET status = 'running', attempt = attempt + 1, updated_at = ?
               WHERE owner_id = ? AND invocation_id = ? AND status = 'pending'`,
            )
            .run(input.now, input.ownerId, invocationId)
          this.writeLease(input.ownerId, invocationId, leaseOwner, leaseExpiresAt, 1, input.now)
          return this.claimedResult(input.ownerId, invocationId, 1, 'claim')
        }

        const existing = SqliteToolInvocationStore.rowToRecord(existingRow)
        if (existing.status === 'succeeded') {
          return { record: existing, claimed: false }
        }
        if (existing.status === 'outcome_unknown') {
          // Fail-closed terminal state: never reclaim or re-execute automatically.
          return { record: existing, claimed: false }
        }
        if (existing.status === 'failed') {
          // A retry inside the same execution (explicit plan retry) may
          // run again; a resume into a new execution must replay the
          // recorded failure instead of re-executing side effects.
          if (input.executionId === existing.executionId && input.idempotent) {
            const nextToken = (existing.fencingToken ?? 0) + 1
            this.db
              .prepare(
                `UPDATE tool_invocations
                 SET status = 'running', attempt = attempt + 1, error_json = NULL, updated_at = ?
                 WHERE owner_id = ? AND invocation_id = ?`,
              )
              .run(input.now, input.ownerId, existing.invocationId)
            this.writeLease(
              input.ownerId,
              existing.invocationId,
              leaseOwner,
              leaseExpiresAt,
              nextToken,
              input.now,
            )
            return this.claimedResult(input.ownerId, existing.invocationId, nextToken, 'claim')
          }
          return { record: existing, claimed: false }
        }

        // pending / running: enforce at most one active lease holder.
        const leaseActive =
          existing.status === 'running' && leaseIsActive(existing.leaseExpiresAt, input.now)
        const idempotent = existing.idempotent || input.idempotent
        if (leaseActive) {
          if (!idempotent && input.executionId !== existing.executionId) {
            // A different execution resumed an ambiguous non-idempotent
            // call while the previous owner's lease is still live. Revoke
            // the lease and fail closed without executing anything.
            this.db
              .prepare(
                `UPDATE tool_invocations
                 SET status = 'outcome_unknown', updated_at = ?, completed_at = ?
                 WHERE owner_id = ? AND invocation_id = ?`,
              )
              .run(input.now, input.now, input.ownerId, existing.invocationId)
            this.expireLease(input.ownerId, existing.invocationId, input.now)
            return { record: this.reloadRecord(input.ownerId, existing.invocationId), claimed: false }
          }
          // Duplicate request for the same active invocation: no new owner,
          // no new invocation and no concurrent execution.
          return { record: existing, claimed: false }
        }

        if (idempotent) {
          const nextToken = (existing.fencingToken ?? 0) + 1
          this.db
            .prepare(
              `UPDATE tool_invocations
               SET status = 'running', idempotent = 1, attempt = attempt + 1,
                   error_json = NULL, updated_at = ?
               WHERE owner_id = ? AND invocation_id = ?`,
            )
            .run(input.now, input.ownerId, existing.invocationId)
          this.writeLease(
            input.ownerId,
            existing.invocationId,
            leaseOwner,
            leaseExpiresAt,
            nextToken,
            input.now,
          )
          return this.claimedResult(input.ownerId, existing.invocationId, nextToken, 'claim')
        }

        // Non-idempotent invocation whose lease expired or is missing:
        // never re-execute automatically; record outcome_unknown fail-closed.
        this.db
          .prepare(
            `UPDATE tool_invocations
             SET status = 'outcome_unknown', updated_at = ?, completed_at = ?
             WHERE owner_id = ? AND invocation_id = ?`,
          )
          .run(input.now, input.now, input.ownerId, existing.invocationId)
        this.expireLease(input.ownerId, existing.invocationId, input.now)
        return { record: this.reloadRecord(input.ownerId, existing.invocationId), claimed: false }
      }, 'claim')
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const row = this.selectByKey(input.ownerId, input.idempotencyKey)
        if (row !== undefined) {
          return { record: SqliteToolInvocationStore.rowToRecord(row), claimed: false }
        }
      }
      throw error instanceof NoraError
        ? error
        : persistenceError(`claim: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private reloadRecord(ownerId: OwnerId, invocationId: string): ToolInvocationRecord {
    const row = this.selectById(ownerId, invocationId)
    if (row === undefined) throw persistenceError(`invocation "${invocationId}" disappeared`)
    return SqliteToolInvocationStore.rowToRecord(row)
  }

  async complete(
    ownerId: OwnerId,
    invocationId: string,
    completion: ToolInvocationCompletion,
  ): Promise<ToolInvocationRecord> {
    return this.withTransaction(() => {
      const existingRow = this.selectById(ownerId, invocationId)
      if (existingRow === undefined) throw persistenceError(`complete: invocation "${invocationId}" not found`)
      const existing = SqliteToolInvocationStore.rowToRecord(existingRow)
      if (existing.status !== 'running') {
        throw fencingError(
          `complete rejected: invocation "${invocationId}" is ${existing.status}, not running`,
        )
      }
      this.assertLeaseHolder(existing, completion.fencingToken, completion.now, 'complete')
      const updated = this.db
        .prepare(
          `UPDATE tool_invocations
           SET status = ?, result_json = ?, error_json = ?, updated_at = ?, completed_at = ?
           WHERE owner_id = ? AND invocation_id = ? AND status = 'running'`,
        )
        .run(
          completion.status,
          completion.result !== undefined ? JSON.stringify(completion.result) : null,
          completion.error !== undefined ? JSON.stringify(completion.error) : null,
          completion.now,
          completion.now,
          ownerId,
          invocationId,
        )
      if (Number(updated.changes) !== 1) {
        throw fencingError(`complete rejected: invocation "${invocationId}" changed concurrently`)
      }
      this.expireLease(ownerId, invocationId, completion.now)
      return this.reloadRecord(ownerId, invocationId)
    }, 'complete')
  }

  async renewLease(
    ownerId: OwnerId,
    invocationId: string,
    now: string,
    fencingToken: number,
    leaseTtlMs?: number,
  ): Promise<ToolInvocationRecord> {
    return this.withTransaction(() => {
      const existingRow = this.selectById(ownerId, invocationId)
      if (existingRow === undefined) {
        throw persistenceError(`renewLease: invocation "${invocationId}" not found`)
      }
      const existing = SqliteToolInvocationStore.rowToRecord(existingRow)
      if (existing.status !== 'running') {
        throw fencingError(
          `renewLease rejected: invocation "${invocationId}" is ${existing.status}, not running`,
        )
      }
      this.assertLeaseHolder(existing, fencingToken, now, 'renewLease')
      const ttlMs = leaseTtlMs ?? DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS
      const leaseExpiresAt = leaseExpiryOf(now, ttlMs)
      const updated = this.db
        .prepare(
          `UPDATE tool_invocation_leases
           SET lease_expires_at = ?, updated_at = ?
           WHERE owner_id = ? AND invocation_id = ? AND fencing_token = ?`,
        )
        .run(leaseExpiresAt, now, ownerId, invocationId, fencingToken)
      if (Number(updated.changes) !== 1) {
        throw fencingError(`renewLease rejected: invocation "${invocationId}" lease changed concurrently`)
      }
      this.db
        .prepare(
          `UPDATE tool_invocations
           SET updated_at = ?
           WHERE owner_id = ? AND invocation_id = ? AND status = 'running'`,
        )
        .run(now, ownerId, invocationId)
      return this.reloadRecord(ownerId, invocationId)
    }, 'renewLease')
  }

  async markOutcomeUnknown(
    ownerId: OwnerId,
    invocationId: string,
    now: string,
    fencingToken: number,
  ): Promise<ToolInvocationRecord> {
    return this.withTransaction(() => {
      const existingRow = this.selectById(ownerId, invocationId)
      if (existingRow === undefined) {
        throw persistenceError(`markOutcomeUnknown: invocation "${invocationId}" not found`)
      }
      const existing = SqliteToolInvocationStore.rowToRecord(existingRow)
      if (existing.status !== 'running') {
        throw fencingError(
          `markOutcomeUnknown rejected: invocation "${invocationId}" is ${existing.status}, not running`,
        )
      }
      this.assertLeaseHolder(existing, fencingToken, now, 'markOutcomeUnknown')
      const updated = this.db
        .prepare(
          `UPDATE tool_invocations
           SET status = 'outcome_unknown', updated_at = ?, completed_at = ?
           WHERE owner_id = ? AND invocation_id = ? AND status = 'running'`,
        )
        .run(now, now, ownerId, invocationId)
      if (Number(updated.changes) !== 1) {
        throw fencingError(
          `markOutcomeUnknown rejected: invocation "${invocationId}" changed concurrently`,
        )
      }
      this.expireLease(ownerId, invocationId, now)
      return this.reloadRecord(ownerId, invocationId)
    }, 'markOutcomeUnknown')
  }

  async getByKey(ownerId: OwnerId, idempotencyKey: string): Promise<ToolInvocationRecord | null> {
    const row = this.selectByKey(ownerId, idempotencyKey)
    return row === undefined ? null : SqliteToolInvocationStore.rowToRecord(row)
  }

  async listByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<readonly ToolInvocationRecord[]> {
    const rows = this.db
      .prepare(`${RECORD_SELECT} WHERE i.owner_id = ? AND i.execution_id = ? ORDER BY i.created_at ASC, i.invocation_id ASC`)
      .all(ownerId, executionId) as Record<string, unknown>[]
    return rows.map(SqliteToolInvocationStore.rowToRecord)
  }

  async listByLineageRoot(ownerId: OwnerId, lineageRootId: ExecutionId): Promise<readonly ToolInvocationRecord[]> {
    const rows = this.db
      .prepare(`${RECORD_SELECT} WHERE i.owner_id = ? AND i.lineage_root_id = ? ORDER BY i.created_at ASC, i.invocation_id ASC`)
      .all(ownerId, lineageRootId) as Record<string, unknown>[]
    return rows.map(SqliteToolInvocationStore.rowToRecord)
  }
}
