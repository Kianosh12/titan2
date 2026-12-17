/**
 * Durable PersonalBotStore on SQLite (node:sqlite, no new dependency).
 * Schema is created additively on first use via `ensureSchema` (migration
 * 0002 in migrations/0002_personal_bots.sql); every query is owner-scoped
 * so a bot stored under another owner is indistinguishable from a
 * nonexistent one.
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoraError } from '../../domain/errors.js'
import type { AgentId, BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { AgentIdOf, BotIdOf, ConversationIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import type { PersonalBot, PersonalBotStatus } from '../../domain/bots/personal-bot.js'
import { assertValidPersonalBot } from '../../domain/bots/personal-bot.js'
import type { PersonalBotRecord, PersonalBotStore } from '../../engine/contracts/stores.js'

export class SqlitePersonalBotStore implements PersonalBotStore {
  private readonly db: DatabaseSync

  constructor(dbOrPath: DatabaseSync | string) {
    this.db = typeof dbOrPath === 'string' ? new DatabaseSync(dbOrPath) : dbOrPath
  }

  /** Applies migrations/0002_personal_bots.sql additively (IF NOT EXISTS). */
  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0002_personal_bots.sql'), 'utf8'))
  }

  static open(filePath: string, migrationsDir: string): SqlitePersonalBotStore {
    mkdirSync(join(filePath, '..'), { recursive: true })
    const db = new DatabaseSync(filePath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    SqlitePersonalBotStore.ensureSchema(db, migrationsDir)
    return new SqlitePersonalBotStore(db)
  }

  private static rowToBot(row: Record<string, unknown>): PersonalBot {
    return {
      id: BotIdOf.of(String(row['id'])),
      ownerId: OwnerIdOf.of(String(row['owner_id'])),
      agentId: AgentIdOf.of(String(row['agent_id'])),
      displayName: String(row['display_name']),
      ...(row['description'] !== null && { description: String(row['description']) }),
      ...(row['avatar'] !== null && { avatar: String(row['avatar']) }),
      status: String(row['status']) as PersonalBotStatus,
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
      ...(row['archived_at'] !== null && { archivedAt: String(row['archived_at']) }),
      activeVersion: Number(row['active_version']),
      isDefault: Number(row['is_default']) === 1,
      ...(row['metadata_json'] !== null && { metadata: JSON.parse(String(row['metadata_json'])) as PersonalBot['metadata'] }),
    }
  }

  async save(record: PersonalBotRecord): Promise<void> {
    assertValidPersonalBot(record.bot)
    const bot = record.bot
    this.db.exec('BEGIN')
    try {
      this.db.prepare(
        `INSERT INTO personal_bots (id, owner_id, agent_id, display_name, description, avatar, status, created_at, updated_at, archived_at, active_version, is_default, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name, description = excluded.description, avatar = excluded.avatar,
           status = excluded.status, updated_at = excluded.updated_at, archived_at = excluded.archived_at,
           active_version = excluded.active_version, is_default = excluded.is_default, metadata_json = excluded.metadata_json
         WHERE owner_id = excluded.owner_id`,
      ).run(
        bot.id, bot.ownerId, bot.agentId, bot.displayName, bot.description ?? null, bot.avatar ?? null,
        bot.status, bot.createdAt, bot.updatedAt, bot.archivedAt ?? null, bot.activeVersion,
        bot.isDefault ? 1 : 0, bot.metadata ? JSON.stringify(bot.metadata) : null,
      )
      for (const conversationId of record.conversationIds) {
        this.bindInTx(bot.id, bot.ownerId, conversationId)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async get(botId: BotId, ownerId: OwnerId): Promise<PersonalBotRecord | null> {
    const row = this.db.prepare('SELECT * FROM personal_bots WHERE id = ? AND owner_id = ?').get(botId, ownerId) as Record<string, unknown> | undefined
    if (!row) return null
    return { bot: SqlitePersonalBotStore.rowToBot(row), conversationIds: this.boundConversations(botId) }
  }

  async list(ownerId: OwnerId): Promise<readonly PersonalBotRecord[]> {
    const rows = this.db.prepare('SELECT * FROM personal_bots WHERE owner_id = ? ORDER BY created_at ASC').all(ownerId) as Record<string, unknown>[]
    return rows.map((row) => {
      const bot = SqlitePersonalBotStore.rowToBot(row)
      return { bot, conversationIds: this.boundConversations(bot.id) }
    })
  }

  async update(bot: PersonalBot): Promise<PersonalBot> {
    assertValidPersonalBot(bot)
    const result = this.db.prepare(
      `UPDATE personal_bots SET display_name = ?, description = ?, avatar = ?, status = ?, updated_at = ?, archived_at = ?, active_version = ?, is_default = ?, metadata_json = ?
       WHERE id = ? AND owner_id = ?`,
    ).run(
      bot.displayName, bot.description ?? null, bot.avatar ?? null, bot.status, bot.updatedAt, bot.archivedAt ?? null,
      bot.activeVersion, bot.isDefault ? 1 : 0, bot.metadata ? JSON.stringify(bot.metadata) : null, bot.id, bot.ownerId,
    )
    if (Number(result.changes) === 0) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${bot.id}" does not exist for this owner` })
    }
    return bot
  }

  private bindInTx(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): void {
    // The FK toward personal_bots enforces a valid bot; the composite PK
    // makes repeated binds idempotent.
    this.db.prepare(
      `INSERT INTO personal_bot_conversations (bot_id, owner_id, conversation_id, bound_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(bot_id, conversation_id) DO NOTHING`,
    ).run(botId, ownerId, conversationId, new Date().toISOString())
  }

  async bindConversation(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): Promise<void> {
    this.db.exec('BEGIN')
    try {
      const exists = this.db.prepare('SELECT 1 FROM personal_bots WHERE id = ? AND owner_id = ?').get(botId, ownerId)
      if (!exists) {
        throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
      }
      this.bindInTx(botId, ownerId, conversationId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private boundConversations(botId: BotId): readonly ConversationId[] {
    const rows = this.db.prepare('SELECT conversation_id FROM personal_bot_conversations WHERE bot_id = ? ORDER BY bound_at ASC').all(botId) as Record<string, unknown>[]
    return rows.map((row) => ConversationIdOf.of(String(row['conversation_id'])))
  }

  async listConversations(botId: BotId, ownerId: OwnerId): Promise<readonly ConversationId[]> {
    const bot = await this.get(botId, ownerId)
    if (!bot) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
    }
    return bot.conversationIds
  }

  async hasDefault(ownerId: OwnerId): Promise<boolean> {
    const row = this.db.prepare('SELECT 1 FROM personal_bots WHERE owner_id = ? AND is_default = 1 LIMIT 1').get(ownerId)
    return row !== undefined
  }

  async delete(botId: BotId, ownerId: OwnerId): Promise<void> {
    // Conversation bindings go with the bot; conversations themselves live
    // in generic infrastructure and are never erased here.
    this.db.prepare('DELETE FROM personal_bot_conversations WHERE bot_id = ? AND owner_id = ?').run(botId, ownerId)
    this.db.prepare('DELETE FROM personal_bots WHERE id = ? AND owner_id = ?').run(botId, ownerId)
  }
}
