/**
 * In-memory ConversationStore + MessageStore reference adapters. They
 * mirror the SQLite semantics (owner scoping, monotonic sequence,
 * dedupe-key idempotency) for browser-safe composition and tests.
 */

import type { ConversationStore, MessageStore } from '../../engine/contracts/stores.js'
import type { BotId, ConversationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type {
  Conversation,
  ConversationMessage,
  ConversationMessageInput,
} from '../../domain/conversations/conversation.js'
import { assertValidConversation, assertValidMessage } from '../../domain/conversations/conversation.js'

export class InMemoryConversationStore implements ConversationStore, MessageStore {
  private readonly conversations = new Map<ConversationId, Conversation>()
  private readonly messages = new Map<ConversationId, ConversationMessage[]>()

  async save(conversation: Conversation): Promise<void> {
    assertValidConversation(conversation)
    if (this.conversations.has(conversation.id)) {
      throw new Error(`conversation "${conversation.id}" already exists`)
    }
    this.conversations.set(conversation.id, { ...conversation })
  }

  async get(conversationId: ConversationId, ownerId: OwnerId): Promise<Conversation | null> {
    const found = this.conversations.get(conversationId)
    if (found === undefined || found.ownerId !== ownerId) return null
    return { ...found }
  }

  async listByOwner(
    ownerId: OwnerId,
    options?: { readonly botId?: BotId; readonly includeArchived?: boolean },
  ): Promise<readonly Conversation[]> {
    const includeArchived = options?.includeArchived === true
    return [...this.conversations.values()]
      .filter((conversation) => conversation.ownerId === ownerId)
      .filter((conversation) => includeArchived || conversation.status === 'active')
      .filter((conversation) => options?.botId === undefined || conversation.botId === options.botId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((conversation) => ({ ...conversation }))
  }

  async update(conversation: Conversation): Promise<Conversation> {
    assertValidConversation(conversation)
    const existing = this.conversations.get(conversation.id)
    if (existing === undefined || existing.ownerId !== conversation.ownerId) {
      throw new Error(`conversation "${conversation.id}" does not exist for this owner`)
    }
    const updated = { ...conversation }
    this.conversations.set(conversation.id, updated)
    return { ...updated }
  }

  async append(
    message: ConversationMessageInput,
  ): Promise<{ readonly message: ConversationMessage; readonly appended: boolean }> {
    assertValidMessage(message)
    const list = this.messages.get(message.conversationId) ?? []
    if (message.dedupeKey !== undefined) {
      const existing = list.find(
        (candidate) => candidate.ownerId === message.ownerId && candidate.dedupeKey === message.dedupeKey,
      )
      if (existing !== undefined) return { message: { ...existing }, appended: false }
    }
    const conversation = this.conversations.get(message.conversationId)
    if (conversation === undefined || conversation.ownerId !== message.ownerId) {
      throw new Error(`conversation "${message.conversationId}" does not exist for this owner`)
    }
    const sequence = list.reduce((max, candidate) => Math.max(max, candidate.sequence), 0) + 1
    const persisted: ConversationMessage = {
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
    }
    list.push(persisted)
    this.messages.set(message.conversationId, list)
    const updatedConversation: Conversation = { ...conversation, updatedAt: message.createdAt }
    this.conversations.set(conversation.id, updatedConversation)
    return { message: { ...persisted }, appended: true }
  }

  async listByConversation(
    conversationId: ConversationId,
    ownerId: OwnerId,
    options?: { readonly limit?: number },
  ): Promise<readonly ConversationMessage[]> {
    const limit = options?.limit
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error('limit: must be a positive integer')
    }
    const list = (this.messages.get(conversationId) ?? [])
      .filter((message) => message.ownerId === ownerId)
      .sort((a, b) => a.sequence - b.sequence)
    const sliced = limit === undefined ? list : list.slice(Math.max(0, list.length - limit))
    return sliced.map((message) => ({ ...message }))
  }

  async getByDedupeKey(
    conversationId: ConversationId,
    ownerId: OwnerId,
    dedupeKey: string,
  ): Promise<ConversationMessage | null> {
    const found = (this.messages.get(conversationId) ?? []).find(
      (message) => message.ownerId === ownerId && message.dedupeKey === dedupeKey,
    )
    return found === undefined ? null : { ...found }
  }

  async listByExecution(
    conversationId: ConversationId,
    ownerId: OwnerId,
    executionId: ExecutionId,
  ): Promise<readonly ConversationMessage[]> {
    return (this.messages.get(conversationId) ?? [])
      .filter(
        (message) =>
          message.ownerId === ownerId && message.executionId === executionId,
      )
      .sort((a, b) => a.sequence - b.sequence)
      .map((message) => ({ ...message }))
  }
}
