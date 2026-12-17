import { describe, expect, it } from 'vitest'
import { composeEngine } from '../../application/composition/compose-engine.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { InMemoryAgentStore, InMemoryExecutionStore, InMemoryEventRecordStore } from '../../infrastructure/persistence/in-memory-stores.js'
import { InMemoryPersonalBotStore } from '../../infrastructure/persistence/in-memory-personal-bot-store.js'
import { PersonalBotApi } from '../../application/api/personal-bot-api.js'
import { OwnerIdOf } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'

const ownerA = OwnerIdOf.of('own_11111111-1111-4111-8111-111111111111')
const ownerB = OwnerIdOf.of('own_22222222-2222-4222-8222-222222222222')

function makeApi(): { api: PersonalBotApi } {
  const composed = composeEngine({
    eventBus: new InProcessEventBus(),
    agentStore: new InMemoryAgentStore(),
    executionStore: new InMemoryExecutionStore(),
    eventRecordStore: new InMemoryEventRecordStore(),
    personalBotStore: new InMemoryPersonalBotStore(),
  })
  const service = composed.personalBots
  if (!service) throw new Error('service not composed')
  return { api: new PersonalBotApi(service) }
}

describe('PersonalBotApi', () => {
  it('create, get, list through the route surface', async () => {
    const { api } = makeApi()
    const created = await api.handle({ method: 'POST', path: '/', body: { displayName: 'Api Bot' } }, { ownerId: ownerA })
    expect(created.status).toBe(201)
    const dto = created.result as { bot: { id: string; displayName: string; status: string }; configuration: { version: number } }
    expect(dto.bot.displayName).toBe('Api Bot')
    expect(dto.bot.status).toBe('active')
    expect(dto.configuration.version).toBe(1)

    const got = await api.handle({ method: 'GET', path: `/${dto.bot.id}` }, { ownerId: ownerA })
    expect((got.result as { bot: { id: string } }).bot.id).toBe(dto.bot.id)

    const listed = await api.list(ownerA)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.displayName).toBe('Api Bot')
    expect('configuration' in (listed[0] ?? {})).toBe(false)
  })

  it('rename, configuration, archive, restore, versions, conversations', async () => {
    const { api } = makeApi()
    const created = await api.handle({ method: 'POST', path: '/', body: { displayName: 'Flow' } }, { ownerId: ownerA })
    const botId = (created.result as { bot: { id: string } }).bot.id

    const renamed = await api.handle({ method: 'POST', path: `/${botId}/rename`, body: { displayName: 'Flow 2' } }, { ownerId: ownerA })
    expect((renamed.result as { bot: { displayName: string } }).bot.displayName).toBe('Flow 2')

    const configured = await api.handle({ method: 'PUT', path: `/${botId}/configuration`, body: { configuration: { modelId: 'particle-1' } } }, { ownerId: ownerA })
    expect((configured.result as { bot: { activeVersion: number } }).bot.activeVersion).toBe(2)

    const versions = await api.handle({ method: 'GET', path: `/${botId}/versions` }, { ownerId: ownerA })
    expect((versions.result as { versions: { version: number }[] }).versions.map((v) => v.version)).toEqual([1, 2])

    await api.handle({ method: 'POST', path: `/${botId}/archive` }, { ownerId: ownerA })
    const archived = await api.handle({ method: 'GET', path: `/${botId}` }, { ownerId: ownerA })
    expect((archived.result as { bot: { status: string } }).bot.status).toBe('archived')
    await api.handle({ method: 'POST', path: `/${botId}/restore` }, { ownerId: ownerA })

    const bound = await api.handle({ method: 'POST', path: `/${botId}/conversations`, body: { conversationId: 'cnv_9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c' } }, { ownerId: ownerA })
    expect(bound.status).toBe(201)
    const conversations = await api.handle({ method: 'GET', path: `/${botId}/conversations` }, { ownerId: ownerA })
    expect((conversations.result as { conversationIds: string[] }).conversationIds).toHaveLength(1)
  })

  it('default bot route is idempotent', async () => {
    const { api } = makeApi()
    const first = await api.handle({ method: 'POST', path: '/default' }, { ownerId: ownerA })
    const second = await api.handle({ method: 'POST', path: '/default' }, { ownerId: ownerA })
    expect((first.result as { bot: { id: string } }).bot.id).toBe((second.result as { bot: { id: string } }).bot.id)
  })

  it('rejects owner smuggling in the body', async () => {
    const { api } = makeApi()
    await expect(api.handle({ method: 'POST', path: '/', body: { displayName: 'X', ownerId: ownerB } }, { ownerId: ownerA })).rejects.toThrow(NoraError)
    await expect(api.handle({ method: 'POST', path: '/', body: { displayName: 'X', owner_id: ownerB } }, { ownerId: ownerA })).rejects.toThrow(NoraError)
  })

  it('other owners cannot reach a bot through any route', async () => {
    const { api } = makeApi()
    const created = await api.handle({ method: 'POST', path: '/', body: { displayName: 'Private' } }, { ownerId: ownerA })
    const botId = (created.result as { bot: { id: string } }).bot.id
    await expect(api.handle({ method: 'GET', path: `/${botId}` }, { ownerId: ownerB })).rejects.toThrow(NoraError)
    await expect(api.handle({ method: 'POST', path: `/${botId}/archive` }, { ownerId: ownerB })).rejects.toThrow(NoraError)
    expect(await api.list(ownerB, { includeArchived: true })).toHaveLength(0)
  })

  it('malformed bot ids and bodies are validation errors', async () => {
    const { api } = makeApi()
    await expect(api.handle({ method: 'GET', path: '/not-a-bot-id' }, { ownerId: ownerA })).rejects.toThrow(NoraError)
    await expect(api.handle({ method: 'POST', path: '/', body: { displayName: '' } }, { ownerId: ownerA })).rejects.toThrow(NoraError)
    await expect(api.handle({ method: 'POST', path: '/x/rename', body: {} }, { ownerId: ownerA })).rejects.toThrow(NoraError)
  })
})
