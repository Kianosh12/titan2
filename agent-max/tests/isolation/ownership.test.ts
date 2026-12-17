import { describe, expect, it } from 'vitest'
import { InMemoryAgentStore, InMemoryEventRecordStore, InMemoryExecutionStore } from '../../infrastructure/persistence/in-memory-stores.js'
import { makeAgentDefinition, makeOwner } from '../helpers/fakes.js'
import { AgentIdOf, EventIdOf, ExecutionIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import type { EventEnvelope } from '../../domain/events/domain-events.js'

describe('Owner isolation of persistence adapters', () => {
  it('hides executions across owners (absent, not forbidden)', async () => {
    const store = new InMemoryExecutionStore()
    const owner = makeOwner()
    const executionId = ExecutionIdOf.create()
    const now = new Date().toISOString()
    await store.save({
      executionId,
      agentId: AgentIdOf.create(),
      ownerId: owner,
      status: 'created',
      input: { message: 'secret plan' },
      createdAt: now,
      updatedAt: now,
    })
    expect(await store.get(executionId, OwnerIdOf.create())).toBeNull()
    expect(await store.listByOwner(OwnerIdOf.create())).toEqual([])
  })

  it('refuses status updates from a foreign owner', async () => {
    const store = new InMemoryExecutionStore()
    const owner = makeOwner()
    const executionId = ExecutionIdOf.create()
    const now = new Date().toISOString()
    await store.save({
      executionId,
      agentId: AgentIdOf.create(),
      ownerId: owner,
      status: 'created',
      input: { message: 'x' },
      createdAt: now,
      updatedAt: now,
    })
    const foreign = await store.get(executionId, owner)
    await expect(store.updateStatus({ ...foreign!, ownerId: OwnerIdOf.create(), status: 'completed' })).rejects.toMatchObject({
      category: 'execution_not_found',
    })
  })

  it('keeps agent identity single-owner', async () => {
    const store = new InMemoryAgentStore()
    const definition = makeAgentDefinition()
    await store.save(definition)
    expect(await store.get(definition.id, OwnerIdOf.create())).toBeNull()
    await expect(store.save(makeAgentDefinition({ id: definition.id, ownerId: makeOwner(), version: 2 }))).rejects.toMatchObject({
      category: 'validation',
    })
  })

  it('scopes the event record store by owner', async () => {
    const store = new InMemoryEventRecordStore()
    const owner = makeOwner()
    const event: EventEnvelope = {
      eventId: EventIdOf.create(),
      type: 'agent.registered',
      occurredAt: new Date().toISOString(),
      schemaVersion: 1,
      ownerId: owner,
      payload: { agentId: AgentIdOf.create(), version: 1 },
    }
    await store.append(event)
    expect(await store.listByOwner(owner)).toEqual([event])
    expect(await store.listByOwner(OwnerIdOf.create())).toEqual([])
  })
})
