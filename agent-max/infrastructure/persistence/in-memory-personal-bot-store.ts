/**
 * In-memory PersonalBotStore (reference adapter for tests and local
 * development). Implements the store contract exactly with owner
 * isolation on every access; the SQLite adapter is the durable twin.
 */

import { NoraError } from '../../domain/errors.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import type { PersonalBot } from '../../domain/bots/personal-bot.js'
import { assertValidPersonalBot } from '../../domain/bots/personal-bot.js'
import type { PersonalBotRecord, PersonalBotStore } from '../../engine/contracts/stores.js'

export class InMemoryPersonalBotStore implements PersonalBotStore {
  private readonly bots = new Map<BotId, PersonalBot>()
  private readonly bindings = new Map<BotId, Set<ConversationId>>()

  async save(record: PersonalBotRecord): Promise<void> {
    assertValidPersonalBot(record.bot)
    this.bots.set(record.bot.id, record.bot)
    this.bindings.set(record.bot.id, new Set(record.conversationIds))
  }

  async get(botId: BotId, ownerId: OwnerId): Promise<PersonalBotRecord | null> {
    const bot = this.bots.get(botId)
    if (!bot || bot.ownerId !== ownerId) return null
    return { bot, conversationIds: [...this.bindings.get(botId) ?? []] }
  }

  async list(ownerId: OwnerId): Promise<readonly PersonalBotRecord[]> {
    const records: PersonalBotRecord[] = []
    for (const bot of this.bots.values()) {
      if (bot.ownerId !== ownerId) continue
      records.push({ bot, conversationIds: [...this.bindings.get(bot.id) ?? []] })
    }
    return records.sort((a, b) => a.bot.createdAt.localeCompare(b.bot.createdAt))
  }

  async update(bot: PersonalBot): Promise<PersonalBot> {
    const existing = this.bots.get(bot.id)
    if (!existing || existing.ownerId !== bot.ownerId) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${bot.id}" does not exist for this owner` })
    }
    assertValidPersonalBot(bot)
    this.bots.set(bot.id, bot)
    return bot
  }

  async bindConversation(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): Promise<void> {
    const bot = this.bots.get(botId)
    if (!bot || bot.ownerId !== ownerId) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
    }
    let set = this.bindings.get(botId)
    if (!set) {
      set = new Set()
      this.bindings.set(botId, set)
    }
    set.add(conversationId)
  }

  async listConversations(botId: BotId, ownerId: OwnerId): Promise<readonly ConversationId[]> {
    const bot = this.bots.get(botId)
    if (!bot || bot.ownerId !== ownerId) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
    }
    return [...this.bindings.get(botId) ?? []]
  }

  async hasDefault(ownerId: OwnerId): Promise<boolean> {
    for (const bot of this.bots.values()) {
      if (bot.ownerId === ownerId && bot.isDefault) return true
    }
    return false
  }

  async delete(botId: BotId, ownerId: OwnerId): Promise<void> {
    const bot = this.bots.get(botId)
    if (!bot || bot.ownerId !== ownerId) return
    this.bots.delete(botId)
    this.bindings.delete(botId)
  }
}
