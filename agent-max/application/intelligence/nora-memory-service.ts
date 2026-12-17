/**
 * NoraMemoryService (Phase 6): owner-scoped structured memory split into
 * conversation, working and long-term scopes. Enforces retention,
 * access limits, soft-delete/purge and active-record filtering.
 */

import type {
  BotId,
  ConversationId,
  ExecutionId,
  MemoryId,
  OwnerId,
} from '../../domain/identifiers.js'
import { MemoryIdOf } from '../../domain/identifiers.js'
import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import {
  MEMORY_CONTENT_MAX_LENGTH,
  createMemory,
  isMemoryActive,
  memoriesExceedingRetention,
  updateMemoryContent,
  type MemoryRecord,
  type MemoryRetentionPolicy,
  type MemoryScope,
} from '../../domain/memory/persistent-intelligence.js'
import type { PersistentIntelligenceStore } from '../../engine/contracts/persistent-intelligence-store.js'

export interface NoraMemoryServiceDeps {
  readonly store: PersistentIntelligenceStore
  readonly retention?: MemoryRetentionPolicy
  readonly now?: () => string
  readonly newMemoryId?: () => MemoryId
  readonly maxRecallEntries?: number
  readonly maxRecallChars?: number
}

export interface RememberInput {
  readonly ownerId: OwnerId
  readonly scope: MemoryScope
  readonly botId?: BotId
  readonly conversationId?: string
  readonly key?: string
  readonly content: string
  readonly importance?: number
  readonly tags?: readonly string[]
  readonly sourceExecutionId?: ExecutionId
  readonly ttlMs?: number
}

export interface MemoryRecallInput {
  readonly ownerId: OwnerId
  readonly botId?: BotId
  readonly conversationId?: string
  readonly query: string
  readonly maxEntries?: number
  readonly maxChars?: number
}

export interface RecalledMemory {
  readonly memoryId: MemoryId
  readonly scope: MemoryScope
  readonly content: string
  readonly importance: number
  readonly tags: readonly string[]
}

const DEFAULT_MAX_RECALL_ENTRIES = 8
const DEFAULT_MAX_RECALL_CHARS = 4000

function relevanceScore(record: MemoryRecord, tokens: readonly string[]): number {
  if (tokens.length === 0) return 0
  const haystack = `${record.content}\n${record.tags.join(' ')}\n${record.key ?? ''}`.toLowerCase()
  let score = 0
  for (const token of tokens) {
    if (haystack.includes(token)) score += 1
  }
  return score
}

function queryTokens(query: string): readonly string[] {
  const tokens = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((token) => token.length >= 3)
  return [...new Set(tokens)].slice(0, 32)
}

export class NoraMemoryService {
  private readonly store: PersistentIntelligenceStore
  private readonly retention: MemoryRetentionPolicy
  private readonly now: () => string
  private readonly newMemoryId: () => MemoryId
  private readonly maxRecallEntries: number
  private readonly maxRecallChars: number

  constructor(deps: NoraMemoryServiceDeps) {
    this.store = deps.store
    this.retention = deps.retention ?? {}
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newMemoryId = deps.newMemoryId ?? (() => MemoryIdOf.create())
    this.maxRecallEntries = deps.maxRecallEntries ?? DEFAULT_MAX_RECALL_ENTRIES
    this.maxRecallChars = deps.maxRecallChars ?? DEFAULT_MAX_RECALL_CHARS
  }

  async remember(input: RememberInput): Promise<MemoryRecord> {
    const now = this.now()
    if (input.key !== undefined) {
      const existing = await this.store.findMemoryByKey(input.ownerId, {
        scope: input.scope,
        ...(input.botId !== undefined && { botId: input.botId }),
        ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
        key: input.key,
      })
      if (existing !== null) {
        const updated = updateMemoryContent(existing, {
          content: input.content,
          ...(input.importance !== undefined && { importance: input.importance }),
          ...(input.tags !== undefined && { tags: input.tags }),
          now,
        })
        const saved = await this.store.updateMemory(updated, existing.updatedAt)
        if (saved !== null) return saved
      }
    }
    const record = createMemory({
      memoryId: this.newMemoryId(),
      ownerId: input.ownerId,
      scope: input.scope,
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
      ...(input.key !== undefined && { key: input.key }),
      content: input.content,
      ...(input.importance !== undefined && { importance: input.importance }),
      ...(input.tags !== undefined && { tags: input.tags }),
      ...(input.sourceExecutionId !== undefined && { sourceExecutionId: input.sourceExecutionId }),
      ...(input.ttlMs !== undefined && { ttlMs: input.ttlMs }),
      now,
    })
    await this.store.saveMemory(record)
    await this.enforceRetention(input.ownerId, now)
    return record
  }

