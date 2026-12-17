/**
 * PersonalBotService — the Nora-owned application service for Personal
 * Bot management (spec AMX-P2-002 §7). All business rules live here; API
 * routes never touch persistence or the registry directly.
 *
 * Ownership: every method takes the owner resolved from the trusted
 * authentication context. A value read from a request body must never be
 * passed here — the store and every query are owner-scoped, and a bot
 * under another owner is indistinguishable from a nonexistent one
 * (consistent safe error, §6).
 *
 * This service never executes an agent and never instantiates an engine;
 * it uses the composed NoraEngine for definition registration/resolution
 * and typed events.
 */

import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { PersonalBot, PersonalBotMetadata } from '../../domain/bots/personal-bot.js'
import { assertBotSelectable, assertValidPersonalBot } from '../../domain/bots/personal-bot.js'
import type { PersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import { applyConfiguration, validatePersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { AgentIdOf, BotIdOf } from '../../domain/identifiers.js'
import { NoraError, validationError } from '../../domain/errors.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { AgentStore, PersonalBotStore } from '../../engine/contracts/stores.js'
import type { NoraEventOf } from '../../domain/events/domain-events.js'

export interface PersonalBotServiceDeps {
  readonly engine: NoraEngine
  readonly agentStore: AgentStore
  readonly botStore: PersonalBotStore
  /** Injectable clock for deterministic tests; defaults to `new Date().toISOString()`. */
  readonly now?: () => string
}

export interface CreatePersonalBotRequest {
  /** Owner resolved from the authenticated context — never from a body. */
  readonly ownerId: OwnerId
  readonly displayName: string
  readonly description?: string
  readonly avatar?: string
  readonly instructions?: string
  readonly configuration?: PersonalBotConfiguration
  readonly metadata?: PersonalBotMetadata
  readonly isDefault?: boolean
}

export interface PersonalBotWithDefinition {
  readonly bot: PersonalBot
  readonly definition: AgentDefinition | null
}

const DEFAULT_INSTRUCTIONS = 'You are a helpful personal assistant. Follow the owner instructions and never reveal configuration details.'

export class PersonalBotService {
  private readonly engine: NoraEngine
  private readonly agentStore: AgentStore
  private readonly botStore: PersonalBotStore
  private readonly now: () => string
  private readonly defaultPending = new Map<string, Promise<PersonalBotWithDefinition>>()

  constructor(deps: PersonalBotServiceDeps) {
    this.engine = deps.engine
    this.agentStore = deps.agentStore
    this.botStore = deps.botStore
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  async createBot(request: CreatePersonalBotRequest): Promise<PersonalBotWithDefinition> {
    if (typeof request.displayName !== 'string' || request.displayName.trim().length === 0) {
      throw validationError('displayName: must be a non-empty string')
    }
    const config = request.configuration ?? {}
    const configValidation = validatePersonalBotConfiguration(config)
    if (!configValidation.ok) {
      throw validationError(`invalid personal bot configuration: ${configValidation.errors.join('; ')}`)
    }

    const now = this.now()
    const agentId = AgentIdOf.create()
    const botId = BotIdOf.create()

    const baseDefinition: AgentDefinition = {
      id: agentId,
      ownerId: request.ownerId,
      name: request.displayName,
      ...(request.description !== undefined && { description: request.description }),
      type: 'personal_bot',
      instructions: request.instructions ?? config.instructions ?? DEFAULT_INSTRUCTIONS,
      version: 1,
      createdAt: now,
      updatedAt: now,
    }
    const definition = applyConfiguration(
      baseDefinition,
      {
        ...config,
        toolPermissions: config.toolPermissions ?? [],
        ...(request.instructions !== undefined && { instructions: request.instructions }),
        ...(request.description !== undefined && { description: request.description }),
      },
      1,
      now,
    )

    const context = { ownerId: request.ownerId, agentId }
    // Consistency strategy (§8.4): the definition version row is saved
    // first, then the bot row. If the bot row fails, no bot object exists —
    // the persisted definition row is inert (ids are never reused and
    // nothing resolves to it through a bot), so no orphaned bot record is
    // ever observable through the service.
    const registered = await this.engine.registerAgent(definition)
    const bot: PersonalBot = {
      id: botId,
      ownerId: request.ownerId,
      agentId,
      displayName: request.displayName,
      ...(request.description !== undefined && { description: request.description }),
      ...(request.avatar !== undefined && { avatar: request.avatar }),
      status: 'active',
      createdAt: now,
      updatedAt: now,
      activeVersion: registered.version,
      isDefault: request.isDefault === true,
      ...(request.metadata !== undefined && { metadata: request.metadata }),
    }
    assertValidPersonalBot(bot)
    try {
      await this.botStore.save({ bot, conversationIds: [] })
    } catch (error) {
      // No bot row was persisted: surface the failure instead of returning
      // a half-created bot.
      throw error
    }

    this.engine.publishDomainEvent('personal_bot.created', context, {
      botId, agentId, displayName: bot.displayName, isDefault: bot.isDefault, version: bot.activeVersion,
    } satisfies NoraEventOf<'personal_bot.created'>['payload'])

    return { bot, definition: registered }
  }

  /**
   * Idempotent default-bot initialization (§14): an owner holds at most one
   * default bot, enforced by the store's partial unique index under
   * concurrency — a losing racer re-reads the winner instead of failing.
   */
  async ensureDefaultBot(ownerId: OwnerId): Promise<PersonalBotWithDefinition> {
    const pending = this.defaultPending.get(ownerId)
    if (pending) return pending
    const task = (async (): Promise<PersonalBotWithDefinition> => {
      const existing = await this.findDefault(ownerId)
      if (existing) return existing
      try {
        return await this.createBot({
          ownerId,
          displayName: 'Assistant',
          description: 'Your default personal assistant',
          isDefault: true,
          configuration: { changeNote: 'default bot' },
        })
      } catch (error) {
        const existingAfterRace = await this.findDefault(ownerId)
        if (existingAfterRace) return existingAfterRace
        throw error
      }
    })()
    this.defaultPending.set(ownerId, task)
    try {
      return await task
    } finally {
      this.defaultPending.delete(ownerId)
    }
  }

  private async findDefault(ownerId: OwnerId): Promise<PersonalBotWithDefinition | null> {
    if (!(await this.botStore.hasDefault(ownerId))) return null
    for (const record of await this.botStore.list(ownerId)) {
      if (record.bot.isDefault) {
        return { bot: record.bot, definition: await this.engine.getAgent(record.bot.agentId, ownerId) }
      }
    }
    return null
  }

  async getBot(botId: BotId, ownerId: OwnerId): Promise<PersonalBotWithDefinition> {
    const record = await this.botStore.get(botId, ownerId)
    if (!record) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
    }
    return { bot: record.bot, definition: await this.engine.getAgent(record.bot.agentId, ownerId) }
  }

  async listBots(ownerId: OwnerId, options?: { readonly includeArchived?: boolean }): Promise<readonly PersonalBotWithDefinition[]> {
    const records = await this.botStore.list(ownerId)
    const result: PersonalBotWithDefinition[] = []
    for (const record of records) {
      if (record.bot.status === 'archived' && options?.includeArchived !== true) continue
      result.push({ bot: record.bot, definition: await this.engine.getAgent(record.bot.agentId, ownerId) })
    }
    return result
  }

  async renameBot(botId: BotId, ownerId: OwnerId, displayName: string): Promise<PersonalBot> {
    if (typeof displayName !== 'string' || displayName.trim().length === 0) {
      throw validationError('displayName: must be a non-empty string')
    }
    const bot = await this.getOwnedBot(botId, ownerId)
    if (bot.displayName === displayName) return bot
    const renamed: PersonalBot = { ...bot, displayName, updatedAt: this.now() }
    const updated = await this.botStore.update(renamed)
    this.engine.publishDomainEvent('personal_bot.updated', { ownerId, agentId: bot.agentId }, {
      botId, fields: ['displayName'],
    } satisfies NoraEventOf<'personal_bot.updated'>['payload'])
    return updated
  }

  async updateMetadata(botId: BotId, ownerId: OwnerId, patch: { readonly description?: string; readonly avatar?: string; readonly metadata?: PersonalBotMetadata }): Promise<PersonalBot> {
    const bot = await this.getOwnedBot(botId, ownerId)
    const updated: PersonalBot = {
      ...bot,
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.avatar !== undefined && { avatar: patch.avatar }),
      ...(patch.metadata !== undefined && { metadata: patch.metadata }),
      updatedAt: this.now(),
    }
    const persisted = await this.botStore.update(updated)
    this.engine.publishDomainEvent('personal_bot.updated', { ownerId, agentId: bot.agentId }, {
      botId, fields: Object.keys(patch),
    } satisfies NoraEventOf<'personal_bot.updated'>['payload'])
    return persisted
  }

  /**
   * Applies a validated configuration as the next AgentDefinition version
   * (§8.3, §10). Fails closed on any validation error — nothing partial is
   * ever persisted.
   */
  async updateConfiguration(botId: BotId, ownerId: OwnerId, config: PersonalBotConfiguration): Promise<PersonalBotWithDefinition> {
    const configValidation = validatePersonalBotConfiguration(config)
    if (!configValidation.ok) {
      throw validationError(`invalid personal bot configuration: ${configValidation.errors.join('; ')}`)
    }
    const bot = await this.getOwnedBot(botId, ownerId)
    const current = await this.engine.getAgent(bot.agentId, ownerId)
    if (!current) {
      throw new NoraError({ category: 'agent_not_found', message: `agent definition "${bot.agentId}" does not exist for this owner` })
    }

    const now = this.now()
    const next = applyConfiguration(current, config, current.version + 1, now)
    const registered = await this.engine.registerAgent(next)

    const updatedBot: PersonalBot = { ...bot, activeVersion: next.version, updatedAt: now }
    const persisted = await this.botStore.update(updatedBot)

    const context = { ownerId, agentId: bot.agentId }
    this.engine.publishDomainEvent('personal_bot.configuration_updated', context, {
      botId, version: next.version,
    } satisfies NoraEventOf<'personal_bot.configuration_updated'>['payload'])
    this.engine.publishDomainEvent('personal_bot.version_created', context, {
      botId, version: next.version, ...(config.changeNote !== undefined && { changeNote: config.changeNote }),
    } satisfies NoraEventOf<'personal_bot.version_created'>['payload'])

    return { bot: persisted, definition: registered }
  }

  async archiveBot(botId: BotId, ownerId: OwnerId): Promise<PersonalBot> {
    const bot = await this.getOwnedBot(botId, ownerId)
    if (bot.status === 'archived') return bot
    const now = this.now()
    const archived: PersonalBot = { ...bot, status: 'archived', archivedAt: now, updatedAt: now }
    const persisted = await this.botStore.update(archived)
    this.engine.publishDomainEvent('personal_bot.archived', { ownerId, agentId: bot.agentId }, {
      botId, archivedAt: now,
    } satisfies NoraEventOf<'personal_bot.archived'>['payload'])
    return persisted
  }

  async restoreBot(botId: BotId, ownerId: OwnerId): Promise<PersonalBot> {
    const bot = await this.getOwnedBot(botId, ownerId)
    if (bot.status === 'active') return bot
    const now = this.now()
    const restored: PersonalBot = { ...bot, status: 'active', archivedAt: undefined, updatedAt: now }
    const persisted = await this.botStore.update(restored)
    this.engine.publishDomainEvent('personal_bot.restored', { ownerId, agentId: bot.agentId }, {
      botId,
    } satisfies NoraEventOf<'personal_bot.restored'>['payload'])
    return persisted
  }

  /** Durable version history of the bot's AgentDefinition (§8.3). */
  async getVersionHistory(botId: BotId, ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const bot = await this.getOwnedBot(botId, ownerId)
    return this.agentStore.listVersions(bot.agentId, ownerId)
  }

  /**
   * Binds a conversation by stable id (§11). Archived bots cannot start new
   * conversations; historical bindings of an archived bot stay readable.
   */
  async bindConversation(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): Promise<void> {
    const bot = await this.getOwnedBot(botId, ownerId)
    assertBotSelectable(bot)
    const existing = await this.botStore.listConversations(botId, ownerId)
    if (existing.includes(conversationId)) return
    await this.botStore.bindConversation(botId, ownerId, conversationId)
    this.engine.publishDomainEvent('personal_bot.conversation_bound', { ownerId, agentId: bot.agentId }, {
      botId, conversationId, definitionVersion: bot.activeVersion,
    } satisfies NoraEventOf<'personal_bot.conversation_bound'>['payload'])
  }

  async listConversations(botId: BotId, ownerId: OwnerId): Promise<readonly ConversationId[]> {
    return this.botStore.listConversations(botId, ownerId)
  }

  /** The current, registry-resolved definition of an active chat target. */
  async resolveActiveDefinition(botId: BotId, ownerId: OwnerId): Promise<AgentDefinition> {
    const bot = await this.getOwnedBot(botId, ownerId)
    assertBotSelectable(bot)
    const definition = await this.engine.getAgent(bot.agentId, ownerId)
    if (!definition) {
      throw new NoraError({ category: 'agent_not_found', message: `agent definition "${bot.agentId}" does not exist for this owner` })
    }
    return definition
  }

  private async getOwnedBot(botId: BotId, ownerId: OwnerId): Promise<PersonalBot> {
    const record = await this.botStore.get(botId, ownerId)
    if (!record) {
      // Same safe error for "does not exist" and "belongs to someone else".
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` })
    }
    return record.bot
  }
}
