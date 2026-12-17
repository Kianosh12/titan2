import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BotIdOf,
  ConversationIdOf,
  MessageIdOf,
  OwnerIdOf,
} from '../domain/identifiers.js'
import { composeSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { QueuedModelProvider } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))
const NOW = '2026-12-15T10:00:00.000Z'

describe('Phase 3 SQLite persistence', () => {
  it('reopens a durable database and keeps conversations, messages, executions and events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-phase3-'))
    const filePath = join(dir, 'nora.db')
    try {
      const model = new QueuedModelProvider().nextText('persisted reply')
      const first = composeSqliteBackend({
        filePath,
        migrationsDir: MIGRATIONS,
        modelProvider: model,
        now: () => NOW,
      })
      const ownerId = OwnerIdOf.create()
      const { bot } = await first.personalBots.createBot({ ownerId, displayName: 'Durable Bot' })
      const submitted = await first.executions.submitMessage({
        ownerId,
        botId: bot.id,
        message: 'remember me',
      })
      const done = await first.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('persisted reply')
      first.close()

      const second = composeSqliteBackend({
        filePath,
        migrationsDir: MIGRATIONS,
        modelProvider: new QueuedModelProvider(),
      })
      const history = await second.conversations.getHistory(submitted.conversationId, ownerId)
      expect(history.map((entry) => [entry.role, entry.content])).toEqual([
        ['user', 'remember me'],
        ['assistant', 'persisted reply'],
      ])
      expect(history[0]?.executionId).toBe(submitted.execution.executionId)
      expect(history[1]?.executionId).toBe(submitted.execution.executionId)
      const stored = await second.executionStore.get(submitted.execution.executionId, ownerId)
      expect(stored?.status).toBe('completed')
      expect(stored?.outputSummary).toBe('persisted reply')
      const events = await second.eventRecordStore.listByOwner(ownerId)
      const types = new Set(events.map((event) => event.type))
      expect(types.has('conversation.created')).toBe(true)
      expect(types.has('conversation.message_appended')).toBe(true)
      second.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('orders messages, deduplicates by key, returns recent limits and isolates owners', async () => {
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      now: () => NOW,
    })
    const ownerId = OwnerIdOf.create()
    const otherOwner = OwnerIdOf.create()
    const { bot } = await backend.personalBots.createBot({ ownerId, displayName: 'Msg Bot' })
    const conversation = await backend.conversations.createConversation({ ownerId, botId: bot.id })

    const first = await backend.conversationStore.append({
      id: MessageIdOf.create(),
      conversationId: conversation.id,
      ownerId,
      botId: bot.id,
      role: 'user',
      content: 'first',
      dedupeKey: 'user:e1',
      createdAt: NOW,
    })
    expect(first.appended).toBe(true)
    expect(first.message.sequence).toBe(1)

    const duplicate = await backend.conversationStore.append({
      id: MessageIdOf.create(),
      conversationId: conversation.id,
      ownerId,
      botId: bot.id,
      role: 'user',
      content: 'first',
      dedupeKey: 'user:e1',
      createdAt: NOW,
    })
    expect(duplicate.appended).toBe(false)
    expect(duplicate.message.id).toBe(first.message.id)
    expect(duplicate.message.sequence).toBe(1)

    const second = await backend.conversationStore.append({
      id: MessageIdOf.create(),
      conversationId: conversation.id,
      ownerId,
      botId: bot.id,
      role: 'assistant',
      content: 'second',
      dedupeKey: 'assistant:e1',
      createdAt: NOW,
    })
    const third = await backend.conversationStore.append({
      id: MessageIdOf.create(),
      conversationId: conversation.id,
      ownerId,
      botId: bot.id,
      role: 'user',
      content: 'third',
      dedupeKey: 'user:e2',
      createdAt: NOW,
    })
    expect([first.message.sequence, second.message.sequence, third.message.sequence]).toEqual([1, 2, 3])

    const all = await backend.conversationStore.listByConversation(conversation.id, ownerId)
    expect(all.map((entry) => entry.content)).toEqual(['first', 'second', 'third'])
    const recent = await backend.conversationStore.listByConversation(conversation.id, ownerId, { limit: 2 })
    expect(recent.map((entry) => entry.content)).toEqual(['second', 'third'])

    const byKey = await backend.conversationStore.getByDedupeKey(conversation.id, ownerId, 'assistant:e1')
    expect(byKey?.content).toBe('second')
    expect(await backend.conversationStore.getByDedupeKey(conversation.id, ownerId, 'missing')).toBeNull()

    // Owner isolation: another owner sees nothing.
    expect(await backend.conversationStore.get(conversation.id, otherOwner)).toBeNull()
    expect(await backend.conversationStore.listByConversation(conversation.id, otherOwner)).toEqual([])
    expect(await backend.conversationStore.listByOwner(otherOwner)).toEqual([])
    expect(await backend.conversationStore.getByDedupeKey(conversation.id, otherOwner, 'assistant:e1')).toBeNull()
    backend.close()
  })

  it('enforces requestId idempotency at the store level and persists failures', async () => {
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      now: () => NOW,
      modelProvider: new QueuedModelProvider().nextError(new Error('provider blew up')),
    })
    const ownerId = OwnerIdOf.create()
    const otherOwner = OwnerIdOf.create()
    const { bot } = await backend.personalBots.createBot({ ownerId, displayName: 'Idem Bot' })
    const conversation = await backend.conversations.createConversation({ ownerId, botId: bot.id })

    const created = await backend.engine.createExecution({
      agentId: bot.agentId,
      ownerId,
      input: { message: 'once' },
      conversationId: conversation.id,
      requestId: 'req-store-1',
    })
    const found = await backend.executionStore.findByRequestId?.(ownerId, 'req-store-1')
    expect(found?.executionId).toBe(created.executionId)
    expect(await backend.executionStore.findByRequestId?.(otherOwner, 'req-store-1')).toBeNull()

    await expect(
      backend.engine.createExecution({
        agentId: bot.agentId,
        ownerId,
        input: { message: 'twice' },
        conversationId: conversation.id,
        requestId: 'req-store-1',
      }),
    ).rejects.toMatchObject({ category: 'persistence_error' })

    const failedSubmit = await backend.executions.submitMessage({
      ownerId,
      botId: bot.id,
      message: 'fail this',
      conversationId: conversation.id,
    })
    const failed = await backend.executions.waitForExecution(failedSubmit.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(failed.status).toBe('failed')
    expect(failed.failure?.category).toBe('provider_error')
    const stored = await backend.executionStore.get(failed.executionId, ownerId)
    expect(stored?.failure?.category).toBe('provider_error')
    backend.close()
  })

  it('validates conversation and message records before persisting', async () => {
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      now: () => NOW,
    })
    const ownerId = OwnerIdOf.create()
    await expect(
      backend.conversationStore.save({
        id: ConversationIdOf.of('cnv_00000000-0000-4000-8000-000000000000'),
        ownerId,
        botId: BotIdOf.create(),
        status: 'active',
        createdAt: NOW,
        updatedAt: NOW,
      }),
    ).resolves.toBeUndefined()
    await expect(
      backend.conversationStore.save({
        id: ConversationIdOf.of('cnv_11111111-0000-4000-8000-000000000000'),
        ownerId,
        botId: BotIdOf.create(),
        status: 'active',
        title: 'x'.repeat(500),
        createdAt: NOW,
        updatedAt: NOW,
      }),
    ).rejects.toBeDefined()
    backend.close()
  })
})
