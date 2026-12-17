import { describe, expect, it } from 'vitest'
import { composeEngine } from '../../application/composition/compose-engine.js'
import type { ComposedEngine } from '../../application/composition/compose-engine.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { InMemoryAgentStore, InMemoryExecutionStore, InMemoryEventRecordStore } from '../../infrastructure/persistence/in-memory-stores.js'
import { InMemoryPersonalBotStore } from '../../infrastructure/persistence/in-memory-personal-bot-store.js'
import type { PersonalBotService } from '../../application/bots/personal-bot-service.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { BotIdOf, ConversationIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'

function makeService(): { composed: ComposedEngine; bots: PersonalBotService; eventRecord: InMemoryEventRecordStore } {
  const eventRecord = new InMemoryEventRecordStore()
  const composed = composeEngine({
    eventBus: new InProcessEventBus(),
    agentStore: new InMemoryAgentStore(),
    executionStore: new InMemoryExecutionStore(),
    eventRecordStore: eventRecord,
    personalBotStore: new InMemoryPersonalBotStore(),
  })
  const bots = composed.personalBots
  if (!bots) throw new Error('PersonalBotService was not composed')
  return { composed, bots, eventRecord }
}

function fixedClock(start = 0): () => string {
  let tick = start
  return () => `2026-12-15T10:00:${String(tick++).padStart(2, '0')}.000Z`
}

const ownerA = OwnerIdOf.of('own_11111111-1111-4111-8111-111111111111')
const ownerB = OwnerIdOf.of('own_22222222-2222-4222-8222-222222222222')

async function seedBot(bots: PersonalBotService, ownerId: OwnerId, name = 'Researcher'): Promise<BotId> {
  const { bot } = await bots.createBot({ ownerId, displayName: name })
  return bot.id
}

describe('create and list', () => {
  it('creates multiple bots with stable identities and version 1 definitions', async () => {
    const { bots } = makeService()
    const first = await bots.createBot({ ownerId: ownerA, displayName: 'Researcher' })
    const second = await bots.createBot({ ownerId: ownerA, displayName: 'Writer' })
    expect(first.bot.id).not.toBe(second.bot.id)
    expect(first.bot.agentId).not.toBe(second.bot.agentId)
    expect(first.bot.activeVersion).toBe(1)
    expect(first.definition?.version).toBe(1)
    expect(first.bot.status).toBe('active')
  })

  it('applies initial configuration fields to the version 1 definition', async () => {
    const { bots } = makeService()
    const created = await bots.createBot({
      ownerId: ownerA,
      displayName: 'Configured Bot',
      instructions: 'Explicit request instructions win.',
      configuration: {
        instructions: 'Configuration instructions',
        description: 'From configuration',
        toolPermissions: [{ toolId: 'search', allowed: true }],
        capabilityRefs: ['tool:search', 'skill:summarize'],
        limits: { maxSteps: 4 },
        modelId: 'test-model',
      },
    })
    expect(created.definition?.version).toBe(1)
    expect(created.definition?.instructions).toBe('Explicit request instructions win.')
    expect(created.definition?.description).toBe('From configuration')
    expect(created.definition?.toolPermissions).toEqual([{ toolId: 'search', allowed: true }])
    expect(created.definition?.capabilityRefs).toEqual(['tool:search', 'skill:summarize'])
    expect(created.definition?.limits).toEqual({ maxSteps: 4 })
    expect(created.definition?.modelPreferences?.preferredModelId).toBe('test-model')
    const history = await bots.getVersionHistory(created.bot.id, ownerA)
    expect(history).toHaveLength(1)
    expect(history[0]?.toolPermissions).toEqual([{ toolId: 'search', allowed: true }])
  })

  it('lists only the owner bots, archived hidden by default', async () => {
    const { bots } = makeService()
    const keep = await seedBot(bots, ownerA, 'Keeper')
    const gone = await seedBot(bots, ownerA, 'Gone')
    await seedBot(bots, ownerB, 'Other owner')
    await bots.archiveBot(gone, ownerA)
    const listed = await bots.listBots(ownerA)
    expect(listed.map((entry) => entry.bot.id)).toEqual([keep])
    const includingArchived = await bots.listBots(ownerA, { includeArchived: true })
    expect(includingArchived).toHaveLength(2)
  })

  it('emits a persisted personal_bot.created event with owner scope', async () => {
    const { bots, eventRecord } = makeService()
    const { bot } = await bots.createBot({ ownerId: ownerA, displayName: 'Events' })
    const events = await eventRecord.listByOwner(ownerA)
    const created = events.find((event) => event.type === 'personal_bot.created')
    expect(created).toBeDefined()
    expect(created?.ownerId).toBe(ownerA)
    expect((created?.payload as { botId?: string }).botId).toBe(bot.id)
  })
})

