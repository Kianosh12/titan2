/**
 * Integration (spec 13): the composed engine end-to-end on the in-memory
 * adapters with contract-faithful fakes — no credentials, no network.
 * Real model/tool/storage adapters replace these through the same
 * contracts without touching the engine.
 */

import { describe, expect, it } from 'vitest'
import { composeEngine } from '../../application/composition/compose-engine.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { InMemoryAgentStore, InMemoryEventRecordStore, InMemoryExecutionStore } from '../../infrastructure/persistence/in-memory-stores.js'
import { makeAgentDefinition, makeOwner, FakeModelProvider, FakeToolProvider, ScriptedRuntime } from '../helpers/fakes.js'
import { ExecutionIdOf } from '../../domain/identifiers.js'
function compose() {
  const eventBus = new InProcessEventBus()
  const agentStore = new InMemoryAgentStore()
  const executionStore = new InMemoryExecutionStore()
  const eventRecordStore = new InMemoryEventRecordStore()
  const { engine, configuration } = composeEngine({
    configuration: { defaultExecutionTimeoutMs: 5_000 },
    eventBus,
    agentStore,
    executionStore,
    eventRecordStore,
  })
  return { engine, configuration, eventRecordStore }
}

describe('Composed Nora engine end-to-end', () => {
  it('registers an agent, runs an execution with model and tool coordination, and persists everything', async () => {
    const owner = makeOwner()
    const definition = makeAgentDefinition({
      ownerId: owner,
      toolPermissions: [{ toolId: 'web.search', allowed: true }],
    })
    const model = new FakeModelProvider(['model says: tool result processed'])
    const tools = new FakeToolProvider([{ toolId: 'web.search', result: { hits: 2 } }])

    const runtime = new ScriptedRuntime({
      run: async (hooks) => {
        const tool = hooks.toolProvider
        if (tool === undefined) throw new Error('tool provider missing')
        const call = await tool.invoke({ toolId: 'web.search', executionId: ExecutionIdOf.create(), input: { query: 'storm' } })
        hooks.onToolInvoked?.({ toolId: 'web.search', ok: call.ok, durationMs: call.durationMs })
        const provider = hooks.modelProvider
        if (provider === undefined) throw new Error('model provider missing')
        const result = await provider.invoke({
          executionId: ExecutionIdOf.create(),
          agentId: definition.id,
          messages: [{ role: 'user', content: `summarize ${JSON.stringify(call.output)}` }],
        })
        hooks.onModelInvoked?.({
          modelId: result.modelId,
          providerId: provider.providerId,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          durationMs: result.durationMs,
        })
        return { status: 'completed', outputSummary: result.content }
      },
    })

    const { engine: fullEngine } = composeEngine({
      configuration: { defaultExecutionTimeoutMs: 5_000 },
      eventBus: new InProcessEventBus(),
      agentStore: new InMemoryAgentStore(),
      executionStore: new InMemoryExecutionStore(),
      eventRecordStore: new InMemoryEventRecordStore(),
      runtime,
      modelProvider: model,
      toolProvider: tools,
    })

    await fullEngine.registerAgent(definition)
    const created = await fullEngine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'research storm' } })
    await fullEngine.queueExecution(created.executionId, owner)
    const finished = await fullEngine.execute(created.executionId, owner)

    expect(finished.status).toBe('completed')
    expect(finished.failure).toBeUndefined()

    const events = await fullEngine.eventHistory(owner)
    const types = events.map((event) => event.type)
    expect(types).toContain('tool.invoked')
    expect(types).toContain('model.invoked')
    expect(types).toContain('execution.completed')

    // Everything is recoverable from the persistence adapters.
    const reloaded = await fullEngine.getExecution(created.executionId, owner)
    expect(reloaded?.status).toBe('completed')
    const storedAgents = await fullEngine.listAgents(owner)
    expect(storedAgents).toHaveLength(1)

    // Another owner sees none of this.
    const foreign = makeOwner()
    expect(await fullEngine.getExecution(created.executionId, foreign)).toBeNull()
    expect(await fullEngine.listExecutions(foreign)).toEqual([])
    expect(await fullEngine.eventHistory(foreign)).toEqual([])
  })

  it('keeps conversation identity separate from execution identity', async () => {
    const { engine, configuration } = compose()
    expect(configuration.engineId).toBe('nora')
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({
      agentId: definition.id,
      ownerId: owner,
      input: { message: 'hello' },
      conversationId: 'cnv_00000000-0000-4000-8000-000000000000' as never,
    })
    expect(created.executionId).not.toBe(created.conversationId)
    expect(created.executionId.startsWith('exc_')).toBe(true)
    expect(created.status).toBe('created')
  })

  it('fails closed when no runtime is configured', async () => {
    const { engine } = compose()
    const owner = makeOwner()
    const definition = makeAgentDefinition({ ownerId: owner })
    await engine.registerAgent(definition)
    const created = await engine.createExecution({ agentId: definition.id, ownerId: owner, input: { message: 'hi' } })
    await engine.queueExecution(created.executionId, owner)
    const failed = await engine.execute(created.executionId, owner) // resolves, does not reject
    expect(failed.status).toBe('failed')
    expect(failed.failure?.code).toBe('NORA_CONFIGURATION_INVALID')
    const record = await engine.getExecution(created.executionId, owner)
    expect(record?.status).toBe('failed')
  })
})