  async get(memoryId: MemoryId, ownerId: OwnerId): Promise<MemoryRecord | null> {
    const record = await this.store.getMemory(memoryId, ownerId)
    if (record === null || !isMemoryActive(record, this.now())) return null
    return record
  }

  async list(
    ownerId: OwnerId,
    filter?: { readonly scope?: MemoryScope; readonly botId?: BotId; readonly conversationId?: string },
  ): Promise<readonly MemoryRecord[]> {
    const now = this.now()
    const records = await this.store.listMemories(ownerId, filter)
    return records.filter((record) => isMemoryActive(record, now))
  }

  async update(
    memoryId: MemoryId,
    ownerId: OwnerId,
    patch: { readonly content?: string; readonly importance?: number; readonly tags?: readonly string[] },
  ): Promise<MemoryRecord> {
    const existing = await this.store.getMemory(memoryId, ownerId)
    if (existing === null || !isMemoryActive(existing, this.now())) {
      throw resourceNotFoundError(`memory "${memoryId}" does not exist for this owner`)
    }
    const updated = updateMemoryContent(existing, { ...patch, now: this.now() })
    const saved = await this.store.updateMemory(updated, existing.updatedAt)
    if (saved === null) throw validationError(`memory "${memoryId}" was modified concurrently`)
    return saved
  }

  async forget(memoryId: MemoryId, ownerId: OwnerId): Promise<MemoryRecord> {
    const deleted = await this.store.deleteMemory(memoryId, ownerId, this.now())
    if (deleted === null) throw resourceNotFoundError(`memory "${memoryId}" does not exist for this owner`)
    return deleted
  }

  async purge(memoryId: MemoryId, ownerId: OwnerId): Promise<void> {
    const purged = await this.store.purgeMemory(memoryId, ownerId)
    if (!purged) throw resourceNotFoundError(`memory "${memoryId}" does not exist for this owner`)
  }

  async enforceRetention(ownerId: OwnerId, now = this.now()): Promise<readonly MemoryId[]> {
    const records = await this.store.listMemories(ownerId)
    const excess = memoriesExceedingRetention(records, this.retention, now)
    for (const memoryId of excess) {
      await this.store.deleteMemory(memoryId, ownerId, now)
    }
    return excess
  }

  /**
   * Retrieves a bounded, owner-scoped recall set for one execution:
   * conversation memory for the conversation, working memory for the bot
   * and long-term memory for the owner, ranked by relevance then importance.
   */
  async recall(input: MemoryRecallInput): Promise<readonly RecalledMemory[]> {
    const now = this.now()
    const maxEntries = Math.max(1, Math.min(input.maxEntries ?? this.maxRecallEntries, 32))
    const maxChars = Math.max(1, Math.min(input.maxChars ?? this.maxRecallChars, MEMORY_CONTENT_MAX_LENGTH * 4))
    const records = await this.store.listMemories(input.ownerId)
    const scoped = records.filter((record) => {
      if (!isMemoryActive(record, now)) return false
      // A bot-scoped recall never returns another bot's memory, even for long-term records that carry a bot id.
      if (input.botId !== undefined && record.botId !== undefined && record.botId !== input.botId) return false
      if (record.scope === 'long_term') return true
      if (record.scope === 'working') return input.botId !== undefined && record.botId === input.botId
      return input.conversationId !== undefined && record.conversationId === input.conversationId
    })
    const tokens = queryTokens(input.query)
    const ranked = [...scoped].sort((a, b) => {
      const scoreDiff = relevanceScore(b, tokens) - relevanceScore(a, tokens)
      if (scoreDiff !== 0) return scoreDiff
      if (a.importance !== b.importance) return b.importance - a.importance
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    const selected: RecalledMemory[] = []
    let usedChars = 0
    for (const record of ranked) {
      if (selected.length >= maxEntries) break
      const content = record.content.slice(0, maxChars)
      if (usedChars + content.length > maxChars) continue
      usedChars += content.length
      selected.push({
        memoryId: record.memoryId,
        scope: record.scope,
        content,
        importance: record.importance,
        tags: record.tags,
      })
    }
    return selected
  }
}