describe('metadata, rename and configuration', () => {
  it('renames and updates metadata without touching the definition version', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    const renamed = await bots.renameBot(botId, ownerA, 'Renamed')
    expect(renamed.displayName).toBe('Renamed')
    const updated = await bots.updateMetadata(botId, ownerA, { description: 'd', avatar: 'blob:teal' })
    expect(updated.description).toBe('d')
    expect(updated.avatar).toBe('blob:teal')
    expect(updated.activeVersion).toBe(1)
  })

  it('configuration updates create the next definition version', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    const { bot, definition } = await bots.updateConfiguration(botId, ownerA, {
      modelId: 'particle-1', temperature: 0.3, instructions: 'new instructions', changeNote: 'tuned',
    })
    expect(bot.activeVersion).toBe(2)
    expect(definition?.version).toBe(2)
    expect(definition?.modelPreferences?.preferredModelId).toBe('particle-1')
    expect(definition?.modelPreferences?.temperature).toBe(0.3)
    expect(definition?.instructions).toBe('new instructions')
    const history = await bots.getVersionHistory(botId, ownerA)
    expect(history.map((entry) => entry.version)).toEqual([1, 2])
  })

  it('rejects invalid configuration without persisting anything', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    await expect(bots.updateConfiguration(botId, ownerA, { temperature: 9 })).rejects.toThrow(NoraError)
    const history = await bots.getVersionHistory(botId, ownerA)
    expect(history).toHaveLength(1)
  })
})

describe('archive, restore and selection', () => {
  it('archives and restores with timestamps preserved', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    const archived = await bots.archiveBot(botId, ownerA)
    expect(archived.status).toBe('archived')
    expect(archived.archivedAt).toBeDefined()
    const restored = await bots.restoreBot(botId, ownerA)
    expect(restored.status).toBe('active')
    expect(restored.archivedAt).toBeUndefined()
  })

  it('archive and restore are idempotent', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    await bots.archiveBot(botId, ownerA)
    const again = await bots.archiveBot(botId, ownerA)
    expect(again.status).toBe('archived')
    await bots.restoreBot(botId, ownerA)
    const againRestored = await bots.restoreBot(botId, ownerA)
    expect(againRestored.status).toBe('active')
  })

  it('archived bots cannot start conversations or resolve active definitions', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    await bots.archiveBot(botId, ownerA)
    await expect(bots.bindConversation(botId, ownerA, ConversationIdOf.create())).rejects.toThrow(NoraError)
    await expect(bots.resolveActiveDefinition(botId, ownerA)).rejects.toThrow(NoraError)
  })

  it('restored bots resolve and bind again', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    await bots.archiveBot(botId, ownerA)
    await bots.restoreBot(botId, ownerA)
    const definition = await bots.resolveActiveDefinition(botId, ownerA)
    expect(definition.version).toBe(1)
    await expect(bots.bindConversation(botId, ownerA, ConversationIdOf.create())).resolves.toBeUndefined()
  })

  it('archived bot conversations stay readable', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)
    const conversationId = ConversationIdOf.create()
    await bots.bindConversation(botId, ownerA, conversationId)
    await bots.archiveBot(botId, ownerA)
    expect(await bots.listConversations(botId, ownerA)).toEqual([conversationId])
  })
})

