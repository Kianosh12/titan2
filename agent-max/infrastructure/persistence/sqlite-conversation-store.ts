/**
 * Durable ConversationStore + MessageStore on SQLite (node:sqlite, no new
 * dependency). Schema: migrations/0003_conversations_executions.sql.
 * Every read and write is owner-scoped; message ordering is the monotonic
 * per-conversation sequence assigned here, never timestamps.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { BotId, ConversationId, ExecutionId, MessageId, OwnerId } from '../../domain/identifiers.js'
import { BotIdOf, ConversationIdOf, ExecutionIdOf, MessageIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import type {
  Conversation,
  ConversationMessage,
  ConversationMessageInput,
  ConversationStatus,
  MessageRole,
} from '../../domain/conversations/conversation.js'
import { assertValidConversation, assertValidMessage } from '../../domain/conversations/conversation.js'
import type { ConversationStore, MessageStore } from '../../engine/contracts/stores.js'

export class SqliteConversationStore implements ConversationStore, MessageStore {
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0003_conversations_executions.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqliteConversationStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqliteConversationStore.ensureSchema(db, migrationsDir)
    return new SqliteConversationStore(db)
  }

  constructor(private readonly db: DatabaseSync) {}

  private static rowToConversation(row: Record<string, unknown>): Conversation {
    return {
      id: ConversationIdOf.of(String(row['id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      botId: BotIdOf.of(String(row['bot_id'])),
      ...(row['title'] !== null && row['title'] !== undefined && { title: String(row['title']) }),
      status: String(row['status']) as ConversationStatus,
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
      ...(row['archived_at'] !== null && row['archived_at'] !== undefined && { archivedAt: String(row['archived_at']) }),
    }
  }

  private static rowToMessage(row: Record<string, unknown>): ConversationMessage {
    return {
      id: MessageIdOf.of(String(row['id'])),
      conversationId: ConversationIdOf.of(String(row['conversation_id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      botId: BotIdOf.of(String(row['bot_id'])),
      role: String(row['role']) as MessageRole,
      content: String(row['content']),
      ...(row['execution_id'] !== null && row['execution_id'] !== undefined && {
        executionId: ExecutionIdOf.of(String(row['execution_id'])),
      }),
      ...(row['dedupe_key'] !== null && row['dedupe_key'] !== undefined && { dedupeKey: String(row['dedupe_key']) }),
      sequence: Number(row['sequence']),
      createdAt: String(row['created_at']),
    }
  }

  async save(conversation: Conversation): Promise<void> {
    assertValidConversation(conversation)
    try {
      this.db
        .prepare(
          `INSERT INTO conversations (id, owner_id, bot_id, title, status, created_at, updated_at, archived_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          conversation.id,
          conversation.ownerId,
          conversation.botId,
          conversation.title ?? null,
          conversation.status,
          conversation.createdAt,
          conversation.updatedAt,
          conversation.archivedAt ?? null,
        )
    } catch (error) {
      throw new NoraError({
        category: 'persistence_error',
        message: `conversation "${conversation.id}" could not be saved: ${(error as Error).message}`,
      })
    }
  }

  async get(conversationId: ConversationId, ownerId: OwnerId): Promise<Conversation | null> {
    const row = this.db
      .prepare('SELECT * FROM conversations WHERE id = ? AND owner_id = ?')
      .get(conversationId, ownerId) as Record<string, unknown> | undefined
    return row === undefined ? null : SqliteConversationStore.rowToConversation(row)
  }

  async listByOwner(
    ownerId: OwnerId,
    options?: { readonly botId?: BotId; readonly includeArchived?: boolean },
  ): Promise<readonly Conversation[]> {
    const includeArchived = options?.includeArchived === true
    const rows = options?.botId !== undefined
      ? (this.db
          .prepare(
            `SELECT * FROM conversations
             WHERE owner_id = ? AND bot_id = ? ${includeArchived ? '' : "AND status = 'active'"}
             ORDER BY updated_at DESC, id ASC`,
          )
          .all(ownerId, options.botId) as Record<string, unknown>[])
      : (this.db
          .prepare(
            `SELECT * FROM conversations
             WHERE owner_id = ? ${includeArchived ? '' : "AND status = 'active'"}
             ORDER BY updated_at DESC, id ASC`,
          )
          .all(ownerId) as Record<string, unknown>[])
    return rows.map((row) => SqliteConversationStore.rowToConversation(row))
  }

  async update(conversation: Conversation): Promise<Conversation> {
    assertValidConversation(conversation)
    const result = this.db
      .prepare(
        `UPDATE conversations
         SET title = ?, status = ?, updated_at = ?, archived_at = ?
         WHERE id = ? AND owner_id = ?`,
      )
      .run(
        conversation.title ?? null,
        conversation.status,
        conversation.updatedAt,
        conversation.archivedAt ?? null,
        conversation.id,
        conversation.ownerId,
      )
    if (Number(result.changes) === 0) {
      throw new NoraError({
        category: 'persistence_error',
        message: `conversation "${conversation.id}" does not exist for this owner`,
      })
    }
    return conversation
  }

  async append(
    message: ConversationMessageInput,
  ): Promise<{ readonly message: ConversationMessage; readonly appended: boolean }> {
    assertValidMessage(message)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (message.dedupeKey !== undefined) {
        const existing = this.db
          .prepare(
            'SELECT * FROM conversation_messages WHERE conversation_id = ? AND owner_id = ? AND dedupe_key = ?',
          )
          .get(message.conversationId, message.ownerId, message.dedupeKey) as Record<string, unknown> | undefined
        if (existing !== undefined) {
          this.db.exec('COMMIT')
          return { message: SqliteConversationStore.rowToMessage(existing), appended: false }
        }
      }
      const conversation = this.db
        .prepare('SELECT id FROM conversations WHERE id = ? AND owner_id = ?')
        .get(message.conversationId, message.ownerId) as Record<string, unknown> | undefined
      if (conversation === undefined) {
        throw new NoraError({
          category: 'persistence_error',
          message: `conversation "${message.conversationId}" does not exist for this owner`,
        })
      }
      const seqRow = this.db
        .prepare('SELECT COALESCE(MAX(sequence), 0) AS seq FROM conversation_messages WHERE conversation_id = ?')
        .get(message.conversationId) as { seq: number }
      const sequence = Number(seqRow.seq) + 1
      this.db
        .prepare(
          `INSERT INTO conversation_messages
             (id, conversation_id, owner_id, bot_id, role, content, execution_id, dedupe_key, sequence, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.conversationId,
          message.ownerId,
          message.botId,
          message.role,
          message.content,
          message.executionId ?? null,
          message.dedupeKey ?? null,
          sequence,
          message.createdAt,
        )
      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND owner_id = ?')
        .run(message.createdAt, message.conversationId, message.ownerId)
      this.db.exec('COMMIT')
      return {
        message: {
          id: message.id,
          conversationId: message.conversationId,
          ownerId: message.ownerId,
          botId: message.botId,
          role: message.role,
          content: message.content,
          ...(message.executionId !== undefined && { executionId: message.executionId }),
          ...(message.dedupeKey !== undefined && { dedupeKey: message.dedupeKey }),
          sequence,
          createdAt: message.createdAt,
        },
        appended: true,
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      if (error instanceof NoraError) throw error
      throw new NoraError({
        category: 'persistence_error',
        message: `message "${message.id}" could not be appended: ${(error as Error).message}`,
      })
    }
  }

  async listByConversation(
    conversationId: ConversationId,
    ownerId: OwnerId,
    options?: { readonly limit?: number },
  ): Promise<readonly ConversationMessage[]> {
    const limit = options?.limit
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new NoraError({ category: 'validation', message: 'limit: must be a positive integer' })
    }
    if (limit === undefined) {
      const rows = this.db
        .prepare(
          'SELECT * FROM conversation_messages WHERE conversation_id = ? AND owner_id = ? ORDER BY sequence ASC',
        )
        .all(conversationId, ownerId) as Record<string, unknown>[]
      return rows.map((row) => SqliteConversationStore.rowToMessage(row))
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM conversation_messages
           WHERE conversation_id = ? AND owner_id = ?
           ORDER BY sequence DESC
           LIMIT ?
         ) ORDER BY sequence ASC`,
      )
      .all(conversationId, ownerId, limit) as Record<string, unknown>[]
    return rows.map((row) => SqliteConversationStore.rowToMessage(row))
  }

  async getByDedupeKey(
    conversationId: ConversationId,
    ownerId: OwnerId,
    dedupeKey: string,
  ): Promise<ConversationMessage | null> {
    const row = this.db
      .prepare(
        'SELECT * FROM conversation_messages WHERE conversation_id = ? AND owner_id = ? AND dedupe_key = ?',
      )
      .get(conversationId, ownerId, dedupeKey) as Record<string, unknown> | undefined
    return row === undefined ? null : SqliteConversationStore.rowToMessage(row)
  }

  async listByExecution(
    conversationId: ConversationId,
    ownerId: OwnerId,
    executionId: ExecutionId,
  ): Promise<readonly ConversationMessage[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE conversation_id = ? AND owner_id = ? AND execution_id = ?
         ORDER BY sequence ASC`,
      )
      .all(conversationId, ownerId, executionId) as Record<string, unknown>[]
    return rows.map((row) => SqliteConversationStore.rowToMessage(row))
  }
}
