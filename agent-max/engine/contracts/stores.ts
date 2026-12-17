/**
 * Persistence contracts (spec 5.7). The engine depends only on these
 * interfaces; concrete storage is infrastructure. Every read and write
 * is owner-scoped — an implementation must never return a record
 * belonging to a different owner.
 */

import type { AgentId, BotId, ConversationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import type { EventEnvelope } from '../../domain/events/domain-events.js'
import type { PersonalBot } from '../../domain/bots/personal-bot.js'
import type {
  Conversation,
  ConversationMessage,
  ConversationMessageInput,
} from '../../domain/conversations/conversation.js'

export interface AgentStore {
  save(definition: AgentDefinition): Promise<void>
  /** Returns the definition only when it belongs to `ownerId`. */
  get(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition | null>
  listVersions(agentId: AgentId, ownerId: OwnerId): Promise<readonly AgentDefinition[]>
  list(ownerId: OwnerId): Promise<readonly AgentDefinition[]>
}

export interface ExecutionStore {
  save(record: ExecutionRecord): Promise<void>
  get(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord | null>
  listByOwner(ownerId: OwnerId): Promise<readonly ExecutionRecord[]>
  /**
   * Single state writer per execution: persists the record carrying the
   * new status (and terminal fields) exactly once per transition.
   */
  updateStatus(record: ExecutionRecord): Promise<ExecutionRecord>
  /** Idempotency lookup: returns the execution created for (owner, requestId). */
  findByRequestId?(ownerId: OwnerId, requestId: string): Promise<ExecutionRecord | null>
  /** Whole resume lineage for one root, ordered by resume generation. */
  listByLineageRoot?(ownerId: OwnerId, lineageRootId: ExecutionId): Promise<readonly ExecutionRecord[]>
}

export interface ConversationStore {
  save(conversation: Conversation): Promise<void>
  /** Returns the conversation only when it belongs to `ownerId`. */
  get(conversationId: ConversationId, ownerId: OwnerId): Promise<Conversation | null>
  listByOwner(ownerId: OwnerId, options?: { readonly botId?: BotId; readonly includeArchived?: boolean }): Promise<readonly Conversation[]>
  update(conversation: Conversation): Promise<Conversation>
}

export interface MessageStore {
  /**
   * Appends a message with the next per-conversation sequence. When
   * `dedupeKey` collides within the conversation the existing message is
   * returned with `appended: false` and no duplicate row is created.
   */
  append(message: ConversationMessageInput): Promise<{ readonly message: ConversationMessage; readonly appended: boolean }>
  /**
   * Returns messages in ascending sequence order. With `limit`, the most
   * recent `limit` messages are returned (still ascending).
   */
  listByConversation(
    conversationId: ConversationId,
    ownerId: OwnerId,
    options?: { readonly limit?: number },
  ): Promise<readonly ConversationMessage[]>
  getByDedupeKey(
    conversationId: ConversationId,
    ownerId: OwnerId,
    dedupeKey: string,
  ): Promise<ConversationMessage | null>
  listByExecution(
    conversationId: ConversationId,
    ownerId: OwnerId,
    executionId: ExecutionId,
  ): Promise<readonly ConversationMessage[]>
}

export interface EventRecordStore {
  append(event: EventEnvelope): Promise<void>
  listByOwner(ownerId: OwnerId): Promise<readonly EventEnvelope[]>
}

export interface EventRetentionStore {
  /** Oldest events for one owner strictly before `olderThan`, capped at `limit`. */
  listRetentionCandidates(
    ownerId: OwnerId,
    options: {
      readonly olderThan: string
      readonly limit: number
      readonly after?: { readonly occurredAt: string; readonly eventId: string }
    },
  ): Promise<readonly EventEnvelope[]>
  /** Deletes the given event ids for one owner; missing ids are ignored. */
  deleteEventsByIds(ownerId: OwnerId, eventIds: readonly string[]): Promise<number>
}

export interface PersonalBotRecord {
  readonly bot: PersonalBot
  /** Conversation ids bound to this bot, oldest first. */
  readonly conversationIds: readonly ConversationId[]
}

/**
 * Durable Personal Bot storage (spec AMX-P2-002 §8). Every operation is
 * owner-scoped: an implementation must never return or mutate a bot
 * belonging to a different owner, and must treat "exists under another
 * owner" exactly like "does not exist".
 */
export interface PersonalBotStore {
  save(record: PersonalBotRecord): Promise<void>
  get(botId: BotId, ownerId: OwnerId): Promise<PersonalBotRecord | null>
  list(ownerId: OwnerId): Promise<readonly PersonalBotRecord[]>
  /** Update of the bot row (metadata/status/version moves) only. */
  update(bot: PersonalBot): Promise<PersonalBot>
  /** Binds a conversation; idempotent for an existing binding. */
  bindConversation(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): Promise<void>
  listConversations(botId: BotId, ownerId: OwnerId): Promise<readonly ConversationId[]>
  /** True when the owner already has a default bot (idempotent init). */
  hasDefault(ownerId: OwnerId): Promise<boolean>
  /** Hard remove of the bot row and its bindings (compensation / explicit delete). */
  delete(botId: BotId, ownerId: OwnerId): Promise<void>
}