describe('conversation binding', () => {
  it('binds by stable id, records the definition version, and is idempotent', async () => {
    const { bots, eventRecord } = makeService()
    const botId = await seedBot(bots, ownerA)
    const conversationId = ConversationIdOf.create()
    await bots.bindConversation(botId, ownerA, conversationId)
    await bots.bindConversation(botId, ownerA, conversationId)
    expect(await bots.listConversations(botId, ownerA)).toEqual([conversationId])
    const bound = (await eventRecord.listByOwner(ownerA)).filter((event) => event.type === 'personal_bot.conversation_bound')
    expect(bound).toHaveLength(1)
    const payload = bound[0]?.payload as { definitionVersion: number } | undefined
    expect(payload?.definitionVersion).toBe(1)
  })
})

describe('default bot', () => {
  it('initializes idempotently under sequential and concurrent calls', async () => {
    const { bots } = makeService()
    const first = await bots.ensureDefaultBot(ownerA)
    expect(first.bot.isDefault).toBe(true)
    const second = await bots.ensureDefaultBot(ownerA)
    expect(second.bot.id).toBe(first.bot.id)
    const concurrent = await Promise.all([bots.ensureDefaultBot(ownerA), bots.ensureDefaultBot(ownerA)])
    expect(concurrent[0].bot.id).toBe(first.bot.id)
    expect(concurrent[1].bot.id).toBe(first.bot.id)
    const all = await bots.listBots(ownerA, { includeArchived: true })
    expect(all.filter((entry) => entry.bot.isDefault)).toHaveLength(1)
  })

  it('creates the default bot only for the requesting owner', async () => {
    const { bots } = makeService()
    await bots.ensureDefaultBot(ownerA)
    const forB = await bots.listBots(ownerB, { includeArchived: true })
    expect(forB).toHaveLength(0)
  })

  it('the owner can rename and configure the default bot', async () => {
    const { bots } = makeService()
    const { bot } = await bots.ensureDefaultBot(ownerA)
    const renamed = await bots.renameBot(bot.id, ownerA, 'My Assistant')
    expect(renamed.displayName).toBe('My Assistant')
    expect(renamed.isDefault).toBe(true)
  })
})

describe('cross-owner security', () => {
  it('owner B cannot read, update, archive, configure, bind or enumerate owner A bots', async () => {
    const { bots } = makeService()
    const botId = await seedBot(bots, ownerA)

    await expect(bots.getBot(botId, ownerB)).rejects.toThrow(NoraError)
    await expect(bots.renameBot(botId, ownerB, 'Hijacked')).rejects.toThrow(NoraError)
    await expect(bots.updateMetadata(botId, ownerB, { description: 'x' })).rejects.toThrow(NoraError)
    await expect(bots.updateConfiguration(botId, ownerB, { modelId: 'm' })).rejects.toThrow(NoraError)
    await expect(bots.archiveBot(botId, ownerB)).rejects.toThrow(NoraError)
    await expect(bots.restoreBot(botId, ownerB)).rejects.toThrow(NoraError)
    await expect(bots.bindConversation(botId, ownerB, ConversationIdOf.create())).rejects.toThrow(NoraError)
    await expect(bots.getVersionHistory(botId, ownerB)).rejects.toThrow(NoraError)
    await expect(bots.listConversations(botId, ownerB)).rejects.toThrow(NoraError)
    await expect(bots.resolveActiveDefinition(botId, ownerB)).rejects.toThrow(NoraError)

    expect(await bots.listBots(ownerB, { includeArchived: true })).toHaveLength(0)
  })

  it('the service rejects owner ids not supplied through the trusted context shape', async () => {
    const { bots } = makeService()
    await expect(bots.createBot({ ownerId: 'not-a-brand' as OwnerId, displayName: 'X' })).rejects.toThrow(NoraError)
  })

  it('errors never leak another owner’s existence or configuration', async () => {
    const { bots } = makeService()
    await bots.createBot({ ownerId: ownerA, displayName: 'Secret instructions holder', instructions: 'hidden-xyz' })
    const botId = await seedBot(bots, ownerA)
    try {
      await bots.getBot(botId, ownerB)
      expect.unreachable('expected getBot to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(NoraError)
      expect((error as NoraError).message).not.toContain('hidden-xyz')
      expect((error as NoraError).message).not.toContain('Secret instructions holder')
    }
  })
})
