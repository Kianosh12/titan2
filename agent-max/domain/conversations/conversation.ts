/**
 * Conversation entity. Conversation status is deliberately a separate
 * vocabulary from execution status (spec 5.4): a conversation is a
 * durable interaction surface, an execution is a unit of work.
 *
 * Phase 3 (AMX-P3-001): conversation and message persistence model.
 * Ordering is owned by storage via a monotonic per-conversation
 * `sequence`; time is never the ordering authority.
 */

import type { BotId, ConversationId, ExecutionId, MessageId, OwnerId } from '../identifiers.js'
import { isIdOfKind } from '../identifiers.js'
import { validationError } from '../errors.js'

export const CONVERSATION_STATUSES = ['active', 'archived'] as const
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number]

export const MESSAGE_ROLES = ['user', 'assistant', 'tool'] as const
export type MessageRole = (typeof MESSAGE_ROLES)[number]

export const MESSAGE_CONTENT_MAX_LENGTH = 100_000
export const CONVERSATION_TITLE_MAX_LENGTH = 160

export interface Conversation {
  readonly id: ConversationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly title?: string
  readonly status: ConversationStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
}

export interface ConversationInput {
  readonly id: ConversationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly title?: string
  readonly status?: ConversationStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
}

export interface ConversationMessage {
  readonly id: MessageId
  readonly conversationId: ConversationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly role: MessageRole
  readonly content: string
  /** Execution that produced or consumed the message, when applicable. */
  readonly executionId?: ExecutionId
  /**
   * Stable key for idempotent appends (e.g. `user:<executionId>`). A store
   * must return the already-persisted message instead of inserting a
   * duplicate for the same (conversationId, dedupeKey).
   */
  readonly dedupeKey?: string
  /** Monotonic per-conversation position assigned by storage, starting at 1. */
  readonly sequence: number
  readonly createdAt: string
}

export interface ConversationMessageInput {
  readonly id: MessageId
  readonly conversationId: ConversationId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly role: MessageRole
  readonly content: string
  readonly executionId?: ExecutionId
  readonly dedupeKey?: string
  readonly createdAt: string
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_PATTERN.test(value) && !Number.isNaN(Date.parse(value))
}

export function assertValidConversation(conversation: Conversation | ConversationInput): void {
  const errors: string[] = []
  if (!isIdOfKind(conversation.id, 'conversation')) errors.push('id: must be a conversation id with the "cnv_" prefix')
  if (!isIdOfKind(conversation.ownerId, 'owner')) errors.push('ownerId: must be an owner id with the "own_" prefix')
  if (!isIdOfKind(conversation.botId, 'bot')) errors.push('botId: must be a bot id with the "bot_" prefix')
  if (conversation.title !== undefined) {
    if (typeof conversation.title !== 'string' || conversation.title.length > CONVERSATION_TITLE_MAX_LENGTH) {
      errors.push(`title: must be a string of at most ${CONVERSATION_TITLE_MAX_LENGTH} characters`)
    }
  }
  if (!(CONVERSATION_STATUSES as readonly string[]).includes(conversation.status ?? 'active')) {
    errors.push(`status: must be one of ${CONVERSATION_STATUSES.join(', ')}`)
  }
  if (!isIsoDate(conversation.createdAt)) errors.push('createdAt: must be an ISO-8601 timestamp')
  if (!isIsoDate(conversation.updatedAt)) errors.push('updatedAt: must be an ISO-8601 timestamp')
  if (conversation.archivedAt !== undefined && !isIsoDate(conversation.archivedAt)) {
    errors.push('archivedAt: must be an ISO-8601 timestamp')
  }
  if (errors.length > 0) throw validationError(`invalid conversation: ${errors.join('; ')}`)
}

export function assertValidMessage(message: ConversationMessageInput | ConversationMessage): void {
  const errors: string[] = []
  if (!isIdOfKind(message.id, 'message')) errors.push('id: must be a message id with the "msg_" prefix')
  if (!isIdOfKind(message.conversationId, 'conversation')) {
    errors.push('conversationId: must be a conversation id with the "cnv_" prefix')
  }
  if (!isIdOfKind(message.ownerId, 'owner')) errors.push('ownerId: must be an owner id with the "own_" prefix')
  if (!isIdOfKind(message.botId, 'bot')) errors.push('botId: must be a bot id with the "bot_" prefix')
  if (!(MESSAGE_ROLES as readonly string[]).includes(message.role)) {
    errors.push(`role: must be one of ${MESSAGE_ROLES.join(', ')}`)
  }
  if (typeof message.content !== 'string' || message.content.trim().length === 0) {
    errors.push('content: must be a non-empty string')
  } else if (message.content.length > MESSAGE_CONTENT_MAX_LENGTH) {
    errors.push(`content: must be at most ${MESSAGE_CONTENT_MAX_LENGTH} characters`)
  }
  if (message.executionId !== undefined && !isIdOfKind(message.executionId, 'execution')) {
    errors.push('executionId: must be an execution id with the "exc_" prefix')
  }
  if (message.dedupeKey !== undefined) {
    if (typeof message.dedupeKey !== 'string' || message.dedupeKey.length === 0 || message.dedupeKey.length > 200) {
      errors.push('dedupeKey: must be a non-empty string of at most 200 characters')
    }
  }
  if ('sequence' in message) {
    if (!Number.isInteger(message.sequence) || message.sequence < 1) {
      errors.push('sequence: must be a positive integer')
    }
  }
  if (!isIsoDate(message.createdAt)) errors.push('createdAt: must be an ISO-8601 timestamp')
  if (errors.length > 0) throw validationError(`invalid conversation message: ${errors.join('; ')}`)
}
