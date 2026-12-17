/**
 * ConversationService — owner-scoped application service for durable
 * conversations and message history (AMX-P3-001 §2, §8). Conversations are
 * created only for an active bot owned by the caller; every read is
 * owner-scoped at persistence.
 */

import type { Conversation, ConversationMessage } from '../../domain/conversations/conversation.js'
import {
  assertBotSelectable,
} from '../../domain/bots/personal-bot.js'
import {
  CONVERSATION_TITLE_MAX_LENGTH,
} from '../../domain/conversations/conversation.js'
import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { ConversationIdOf } from '../../domain/identifiers.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { ConversationStore, MessageStore } from '../../engine/contracts/stores.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import type { NoraEventOf } from '../../domain/events/domain-events.js'

export interface ConversationServiceDeps {
  readonly engine: NoraEngine
  readonly personalBots: PersonalBotService
  readonly conversationStore: ConversationStore
  readonly messageStore: MessageStore
  readonly now?: () => string
  readonly newConversationId?: () => ConversationId
}

export interface CreateConversationRequest {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly title?: string
}

export class ConversationService {
  private readonly engine: NoraEngine
  private readonly personalBots: PersonalBotService
  private readonly conversationStore: ConversationStore
  private readonly messageStore: MessageStore
  private readonly now: () => string
  private readonly newConversationId: () => ConversationId

  constructor(deps: ConversationServiceDeps) {
    this.engine = deps.engine
    this.personalBots = deps.personalBots
    this.conversationStore = deps.conversationStore
    this.messageStore = deps.messageStore
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newConversationId = deps.newConversationId ?? (() => ConversationIdOf.create())
  }

  async createConversation(request: CreateConversationRequest): Promise<Conversation> {
    if (request.title !== undefined) {
      if (typeof request.title !== 'string' || request.title.length > CONVERSATION_TITLE_MAX_LENGTH) {
        throw validationError(`title: must be a string of at most ${CONVERSATION_TITLE_MAX_LENGTH} characters`)
      }
    }
    const owned = await this.personalBots.getBot(request.botId, request.ownerId)
    assertBotSelectable(owned.bot)

    const now = this.now()
    const conversation: Conversation = {
      id: this.newConversationId(),
      ownerId: request.ownerId,
      botId: request.botId,
      ...(request.title !== undefined && request.title.trim().length > 0 && { title: request.title }),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    await this.conversationStore.save(conversation)
    await this.personalBots.bindConversation(request.botId, request.ownerId, conversation.id)
    this.engine.publishDomainEvent(
      'conversation.created',
      { ownerId: request.ownerId, agentId: owned.bot.agentId },
      { conversationId: conversation.id, botId: request.botId } satisfies NoraEventOf<'conversation.created'>['payload'],
    )
    return conversation
  }

  async getConversation(conversationId: ConversationId, ownerId: OwnerId): Promise<Conversation> {
    const found = await this.conversationStore.get(conversationId, ownerId)
    if (found === null) {
      // Same safe error whether the conversation is missing or owned by someone else.
      throw resourceNotFoundError(`conversation "${conversationId}" does not exist for this owner`)
    }
    return found
  }

  async getConversationOrNull(conversationId: ConversationId, ownerId: OwnerId): Promise<Conversation | null> {
    return this.conversationStore.get(conversationId, ownerId)
  }

  listConversations(
    ownerId: OwnerId,
    options?: { readonly botId?: BotId; readonly includeArchived?: boolean },
  ): Promise<readonly Conversation[]> {
    return this.conversationStore.listByOwner(ownerId, options)
  }

  async getHistory(
    conversationId: ConversationId,
    ownerId: OwnerId,
    options?: { readonly limit?: number },
  ): Promise<readonly ConversationMessage[]> {
    await this.getConversation(conversationId, ownerId)
    if (options?.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
      throw validationError('limit: must be a positive integer')
    }
    return this.messageStore.listByConversation(conversationId, ownerId, options)
  }
}
