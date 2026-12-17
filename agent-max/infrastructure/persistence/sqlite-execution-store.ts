/**
 * Durable ExecutionStore + EventRecordStore on SQLite (node:sqlite).
 * Schema: migrations/0003_conversations_executions.sql. Every query is
 * owner-scoped; the unique partial index (owner_id, request_id) is the
 * idempotency backstop for retried submissions.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { AgentId, ConversationId, CorrelationId, ExecutionId, OwnerId, TaskId } from '../../domain/identifiers.js'
import { AgentIdOf, ConversationIdOf, CorrelationIdOf, ExecutionIdOf, OwnerIdOf, TaskIdOf } from '../../domain/identifiers.js'
import type { ExecutionInput, ExecutionRecord } from '../../domain/executions/execution.js'
import type { ExecutionStatus } from '../../domain/executions/execution-status.js'
import type { EventEnvelope } from '../../domain/events/domain-events.js'
import type { EventRecordStore, EventRetentionStore, ExecutionStore } from '../../engine/contracts/stores.js'

export class SqliteExecutionStore implements ExecutionStore {
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0003_conversations_executions.sql'), 'utf8'))
    db.exec(readFileSync(join(migrationsDir, '0008_execution_lineage.sql'), 'utf8'))
    db.exec(readFileSync(join(migrationsDir, '0010_event_retention.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteExecutionStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqliteExecutionStore.ensureSchema(db, migrationsDir)
    return new SqliteExecutionStore(db)
  }

  constructor(private readonly db: DatabaseSync) {}

  private static rowToRecord(row: Record<string, unknown>): ExecutionRecord {
    const failureJson = row['failure_json']
    const failure = typeof failureJson === 'string' && failureJson.length > 0
      ? (JSON.parse(failureJson) as { category: string; code: string; message: string })
      : undefined
    return {
      executionId: ExecutionIdOf.of(String(row['execution_id'])),
      agentId: AgentIdOf.of(String(row['agent_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      ...(row['conversation_id'] !== null && row['conversation_id'] !== undefined && {
        conversationId: ConversationIdOf.of(String(row['conversation_id'])),
      }),
      ...(row['correlation_id'] !== null && row['correlation_id'] !== undefined && {
        correlationId: CorrelationIdOf.of(String(row['correlation_id'])),
      }),
      ...(row['root_task_id'] !== null && row['root_task_id'] !== undefined && {
        rootTaskId: TaskIdOf.of(String(row['root_task_id'])),
      }),
      ...(row['request_id'] !== null && row['request_id'] !== undefined && {
        requestId: String(row['request_id']),
      }),
      status: String(row['status']) as ExecutionStatus,
      input: JSON.parse(String(row['input_json'])) as ExecutionInput,
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
      ...(row['started_at'] !== null && row['started_at'] !== undefined && { startedAt: String(row['started_at']) }),
      ...(row['finished_at'] !== null && row['finished_at'] !== undefined && { finishedAt: String(row['finished_at']) }),
      ...(row['output_summary'] !== null && row['output_summary'] !== undefined && {
        outputSummary: String(row['output_summary']),
      }),
      ...(failure !== undefined && { failure }),
      ...(row['lineage_parent_execution_id'] !== null && row['lineage_parent_execution_id'] !== undefined && {
        parentExecutionId: ExecutionIdOf.of(String(row['lineage_parent_execution_id'])),
      }),
      ...(row['lineage_resumed_from_execution_id'] !== null && row['lineage_resumed_from_execution_id'] !== undefined && {
        resumedFromExecutionId: ExecutionIdOf.of(String(row['lineage_resumed_from_execution_id'])),
      }),
      ...(row['lineage_resume_generation'] !== null && row['lineage_resume_generation'] !== undefined && {
        resumeGeneration: Number(row['lineage_resume_generation']),
      }),
      ...(row['lineage_root_id'] !== null && row['lineage_root_id'] !== undefined && {
        lineageRootId: ExecutionIdOf.of(String(row['lineage_root_id'])),
      }),
    }
  }

  private static readonly SELECT_WITH_LINEAGE = `
    SELECT e.*,
           l.parent_execution_id AS lineage_parent_execution_id,
           l.resumed_from_execution_id AS lineage_resumed_from_execution_id,
           l.resume_generation AS lineage_resume_generation,
           l.lineage_root_id AS lineage_root_id
    FROM executions e
    LEFT JOIN execution_lineage l ON l.execution_id = e.execution_id`

  async save(record: ExecutionRecord): Promise<void> {
    const lineageRootId = record.lineageRootId ?? record.executionId
    const resumeGeneration = record.resumeGeneration ?? 0
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(
          `INSERT INTO executions
             (execution_id, owner_id, agent_id, conversation_id, correlation_id, root_task_id, request_id,
              status, input_json, output_summary, failure_json, created_at, updated_at, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.executionId,
          record.ownerId,
          record.agentId,
          record.conversationId ?? null,
          record.correlationId ?? null,
          record.rootTaskId ?? null,
          record.requestId ?? null,
          record.status,
          JSON.stringify(record.input),
          record.outputSummary ?? null,
          record.failure === undefined ? null : JSON.stringify(record.failure),
          record.createdAt,
          record.updatedAt,
          record.startedAt ?? null,
          record.finishedAt ?? null,
        )
      this.db
        .prepare(
          `INSERT INTO execution_lineage
             (execution_id, owner_id, lineage_root_id, parent_execution_id, resumed_from_execution_id, resume_generation, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.executionId,
          record.ownerId,
          lineageRootId,
          record.parentExecutionId ?? null,
          record.resumedFromExecutionId ?? null,
          resumeGeneration,
          record.createdAt,
        )
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw new NoraError({
        category: 'persistence_error',
        message: `execution "${record.executionId}" could not be saved: ${(error as Error).message}`,
      })
    }
  }

  async get(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord | null> {
    const row = this.db
      .prepare(`${SqliteExecutionStore.SELECT_WITH_LINEAGE} WHERE e.execution_id = ? AND e.owner_id = ?`)
      .get(executionId, ownerId) as Record<string, unknown> | undefined
    return row === undefined ? null : SqliteExecutionStore.rowToRecord(row)
  }

  async listByOwner(ownerId: OwnerId): Promise<readonly ExecutionRecord[]> {
    const rows = this.db
      .prepare(`${SqliteExecutionStore.SELECT_WITH_LINEAGE} WHERE e.owner_id = ? ORDER BY e.created_at ASC, e.execution_id ASC`)
      .all(ownerId) as Record<string, unknown>[]
    return rows.map((row) => SqliteExecutionStore.rowToRecord(row))
  }

  async listByLineageRoot(ownerId: OwnerId, lineageRootId: ExecutionId): Promise<readonly ExecutionRecord[]> {
    const rows = this.db
      .prepare(
        `${SqliteExecutionStore.SELECT_WITH_LINEAGE}
         WHERE e.owner_id = ? AND l.lineage_root_id = ?
         ORDER BY l.resume_generation ASC, e.created_at ASC, e.execution_id ASC`,
      )
      .all(ownerId, lineageRootId) as Record<string, unknown>[]
    return rows.map((row) => SqliteExecutionStore.rowToRecord(row))
  }

  async updateStatus(record: ExecutionRecord): Promise<ExecutionRecord> {
    const result = this.db
      .prepare(
        `UPDATE executions
         SET status = ?, input_json = ?, output_summary = ?, failure_json = ?,
             updated_at = ?, started_at = ?, finished_at = ?
         WHERE execution_id = ? AND owner_id = ?`,
      )
      .run(
        record.status,
        JSON.stringify(record.input),
        record.outputSummary ?? null,
        record.failure === undefined ? null : JSON.stringify(record.failure),
        record.updatedAt,
        record.startedAt ?? null,
        record.finishedAt ?? null,
        record.executionId,
        record.ownerId,
      )
    if (Number(result.changes) === 0) {
      throw new NoraError({
        category: 'persistence_error',
        message: `execution "${record.executionId}" does not exist for this owner`,
      })
    }
    return { ...record }
  }

  async findByRequestId(ownerId: OwnerId, requestId: string): Promise<ExecutionRecord | null> {
    const row = this.db
      .prepare(`${SqliteExecutionStore.SELECT_WITH_LINEAGE} WHERE e.owner_id = ? AND e.request_id = ?`)
      .get(ownerId, requestId) as Record<string, unknown> | undefined
    return row === undefined ? null : SqliteExecutionStore.rowToRecord(row)
  }

}

/**
 * Durable event log over the same database. Kept as its own adapter
 * because EventRecordStore.listByOwner and ExecutionStore.listByOwner
 * share a name but return different record types.
 */
