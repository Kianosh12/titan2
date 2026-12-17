import { afterAll, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeEngine } from '../../application/composition/compose-engine.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { SqliteAgentStore } from '../../infrastructure/persistence/sqlite-agent-store.js'
import { SqlitePersonalBotStore } from '../../infrastructure/persistence/sqlite-personal-bot-store.js'
import { InMemoryExecutionStore } from '../../infrastructure/persistence/in-memory-stores.js'
import type { PersonalBotService } from '../../application/bots/personal-bot-service.js'
import type { PersonalBotWithDefinition } from '../../application/bots/personal-bot-service.js'
import { OwnerIdOf } from '../../domain/identifiers.js'

const ownerA = OwnerIdOf.of('own_11111111-1111-4111-8111-111111111111')
const ownerB = OwnerIdOf.of('own_22222222-2222-4222-8222-222222222222')
const migrationsDir = join(import.meta.dirname, '../../migrations')
let cleanupDir: string | undefined

function openDurable(): { db: DatabaseSync; bots: PersonalBotService; store: SqlitePersonalBotStore } {
  const dir = mkdtempSync(join(tmpdir(), 'amx-p2-'))
  cleanupDir = dir
  const db = new DatabaseSync(join(dir, 'bots.db'))
  db.exec('PRAGMA foreign_keys = ON;')
  SqlitePersonalBotStore.ensureSchema(db, migrationsDir)
  const store = new SqlitePersonalBotStore(db)
  const composed = composeEngine({
    eventBus: new InProcessEventBus(),
    agentStore: new SqliteAgentStore(db) as never,
    executionStore: new InMemoryExecutionStore(),
    personalBotStore: store,
  })
  const bots = composed.personalBots
  if (!bots) throw new Error('PersonalBotService was not composed')
  return { db, bots, store }
}

afterAll(() => {
  if (cleanupDir) rmSync(cleanupDir, { recursive: true, force: true })
})

