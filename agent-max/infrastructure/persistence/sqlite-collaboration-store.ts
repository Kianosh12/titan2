/**
 * Durable CollaborationStore on SQLite (node:sqlite).
 * Schema: migrations/0005_collaboration_phase5.sql. Every query is
 * owner-scoped; status transitions use compare-and-set updates.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import {
  BotIdOf,
  EvidenceIdOf,
  GroupIdOf,
  MessageIdOf,
  OwnerIdOf,
  TaskIdOf,
} from '../../domain/identifiers.js'
import type {
  BotId,
  EvidenceId,
  GroupId,
  MessageId,
  OwnerId,
  TaskId,
} from '../../domain/identifiers.js'
import type {
  CollaborationGroup,
  DelegationRecord,
  DelegationStatus,
  GroupMember,
  GroupMessage,
  GroupMessageKind,
  GroupSettings,
  GroupRole,
  GroupTask,
  GroupTaskStatus,
  SharedEvidence,
} from '../../domain/collaboration/collaboration.js'
import type { CollaborationStore } from '../../engine/contracts/collaboration-store.js'

function persistenceError(message: string): NoraError {
  return new NoraError({ category: 'persistence_error', message })
}

export class SqliteCollaborationStore implements CollaborationStore {
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0005_collaboration_phase5.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteCollaborationStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqliteCollaborationStore.ensureSchema(db, migrationsDir)
    return new SqliteCollaborationStore(db)
  }

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS nora_group_settings (
        group_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        archived_at TEXT,
        config_json TEXT NOT NULL DEFAULT '{}'
      );
    `)
  }

  private run(sql: string, params: readonly (string | number | null)[]): void {
    try {
      this.db.prepare(sql).run(...params)
    } catch (error) {
      if (error instanceof NoraError) throw error
      throw persistenceError(`collaboration store write failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  private getRow(sql: string, params: readonly (string | number | null)[]): Record<string, unknown> | undefined {
    return this.db.prepare(sql).get(...params) as Record<string, unknown> | undefined
  }

  private allRows(sql: string, params: readonly (string | number | null)[]): readonly Record<string, unknown>[] {
    return this.db.prepare(sql).all(...params) as Record<string, unknown>[]
  }

  // ------------------------------------------------------------------
  // Delegations
  // ------------------------------------------------------------------

  private static rowToDelegation(row: Record<string, unknown>): DelegationRecord {
    return {
      delegationId: String(row['delegation_id']),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      parentBotId: BotIdOf.of(String(row['parent_bot_id'])),
      delegateBotId: BotIdOf.of(String(row['delegate_bot_id'])),
      ...(row['parent_execution_id'] != null && { parentExecutionId: String(row['parent_execution_id']) }),
      ...(row['execution_id'] != null && { executionId: String(row['execution_id']) }),
      task: String(row['task']),
      depth: Number(row['depth']),
      status: String(row['status']) as DelegationStatus,
      ...(row['result_summary'] != null && { resultSummary: String(row['result_summary']) }),
      ...(row['error_category'] != null && { errorCategory: String(row['error_category']) }),
      ...(row['error_message'] != null && { errorMessage: String(row['error_message']) }),
      ...(row['idempotency_key'] != null && { idempotencyKey: String(row['idempotency_key']) }),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async saveDelegation(record: DelegationRecord): Promise<void> {
    this.run(
      `INSERT INTO nora_delegations (
        delegation_id, owner_id, parent_bot_id, delegate_bot_id, parent_execution_id,
        execution_id, task, depth, status, result_summary, error_category, error_message,
        idempotency_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.delegationId,
        record.ownerId,
        record.parentBotId,
        record.delegateBotId,
        record.parentExecutionId ?? null,
        record.executionId ?? null,
        record.task,
        record.depth,
        record.status,
        record.resultSummary ?? null,
        record.errorCategory ?? null,
        record.errorMessage ?? null,
        record.idempotencyKey ?? null,
        record.createdAt,
        record.updatedAt,
      ],
    )
  }

  async getDelegation(delegationId: string, ownerId: OwnerId): Promise<DelegationRecord | null> {
    const row = this.getRow(
      'SELECT * FROM nora_delegations WHERE delegation_id = ? AND owner_id = ?',
      [delegationId, ownerId],
    )
    return row === undefined ? null : SqliteCollaborationStore.rowToDelegation(row)
  }

  async findDelegationByKey(ownerId: OwnerId, idempotencyKey: string): Promise<DelegationRecord | null> {
    const row = this.getRow(
      'SELECT * FROM nora_delegations WHERE owner_id = ? AND idempotency_key = ?',
      [ownerId, idempotencyKey],
    )
    return row === undefined ? null : SqliteCollaborationStore.rowToDelegation(row)
  }

  async updateDelegation(record: DelegationRecord, expectedStatus?: DelegationStatus): Promise<DelegationRecord | null> {
    const sql = expectedStatus === undefined
      ? `UPDATE nora_delegations SET execution_id = ?, status = ?, result_summary = ?, error_category = ?,
           error_message = ?, updated_at = ? WHERE delegation_id = ? AND owner_id = ?`
      : `UPDATE nora_delegations SET execution_id = ?, status = ?, result_summary = ?, error_category = ?,
           error_message = ?, updated_at = ? WHERE delegation_id = ? AND owner_id = ? AND status = ?`
    const params: (string | number | null)[] = [
      record.executionId ?? null,
      record.status,
      record.resultSummary ?? null,
      record.errorCategory ?? null,
      record.errorMessage ?? null,
      record.updatedAt,
      record.delegationId,
      record.ownerId,
      ...(expectedStatus !== undefined ? [expectedStatus] : []),
    ]
    try {
      const result = this.db.prepare(sql).run(...params)
      if (Number(result.changes) === 0) return null
    } catch (error) {
      throw persistenceError(`collaboration delegation update failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
    return this.getDelegation(record.delegationId, record.ownerId)
  }

  async listDelegations(ownerId: OwnerId, options?: { readonly parentBotId?: BotId }): Promise<readonly DelegationRecord[]> {
    const rows = options?.parentBotId !== undefined
      ? this.allRows(
        'SELECT * FROM nora_delegations WHERE owner_id = ? AND parent_bot_id = ? ORDER BY created_at ASC',
        [ownerId, options.parentBotId],
      )
      : this.allRows('SELECT * FROM nora_delegations WHERE owner_id = ? ORDER BY created_at ASC', [ownerId])
    return rows.map(SqliteCollaborationStore.rowToDelegation)
  }

  // ------------------------------------------------------------------
  // Groups and members
  // ------------------------------------------------------------------

  async saveGroup(group: CollaborationGroup): Promise<void> {
    this.run(
      'INSERT INTO nora_groups (group_id, owner_id, name, created_at) VALUES (?, ?, ?, ?)',
      [group.groupId, group.ownerId, group.name, group.createdAt],
    )
  }

  async getGroup(groupId: GroupId, ownerId: OwnerId): Promise<CollaborationGroup | null> {
    const row = this.getRow('SELECT * FROM nora_groups WHERE group_id = ? AND owner_id = ?', [groupId, ownerId])
    if (row === undefined) return null
    return {
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      name: String(row['name']),
      createdAt: String(row['created_at']),
    }
  }

  async listGroups(ownerId: OwnerId): Promise<readonly CollaborationGroup[]> {
    const rows = this.allRows('SELECT * FROM nora_groups WHERE owner_id = ? ORDER BY created_at ASC', [ownerId])
    return rows.map((row) => ({
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      name: String(row['name']),
      createdAt: String(row['created_at']),
    }))
  }

  async updateGroupName(groupId: GroupId, ownerId: OwnerId, name: string): Promise<CollaborationGroup | null> {
    this.run('UPDATE nora_groups SET name = ? WHERE group_id = ? AND owner_id = ?', [name, groupId, ownerId])
    return this.getGroup(groupId, ownerId)
  }

  async getGroupSettings(groupId: GroupId, ownerId: OwnerId): Promise<GroupSettings | null> {
    const row = this.getRow(
      'SELECT * FROM nora_group_settings WHERE group_id = ? AND owner_id = ?',
      [groupId, ownerId],
    )
    if (row === undefined) return null
    let config: GroupSettings['config'] = {}
    try {
      const parsed = JSON.parse(String(row['config_json'] ?? '{}')) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed as GroupSettings['config']
    } catch {
      config = {}
    }
    return {
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      ...(row['archived_at'] != null && { archivedAt: String(row['archived_at']) }),
      config,
    }
  }

  async saveGroupSettings(settings: GroupSettings): Promise<void> {
    this.run(
      `INSERT INTO nora_group_settings (group_id, owner_id, archived_at, config_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET archived_at = excluded.archived_at, config_json = excluded.config_json
       WHERE owner_id = excluded.owner_id`,
      [
        settings.groupId,
        settings.ownerId,
        settings.archivedAt ?? null,
        JSON.stringify(settings.config ?? {}),
      ],
    )
  }

  async listGroupSettings(ownerId: OwnerId): Promise<readonly GroupSettings[]> {
    return this.allRows(
      'SELECT * FROM nora_group_settings WHERE owner_id = ? ORDER BY group_id ASC',
      [ownerId],
    ).map((row) => {
      let config: GroupSettings['config'] = {}
      try {
        const parsed = JSON.parse(String(row['config_json'] ?? '{}')) as unknown
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed as GroupSettings['config']
      } catch {
        config = {}
      }
      return {
        groupId: GroupIdOf.of(String(row['group_id'])),
        ownerId: OwnerIdOf.of(String(row['owner_id'])),
        ...(row['archived_at'] != null && { archivedAt: String(row['archived_at']) }),
        config,
      }
    })
  }

  async addMember(member: GroupMember): Promise<void> {
    this.run(
      'INSERT OR IGNORE INTO nora_group_members (group_id, owner_id, bot_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
      [member.groupId, member.ownerId, member.botId, member.role, member.joinedAt],
    )
  }

  private static rowToMember(row: Record<string, unknown>): GroupMember {
    return {
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      botId: BotIdOf.of(String(row['bot_id'])),
      role: String(row['role']) as GroupRole,
      joinedAt: String(row['joined_at']),
    }
  }

  async getMember(groupId: GroupId, botId: BotId, ownerId: OwnerId): Promise<GroupMember | null> {
    const row = this.getRow(
      'SELECT * FROM nora_group_members WHERE group_id = ? AND bot_id = ? AND owner_id = ?',
      [groupId, botId, ownerId],
    )
    return row === undefined ? null : SqliteCollaborationStore.rowToMember(row)
  }

  async listMembers(groupId: GroupId, ownerId: OwnerId): Promise<readonly GroupMember[]> {
    return this.allRows(
      'SELECT * FROM nora_group_members WHERE group_id = ? AND owner_id = ? ORDER BY joined_at ASC',
      [groupId, ownerId],
    ).map(SqliteCollaborationStore.rowToMember)
  }

  // ------------------------------------------------------------------
  // Group tasks
  // ------------------------------------------------------------------

  private static rowToTask(row: Record<string, unknown>): GroupTask {
    return {
      taskId: TaskIdOf.of(String(row['task_id'])),
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      title: String(row['title']),
      description: String(row['description']),
      dependsOn: JSON.parse(String(row['depends_on_json'])) as TaskId[],
      ...(row['assigned_bot_id'] != null && { assignedBotId: BotIdOf.of(String(row['assigned_bot_id'])) }),
      status: String(row['status']) as GroupTaskStatus,
      ...(row['result_summary'] != null && { resultSummary: String(row['result_summary']) }),
      ...(row['error_message'] != null && { errorMessage: String(row['error_message']) }),
      attempts: Number(row['attempts']),
      ...(row['dedupe_key'] != null && { dedupeKey: String(row['dedupe_key']) }),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    }
  }

  async saveTask(task: GroupTask): Promise<void> {
    this.run(
      `INSERT INTO nora_group_tasks (
        task_id, group_id, owner_id, title, description, depends_on_json,
        assigned_bot_id, status, result_summary, error_message, attempts, dedupe_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        task.taskId,
        task.groupId,
        task.ownerId,
        task.title,
        task.description,
        JSON.stringify(task.dependsOn),
        task.assignedBotId ?? null,
        task.status,
        task.resultSummary ?? null,
        task.errorMessage ?? null,
        task.attempts,
        task.dedupeKey ?? null,
        task.createdAt,
        task.updatedAt,
      ],
    )
  }

  async getTask(taskId: TaskId, ownerId: OwnerId): Promise<GroupTask | null> {
    const row = this.getRow('SELECT * FROM nora_group_tasks WHERE task_id = ? AND owner_id = ?', [taskId, ownerId])
    return row === undefined ? null : SqliteCollaborationStore.rowToTask(row)
  }

  async findTaskByDedupe(groupId: GroupId, ownerId: OwnerId, dedupeKey: string): Promise<GroupTask | null> {
    const row = this.getRow(
      'SELECT * FROM nora_group_tasks WHERE group_id = ? AND owner_id = ? AND dedupe_key = ?',
      [groupId, ownerId, dedupeKey],
    )
    return row === undefined ? null : SqliteCollaborationStore.rowToTask(row)
  }

  async listTasks(groupId: GroupId, ownerId: OwnerId): Promise<readonly GroupTask[]> {
    return this.allRows(
      'SELECT * FROM nora_group_tasks WHERE group_id = ? AND owner_id = ? ORDER BY created_at ASC, task_id ASC',
      [groupId, ownerId],
    ).map(SqliteCollaborationStore.rowToTask)
  }

  async updateTask(task: GroupTask, expectedStatus?: GroupTaskStatus): Promise<GroupTask | null> {
    const sql = expectedStatus === undefined
      ? `UPDATE nora_group_tasks SET status = ?, result_summary = ?, error_message = ?, attempts = ?, updated_at = ?
           WHERE task_id = ? AND owner_id = ?`
      : `UPDATE nora_group_tasks SET status = ?, result_summary = ?, error_message = ?, attempts = ?, updated_at = ?
           WHERE task_id = ? AND owner_id = ? AND status = ?`
    const params: (string | number | null)[] = [
      task.status,
      task.resultSummary ?? null,
      task.errorMessage ?? null,
      task.attempts,
      task.updatedAt,
      task.taskId,
      task.ownerId,
      ...(expectedStatus !== undefined ? [expectedStatus] : []),
    ]
    try {
      const result = this.db.prepare(sql).run(...params)
      if (Number(result.changes) === 0) return null
    } catch (error) {
      throw persistenceError(`collaboration task update failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
    return this.getTask(task.taskId, task.ownerId)
  }

  // ------------------------------------------------------------------
  // Group messages and evidence
  // ------------------------------------------------------------------

  private static rowToMessage(row: Record<string, unknown>): GroupMessage {
    const senderRaw = String(row['sender_bot_id'])
    return {
      messageId: MessageIdOf.of(String(row['message_id'])),
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      senderBotId: senderRaw === 'user' ? ('user' as BotId) : BotIdOf.of(senderRaw),
      kind: String(row['kind']) as GroupMessageKind,
      content: String(row['content']),
      ...(row['dedupe_key'] != null && { dedupeKey: String(row['dedupe_key']) }),
      createdAt: String(row['created_at']),
    }
  }

  async appendMessage(message: GroupMessage): Promise<{ readonly message: GroupMessage; readonly appended: boolean }> {
    try {
      const result = this.db.prepare(
        `INSERT OR IGNORE INTO nora_group_messages (
          message_id, group_id, owner_id, sender_bot_id, kind, content, dedupe_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        message.messageId,
        message.groupId,
        message.ownerId,
        message.senderBotId,
        message.kind,
        message.content,
        message.dedupeKey ?? null,
        message.createdAt,
      )
      if (Number(result.changes) === 0 && message.dedupeKey !== undefined) {
        const existing = await this.getMessageByDedupe(message.groupId, message.ownerId, message.dedupeKey)
        if (existing !== null) return { message: existing, appended: false }
      }
      return { message, appended: Number(result.changes) > 0 }
    } catch (error) {
      throw persistenceError(`collaboration message append failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  async getMessageByDedupe(groupId: GroupId, ownerId: OwnerId, dedupeKey: string): Promise<GroupMessage | null> {
    const row = this.getRow(
      'SELECT * FROM nora_group_messages WHERE group_id = ? AND owner_id = ? AND dedupe_key = ?',
      [groupId, ownerId, dedupeKey],
    )
    return row === undefined ? null : SqliteCollaborationStore.rowToMessage(row)
  }

  async listMessages(groupId: GroupId, ownerId: OwnerId, options?: { readonly limit?: number }): Promise<readonly GroupMessage[]> {
    const rows = this.allRows(
      'SELECT * FROM nora_group_messages WHERE group_id = ? AND owner_id = ? ORDER BY created_at ASC, message_id ASC',
      [groupId, ownerId],
    )
    const messages = rows.map(SqliteCollaborationStore.rowToMessage)
    if (options?.limit !== undefined && options.limit > 0) return messages.slice(-options.limit)
    return messages
  }

  async saveEvidence(evidence: SharedEvidence): Promise<void> {
    this.run(
      `INSERT INTO nora_group_evidence (
        evidence_id, group_id, owner_id, source_bot_id, kind, content, shared, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        evidence.evidenceId,
        evidence.groupId,
        evidence.ownerId,
        evidence.sourceBotId,
        evidence.kind,
        evidence.content,
        evidence.shared ? 1 : 0,
        evidence.createdAt,
      ],
    )
  }

  async listEvidence(groupId: GroupId, ownerId: OwnerId, options?: { readonly sharedOnly?: boolean }): Promise<readonly SharedEvidence[]> {
    const rows = options?.sharedOnly === true
      ? this.allRows(
        'SELECT * FROM nora_group_evidence WHERE group_id = ? AND owner_id = ? AND shared = 1 ORDER BY created_at ASC',
        [groupId, ownerId],
      )
      : this.allRows(
        'SELECT * FROM nora_group_evidence WHERE group_id = ? AND owner_id = ? ORDER BY created_at ASC',
        [groupId, ownerId],
      )
    return rows.map((row) => ({
      evidenceId: EvidenceIdOf.of(String(row['evidence_id'])),
      groupId: GroupIdOf.of(String(row['group_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      sourceBotId: BotIdOf.of(String(row['source_bot_id'])),
      kind: String(row['kind']),
      content: String(row['content']),
      shared: Number(row['shared']) === 1,
      createdAt: String(row['created_at']),
    }))
  }
}