export class SqliteEventRecordStore implements EventRecordStore, EventRetentionStore {
  constructor(private readonly db: DatabaseSync) {}

  async append(event: EventEnvelope): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO execution_events
             (event_id, owner_id, type, occurred_at, schema_version, envelope_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.eventId,
          event.ownerId,
          event.type,
          event.occurredAt,
          event.schemaVersion,
          JSON.stringify(event),
        )
    } catch (error) {
      throw new NoraError({
        category: 'persistence_error',
        message: `event "${event.eventId}" could not be recorded: ${(error as Error).message}`,
      })
    }
  }

  async listByOwner(ownerId: OwnerId): Promise<readonly EventEnvelope[]> {
    const rows = this.db
      .prepare('SELECT envelope_json FROM execution_events WHERE owner_id = ? ORDER BY occurred_at ASC, event_id ASC')
      .all(ownerId) as Record<string, unknown>[]
    return rows.map((row) => JSON.parse(String(row['envelope_json'])) as EventEnvelope)
  }

  async listRetentionCandidates(
    ownerId: OwnerId,
    options: {
      readonly olderThan: string
      readonly limit: number
      readonly after?: { readonly occurredAt: string; readonly eventId: string }
    },
  ): Promise<readonly EventEnvelope[]> {
    const limit = Math.max(0, Math.floor(options.limit))
    if (limit === 0) return []
    const rows = options.after === undefined
      ? this.db
          .prepare(
            `SELECT envelope_json FROM execution_events
             WHERE owner_id = ? AND occurred_at < ?
             ORDER BY occurred_at ASC, event_id ASC
             LIMIT ?`,
          )
          .all(ownerId, options.olderThan, limit) as Record<string, unknown>[]
      : this.db
          .prepare(
            `SELECT envelope_json FROM execution_events
             WHERE owner_id = ? AND occurred_at < ?
               AND (occurred_at > ? OR (occurred_at = ? AND event_id > ?))
             ORDER BY occurred_at ASC, event_id ASC
             LIMIT ?`,
          )
          .all(
            ownerId,
            options.olderThan,
            options.after.occurredAt,
            options.after.occurredAt,
            options.after.eventId,
            limit,
          ) as Record<string, unknown>[]
    return rows.map((row) => JSON.parse(String(row['envelope_json'])) as EventEnvelope)
  }

  async deleteEventsByIds(ownerId: OwnerId, eventIds: readonly string[]): Promise<number> {
    const uniqueIds = [...new Set(eventIds)]
    if (uniqueIds.length === 0) return 0
    let deleted = 0
    try {
      this.db.exec('BEGIN IMMEDIATE')
      const statement = this.db.prepare(
        `DELETE FROM execution_events WHERE owner_id = ? AND event_id IN (${uniqueIds.map(() => '?').join(', ')})`,
      )
      const result = statement.run(ownerId, ...uniqueIds)
      deleted = Number(result.changes)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw new NoraError({
        category: 'persistence_error',
        message: `events could not be pruned: ${(error as Error).message}`,
      })
    }
    return deleted
  }
}
