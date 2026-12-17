import { describe, expect, it } from 'vitest'
import { NoraEngine } from '../../engine/core/engine-core.js'
import type { NoraEngineDependencies } from '../../engine/core/engine-core.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { DEFAULT_ENGINE_CONFIGURATION } from '../../engine/contracts/engine-configuration.js'
import { InMemoryAgentStore, InMemoryEventRecordStore, InMemoryExecutionStore } from '../../infrastructure/persistence/in-memory-stores.js'
import { makeAgentDefinition, makeOwner, FakeModelProvider, ScriptedRuntime } from '../helpers/fakes.js'
import { NoraError } from '../../domain/errors.js'
import { AgentIdOf } from '../../domain/identifiers.js'

function makeEngine(overrides: Partial<NoraEngineDependencies> = {}) {
  const agentStore = new InMemoryAgentStore()
  const executionStore = new InMemoryExecutionStore()
  const eventBus = new InProcessEventBus()
  const eventRecordStore = new InMemoryEventRecordStore()
  const engine = NoraEngine.create(
    { ...DEFAULT_ENGINE_CONFIGURATION, defaultExecutionTimeoutMs: 5_000 },
    { eventBus, agentStore, executionStore, eventRecordStore, ...overrides },
  )
  return { engine, agentStore, executionStore, eventBus, eventRecordStore }
}

describe('Engine core — execution coordination', () => {
  it('drives a queued execution to completion through the runtime', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const model = new FakeModelProvider(['final answer'])
    const runtime = new ScriptedRuntime()
    const { engine } = makeEngine({ modelProvider: model, runtime })
    await engine.registerAgent(definition)

    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await engine.queueExecution(created.executionId, owner)
    const finished = await engine.execute(created.executionId, owner)

    expect(finished.status).toBe('completed')
    expect(finished.startedAt).toBeDefined()
    expect(finished.finishedAt).toBeDefined()
    expect(runtime.initialized).toHaveLength(1)
    expect(runtime.prepared).toEqual([created.executionId])
    expect(runtime.disposed).toEqual([created.executionId])
    expect(model.callsMade()[0]?.messages[0]?.content).toBe('hi')
  })

  it('refuses to execute a not-yet-queued execution', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const { engine } = makeEngine({ runtime: new ScriptedRuntime() })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await expect(engine.execute(created.executionId, owner)).rejects.toMatchObject({ category: 'invalid_state_transition' })
  })

  it('fails a run when the runtime reports failure and records a normalized failure', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const runtime = new ScriptedRuntime({ run: async () => ({ status: 'failed', error: new Error('model exploded') }) })
    const { engine } = makeEngine({ runtime })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await engine.queueExecution(created.executionId, owner)
    const failed = await engine.execute(created.executionId, owner)

    expect(failed.status).toBe('failed')
    expect(failed.failure?.code).toBe('NORA_INTERNAL_ENGINE_ERROR')
    expect(failed.failure?.category).toBe('internal_engine_error')
  })

  it('times out a hanging runtime with a retryable timeout error', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const runtime = new ScriptedRuntime({ hang: true })
    const { engine } = makeEngine({ runtime })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await engine.queueExecution(created.executionId, owner)

    const hanging = engine.execute(created.executionId, owner)
    const failed = await hanging // the engine resolves with a failed record instead of rejecting
    expect(failed.status).toBe('failed')
    expect(failed.failure?.category).toBe('timeout')
    expect(failed.failure?.code).toBe('NORA_TIMEOUT')
    const record = await engine.getExecution(created.executionId, owner)
    expect(record?.status).toBe('failed')
  }, 10_000)

  it('enforces the configured concurrency limit with a resource_limit error', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const runtime = new ScriptedRuntime({ hang: true })
    const agentStore = new InMemoryAgentStore()
    const executionStore = new InMemoryExecutionStore()
    const engine = NoraEngine.create(
      { ...DEFAULT_ENGINE_CONFIGURATION, maxConcurrentExecutions: 1, defaultExecutionTimeoutMs: 60_000 },
      { eventBus: new InProcessEventBus(), agentStore, executionStore, runtime },
    )
    await engine.registerAgent(definition)
    const first = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: '1' } })
    const second = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: '2' } })
    await engine.queueExecution(first.executionId, owner)
    await engine.queueExecution(second.executionId, owner)

    const running = engine.execute(first.executionId, owner)
    await expect(engine.execute(second.executionId, owner)).rejects.toMatchObject({ category: 'resource_limit' })
    await engine.shutdown()
    await running.catch(() => undefined)
  })

  it('cancels a queued execution and marks it terminal', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const runtime = new ScriptedRuntime()
    const { engine } = makeEngine({ runtime })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await engine.queueExecution(created.executionId, owner)
    const cancelled = await engine.cancel(created.executionId, owner)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.finishedAt).toBeDefined()
    await expect(engine.execute(created.executionId, owner)).rejects.toMatchObject({ category: 'invalid_state_transition' })
  })

  it('emits the documented event sequence for a completed run', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const model = new FakeModelProvider(['done'])
    const { engine } = makeEngine({ modelProvider: model, runtime: new ScriptedRuntime() })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' }, correlationId: 'cor_test' as never })
    await engine.queueExecution(created.executionId, owner)
    await engine.execute(created.executionId, owner)

    const events = await engine.eventHistory(owner)
    const types = events.map((event) => event.type)
    expect(types[0]).toBe('agent.registered')
    expect(types.filter((type) => type === 'execution.state_changed')).toHaveLength(4) // queued, initializing, running, completed
    expect(types).toContain('execution.completed')
    expect(types).toContain('model.invoked')
    for (const event of events) {
      if (event.executionId !== undefined) {
        expect(event.correlationId).toBe('cor_test')
        expect(event.executionId).toBe(created.executionId)
      }
    }
  })

  it('shuts down by cancelling active executions and refusing new work', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    const runtime = new ScriptedRuntime()
    const { engine } = makeEngine({ runtime })
    await engine.registerAgent(definition)
    await engine.shutdown()
    await expect(engine.registerAgent(definition)).rejects.toMatchObject({ category: 'internal_engine_error' })
    await expect(engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })).rejects.toMatchObject({ category: 'internal_engine_error' })
  })

  it('rejects an invalid engine configuration at construction', () => {
    const agentStore = new InMemoryAgentStore()
    expect(() =>
      NoraEngine.create(
        { ...DEFAULT_ENGINE_CONFIGURATION, maxConcurrentExecutions: 0 },
        { eventBus: new InProcessEventBus(), agentStore, executionStore: new InMemoryExecutionStore() },
      ),
    ).toThrowError(NoraError)
    expect(() =>
      NoraEngine.create(
        { ...DEFAULT_ENGINE_CONFIGURATION, engineId: '   ' },
        { eventBus: new InProcessEventBus(), agentStore, executionStore: new InMemoryExecutionStore() },
      ),
    ).toThrowError(/engineId/)
  })

  it('surfaces unknown agents as agent_not_found when creating an execution', async () => {
    const { engine } = makeEngine({ runtime: new ScriptedRuntime() })
    await expect(
      engine.createExecution({ agentId: AgentIdOf.create(), ownerId: makeOwner(), input: { message: 'hi' } }),
    ).rejects.toMatchObject({ category: 'agent_not_found' })
  })
})