describe('durable persistence', () => {
  it('survives a full reload: bots, definitions, versions and bindings come back from disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amx-p2-'))
    cleanupDir = dir
    const dbPath = join(dir, 'bots.db')
    const botId = await (async () => {
      const db = new DatabaseSync(dbPath)
      db.exec('PRAGMA foreign_keys = ON;')
      SqlitePersonalBotStore.ensureSchema(db, migrationsDir)
      const composed = composeEngine({
        eventBus: new InProcessEventBus(),
        agentStore: new SqliteAgentStore(db) as never,
        executionStore: new InMemoryExecutionStore(),
        personalBotStore: new SqlitePersonalBotStore(db),
      })
      const bots = composed.personalBots!
      const { bot } = await bots.createBot({ ownerId: ownerA, displayName: 'Durable' })
      await bots.updateConfiguration(bot.id, ownerA, { modelId: 'particle-1', changeNote: 'v2' })
      await bots.bindConversation(bot.id, ownerA, (await import('../../domain/identifiers.js')).ConversationIdOf.create())
      db.close()
      return bot.id
    })()

    // Fresh process state: reopen the file cold.
    const db2 = new DatabaseSync(dbPath)
    const store2 = new SqlitePersonalBotStore(db2)
    const agentStore2 = new SqliteAgentStore(db2)
    const reloaded = await store2.get(botId, ownerA)
    expect(reloaded).not.toBeNull()
    expect(reloaded?.bot.displayName).toBe('Durable')
    expect(reloaded?.bot.activeVersion).toBe(2)
    expect(reloaded?.conversationIds).toHaveLength(1)
    const versions = await agentStore2.listVersions(reloaded!.bot.agentId, ownerA)
    expect(versions.map((v) => v.version)).toEqual([1, 2])
    expect(versions[1]?.modelPreferences?.preferredModelId).toBe('particle-1')
    db2.close()
  })

  it('filters every read by owner', async () => {
    const { bots, store } = openDurable()
    const { bot } = await bots.createBot({ ownerId: ownerA, displayName: 'A-only' })
    expect(await bots.listBots(ownerB, { includeArchived: true })).toHaveLength(0)
    expect(await store.get(bot.id, ownerB)).toBeNull()
  })

  it('rolls the whole bot back when the definition row cannot be written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amx-p2-'))
    cleanupDir = dir
    const db = new DatabaseSync(join(dir, 'bots.db'))
    SqlitePersonalBotStore.ensureSchema(db, migrationsDir)
    const agentStore = new SqliteAgentStore(db)
    const composed = composeEngine({
      eventBus: new InProcessEventBus(),
      agentStore: agentStore as never,
      executionStore: new InMemoryExecutionStore(),
      personalBotStore: new SqlitePersonalBotStore(db),
    })
    const bots = composed.personalBots!
    // Corrupt the agent_definitions table shape so the definition write fails first.
    db.exec('DROP TABLE agent_definitions; CREATE TABLE agent_definitions (id TEXT PRIMARY KEY);')
    await expect(bots.createBot({ ownerId: ownerA, displayName: 'Broken' })).rejects.toThrow()
    const rows = db.prepare('SELECT COUNT(*) AS n FROM personal_bots').get() as { n: number }
    expect(rows.n).toBe(0)
    db.close()
  })

  it('keeps one default bot under concurrent creation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amx-p2-'))
    cleanupDir = dir
    const db = new DatabaseSync(join(dir, 'bots.db'))
    SqlitePersonalBotStore.ensureSchema(db, migrationsDir)
    const composed = composeEngine({
      eventBus: new InProcessEventBus(),
      agentStore: new SqliteAgentStore(db) as never,
      executionStore: new InMemoryExecutionStore(),
      personalBotStore: new SqlitePersonalBotStore(db),
    })
    const bots = composed.personalBots!
    // Two independent service instances share the database, like two
    // concurrent requests would.
    const second = composeEngine({
      eventBus: new InProcessEventBus(),
      agentStore: new SqliteAgentStore(db) as never,
      executionStore: new InMemoryExecutionStore(),
      personalBotStore: new SqlitePersonalBotStore(db),
    }).personalBots!
    const [a, b] = await Promise.allSettled([bots.ensureDefaultBot(ownerA), second.ensureDefaultBot(ownerA)])
    const settled = [a, b]
      .filter((r): r is PromiseFulfilledResult<PersonalBotWithDefinition> => r.status === 'fulfilled')
      .map((r) => r.value)
    expect(settled.length).toBeGreaterThanOrEqual(1)
    expect(settled.every((entry) => entry.bot.isDefault)).toBe(true)
    const rows = db.prepare('SELECT COUNT(*) AS n FROM personal_bots WHERE owner_id = ? AND is_default = 1').get(ownerA) as { n: number }
    expect(rows.n).toBe(1)
    const allDefaults = db.prepare('SELECT COUNT(DISTINCT id) AS n FROM personal_bots WHERE is_default = 1 AND owner_id = ?').get(ownerA) as { n: number }
    expect(allDefaults.n).toBe(1)
    if (settled.length === 2) {
      expect(settled[1]?.bot.id).toBe(settled[0]?.bot.id)
    }
    db.close()
  })

  it('keeps the registry consistent with persisted state after config updates', async () => {
    const { bots } = openDurable()
    const { bot } = await bots.createBot({ ownerId: ownerA, displayName: 'Registry check' })
    await bots.updateConfiguration(bot.id, ownerA, { modelId: 'm2' })
    await bots.updateConfiguration(bot.id, ownerA, { temperature: 0.5 })
    const history = await bots.getVersionHistory(bot.id, ownerA)
    expect(history.map((v) => v.version)).toEqual([1, 2, 3])
    const resolved = await bots.resolveActiveDefinition(bot.id, ownerA)
    expect(resolved.version).toBe(3)
    expect(resolved.modelPreferences?.temperature === undefined || resolved.modelPreferences?.temperature === 0.5).toBe(true)
  })
})
