import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf, BotIdOf, ConversationIdOf, ExecutionIdOf, type ExecutionId, type OwnerId } from '../domain/identifiers.js'
import type { NoraExecutionMethod } from '../application/api/nora-execution-api.js'
import { NoraError, validationError } from '../domain/errors.js'
import {
  composeSqliteBackend,
  type ComposedSqliteBackend,
} from '../infrastructure/composition/compose-sqlite-backend.js'
import type { ModelProvider } from '../engine/contracts/model-provider.js'
import type { ToolProvider } from '../engine/contracts/tool-provider.js'
import { QueuedModelProvider, Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

function makeBackend(modelProvider?: ModelProvider, toolProvider?: ToolProvider): ComposedSqliteBackend {
  return composeSqliteBackend({
    filePath: ':memory:',
    migrationsDir: MIGRATIONS,
    ...(modelProvider !== undefined && { modelProvider }),
    ...(toolProvider !== undefined && { toolProvider }),
  })
}

async function setupBot(backend: ComposedSqliteBackend, ownerId = OwnerIdOf.create(), displayName = 'Nora Bot') {
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName,
    instructions: 'You are Nora. Be concise.',
  })
  return { ownerId, botId: created.bot.id, agentId: created.bot.agentId }
}

async function waitForStatus(
  backend: ComposedSqliteBackend,
  executionId: ExecutionId,
  ownerId: OwnerId,
  status: string,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const record = await backend.executionStore.get(executionId, ownerId)
    if (record?.status === status) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for execution status ${status}`)
}

describe('Phase 3 execution flow through NoraEngine + SQLite + API', () => {
  it('submits a message, applies model preferences, persists history and returns the result', async () => {
    const model = new QueuedModelProvider().nextText('Hello back')
    const backend = makeBackend(model)
    const { ownerId, botId } = await setupBot(backend)
    await backend.personalBots.updateConfiguration(botId, ownerId, {
      modelId: 'chosen-model',
      temperature: 0.4,
      maxOutputTokens: 64,
      reasoningEffort: 'medium',
      changeNote: 'phase3 preferences',
    })

    const response = await backend.api.handle(
      { method: 'POST', path: '/executions', body: { botId, message: 'Hello Nora' } },
      { ownerId },
    )
    expect(response.status).toBe(201)
    const submitted = response.result as {
      conversationId: string
      execution: { executionId: ExecutionId; status: string }
      replayed: boolean
    }
    expect(submitted.replayed).toBe(false)

    const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(done.status).toBe('completed')

    const resultResponse = await backend.api.handle(
      { method: 'GET', path: `/executions/${submitted.execution.executionId}/result` },
      { ownerId },
    )
    expect(resultResponse.status).toBe(200)
    expect(resultResponse.result).toMatchObject({
      executionId: submitted.execution.executionId,
      status: 'completed',
      content: 'Hello back',
    })

    const historyResponse = await backend.api.handle(
      { method: 'GET', path: `/conversations/${submitted.conversationId}/messages` },
      { ownerId },
    )
    const history = (historyResponse.result as { messages: Array<{ role: string; content: string }> }).messages
    expect(history.map((entry) => [entry.role, entry.content])).toEqual([
      ['user', 'Hello Nora'],
      ['assistant', 'Hello back'],
    ])

    expect(model.calls).toHaveLength(1)
    const call = model.calls[0]
    expect(call?.modelId).toBe('chosen-model')
    expect(call?.temperature).toBe(0.4)
    expect(call?.maxTokens).toBe(64)
    expect(call?.reasoningEffort).toBe('medium')
    expect(call?.messages.map((entry) => entry.role)).toEqual(['system', 'system', 'user'])
    expect(call?.messages[1]?.content).toBe('You are Nora. Be concise.')
    expect(call?.messages.filter((entry) => entry.role === 'user')).toHaveLength(1)

    const events = await backend.eventRecordStore.listByOwner(ownerId)
    expect(events.some((event) => event.type === 'conversation.created')).toBe(true)
    expect(events.some((event) => event.type === 'conversation.message_appended')).toBe(true)
    backend.close()
  })

  it('replays the same requestId without creating a duplicate execution or message, and rejects conflicts', async () => {
    const model = new QueuedModelProvider().nextText('once only')
    const backend = makeBackend(model)
    const { ownerId, botId } = await setupBot(backend)

    const first = await backend.api.handle(
      { method: 'POST', path: '/executions', body: { botId, message: 'hello', requestId: 'req-1' } },
      { ownerId },
    )
    const firstResult = first.result as { conversationId: string; execution: { executionId: ExecutionId }; replayed: boolean }
    await backend.executions.waitForExecution(firstResult.execution.executionId, ownerId, { timeoutMs: 3000 })

    const replay = await backend.api.handle(
      { method: 'POST', path: '/executions', body: { botId, message: 'hello', requestId: 'req-1' } },
      { ownerId },
    )
    expect(replay.status).toBe(201)
    const replayResult = replay.result as {
      conversationId: string
      execution: { executionId: ExecutionId }
      userMessage: { id: string }
      replayed: boolean
    }
    expect(replayResult.replayed).toBe(true)
    expect(replayResult.execution.executionId).toBe(firstResult.execution.executionId)
    expect(replayResult.conversationId).toBe(firstResult.conversationId)
    expect(model.calls).toHaveLength(1)

    const history = await backend.conversations.getHistory(
      ConversationIdOf.of(firstResult.conversationId),
      ownerId,
    )
    expect(history.filter((entry) => entry.role === 'user')).toHaveLength(1)

    await expect(
      backend.api.handle(
        { method: 'POST', path: '/executions', body: { botId, message: 'different message', requestId: 'req-1' } },
        { ownerId },
      ),
    ).rejects.toMatchObject({ category: 'validation' })
    expect(model.calls).toHaveLength(1)
    backend.close()
  })

  it('isolates owners, rejects body owner smuggling, archived bots and invalid ids', async () => {
    const model = new QueuedModelProvider().nextText('private answer')
    const backend = makeBackend(model)
    const { ownerId, botId } = await setupBot(backend)
    const otherOwner = OwnerIdOf.create()

    const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'secret question' })
    await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })

    await expect(
      backend.api.handle(
        { method: 'GET', path: `/conversations/${submitted.conversationId}/messages` },
        { ownerId: otherOwner },
      ),
    ).rejects.toMatchObject({ category: 'resource_not_found' })
    await expect(
      backend.api.handle({ method: 'GET', path: `/conversations/${submitted.conversationId}` }, { ownerId: otherOwner }),
    ).rejects.toMatchObject({ category: 'resource_not_found' })
    await expect(
      backend.api.handle(
        { method: 'GET', path: `/executions/${submitted.execution.executionId}` },
        { ownerId: otherOwner },
      ),
    ).rejects.toMatchObject({ category: 'execution_not_found' })
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions', body: { botId, message: 'steal' } }, { ownerId: otherOwner }),
    ).rejects.toMatchObject({ category: 'agent_not_found' })
    await expect(
      backend.api.handle(
        { method: 'POST', path: '/executions', body: { botId, message: 'x', ownerId: otherOwner } },
        { ownerId },
      ),
    ).rejects.toMatchObject({ category: 'validation' })
    await expect(
      backend.api.handle(
        { method: 'POST', path: '/executions', body: { botId: 'not-a-bot', message: 'x' } },
        { ownerId },
      ),
    ).rejects.toMatchObject({ category: 'validation' })
    await expect(
      backend.api.handle({ method: 'DELETE' as NoraExecutionMethod, path: '/executions/x' }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })

    await backend.personalBots.archiveBot(botId, ownerId)
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions', body: { botId, message: 'after archive' } }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })
    backend.close()
  })

  it('executes only permitted tools, denies the rest before any provider call and feeds normalized results back', async () => {
    const model = new QueuedModelProvider()
      .nextToolCalls([
        { toolId: 'search', arguments: { q: 'nora' } },
        { toolId: 'delete', arguments: { q: 'all' } },
      ])
      .nextText('Done after tools')
    const toolProvider = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('search', { permissionMetadata: { requiredScopes: ['read'] } }),
        result: { hits: ['doc-1'] },
      },
      {
        descriptor: makeToolDescriptor('delete'),
        result: { deleted: true },
      },
    ])
    const backend = makeBackend(model, toolProvider)
    const { ownerId, botId } = await setupBot(backend)
    await backend.personalBots.updateConfiguration(botId, ownerId, {
      toolPermissions: [{ toolId: 'search', allowed: true, scopes: ['read'] }],
      changeNote: 'tool permissions',
    })

    const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'search docs' })
    const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(done.status).toBe('completed')
    expect(done.outputSummary).toBe('Done after tools')

    expect(toolProvider.invoked.map((call) => call.toolId)).toEqual(['search'])
    expect(model.calls).toHaveLength(2)
    expect(model.calls[0]?.tools?.map((tool) => tool.toolId)).toEqual(['search'])
    const secondRequestMessages = model.calls[1]?.messages ?? []
    expect(secondRequestMessages[secondRequestMessages.length - 1]?.role).toBe('tool')
    const toolMessages = secondRequestMessages.filter((entry) => entry.role === 'tool')
    expect(toolMessages).toHaveLength(2)
    expect(toolMessages[0]?.content).toContain('doc-1')
    expect(toolMessages[1]?.content).toContain('denied')
    backend.close()
  })

  it('rejects unknown tools and normalizes tool failures without calling the provider for unknown tools', async () => {
    const model = new QueuedModelProvider()
      .nextToolCalls([
        { toolId: 'ghost', arguments: {} },
        { toolId: 'broken', arguments: { q: 'x' } },
      ])
      .nextText('recovered')
    const toolProvider = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('broken'),
        failure: new Error('database is down'),
      },
    ])
    const backend = makeBackend(model, toolProvider)
    const { ownerId, botId } = await setupBot(backend)
    await backend.personalBots.updateConfiguration(botId, ownerId, {
      toolPermissions: [{ toolId: 'broken', allowed: true }],
      changeNote: 'allow broken',
    })

    const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'use tools' })
    const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(done.status).toBe('completed')
    expect(done.outputSummary).toBe('recovered')
    expect(toolProvider.invoked.map((call) => call.toolId)).toEqual(['broken'])
    const toolMessages = (model.calls[1]?.messages ?? []).filter((entry) => entry.role === 'tool')
    expect(toolMessages.some((entry) => entry.content.includes('unknown tool'))).toBe(true)
    expect(toolMessages.some((entry) => entry.content.includes('database is down'))).toBe(true)
    backend.close()
  })

  it('falls back only on retryable provider failures, and never for non-retryable ones', async () => {
    const retryableModel = new QueuedModelProvider()
      .nextError(new NoraError({ category: 'provider_error', message: 'rate limited', retryability: 'retryable' }))
      .nextText('from backup')
    const backend = makeBackend(retryableModel)
    const { ownerId, botId } = await setupBot(backend)
    await backend.personalBots.updateConfiguration(botId, ownerId, {
      modelId: 'primary',
      fallbackModelIds: ['backup'],
      changeNote: 'fallback',
    })
    const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'hi' })
    const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(done.status).toBe('completed')
    expect(done.outputSummary).toBe('from backup')
    expect(retryableModel.calls.map((call) => call.modelId)).toEqual(['primary', 'backup'])
    backend.close()

    const authModel = new QueuedModelProvider()
      .nextError(new NoraError({ category: 'provider_error', message: 'auth failed', retryability: 'not_retryable' }))
      .nextText('should not be reached')
    const authBackend = makeBackend(authModel)
    const authBot = await setupBot(authBackend)
    await authBackend.personalBots.updateConfiguration(authBot.botId, authBot.ownerId, {
      modelId: 'primary',
      fallbackModelIds: ['backup'],
      changeNote: 'fallback auth',
    })
    const authSubmitted = await authBackend.executions.submitMessage({
      ownerId: authBot.ownerId,
      botId: authBot.botId,
      message: 'hi',
    })
    const authDone = await authBackend.executions.waitForExecution(
      authSubmitted.execution.executionId,
      authBot.ownerId,
      { timeoutMs: 3000 },
    )
    expect(authDone.status).toBe('failed')
    expect(authDone.failure?.category).toBe('provider_error')
    expect(authModel.calls.map((call) => call.modelId)).toEqual(['primary'])
    authBackend.close()
  })

  it('cancels an in-flight execution, persists no assistant message, and cancels idempotently after completion', async () => {
    const model = new QueuedModelProvider().nextHang()
    const backend = makeBackend(model)
    const { ownerId, botId } = await setupBot(backend)

    const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'long running' })
    await waitForStatus(backend, submitted.execution.executionId, ownerId, 'running')
    const cancelResponse = await backend.api.handle(
      { method: 'POST', path: `/executions/${submitted.execution.executionId}/cancel` },
      { ownerId },
    )
    expect(cancelResponse.status).toBe(200)
    const cancelled = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
    expect(cancelled.status).toBe('cancelled')
    const result = await backend.executions.getExecutionResult(submitted.execution.executionId, ownerId)
    expect(result.status).toBe('cancelled')
    expect(result.content).toBeNull()
    const history = await backend.conversations.getHistory(submitted.conversationId, ownerId)
    expect(history.map((entry) => entry.role)).toEqual(['user'])
    backend.close()

    const okModel = new QueuedModelProvider().nextText('finished')
    const okBackend = makeBackend(okModel)
    const okBot = await setupBot(okBackend)
    const okSubmitted = await okBackend.executions.submitMessage({
      ownerId: okBot.ownerId,
      botId: okBot.botId,
      message: 'finish',
    })
    await okBackend.executions.waitForExecution(okSubmitted.execution.executionId, okBot.ownerId, { timeoutMs: 3000 })
    const afterTerminal = await okBackend.executions.cancelExecution(
      okSubmitted.execution.executionId,
      okBot.ownerId,
    )
    expect(afterTerminal.status).toBe('completed')
    okBackend.close()
  })

  it('recovers interrupted non-terminal executions on restart and leaves terminal ones untouched', async () => {
    const model = new QueuedModelProvider().nextText('completed earlier').nextHang()
    const backend = makeBackend(model)
    const { ownerId, botId } = await setupBot(backend)

    const finished = await backend.executions.submitMessage({ ownerId, botId, message: 'done first' })
    await backend.executions.waitForExecution(finished.execution.executionId, ownerId, { timeoutMs: 3000 })

    const running = await backend.executions.submitMessage({ ownerId, botId, message: 'interrupted running' })
    await waitForStatus(backend, running.execution.executionId, ownerId, 'running')

    const conversation = await backend.conversations.createConversation({ ownerId, botId })
    const queued = await backend.engine.createExecution({
      agentId: (await backend.personalBots.getBot(botId, ownerId)).bot.agentId,
      ownerId,
      input: { message: 'interrupted queued' },
      conversationId: conversation.id,
    })
    await backend.engine.queueExecution(queued.executionId, ownerId)

    const recovered = await backend.executions.recoverInterruptedExecutions(ownerId)
    expect(new Set(recovered.map((record) => record.executionId))).toEqual(
      new Set([running.execution.executionId, queued.executionId]),
    )
    for (const record of recovered) expect(record.status).toBe('cancelled')

    const finishedAfter = await backend.executionStore.get(finished.execution.executionId, ownerId)
    expect(finishedAfter?.status).toBe('completed')

    const again = await backend.executions.recoverInterruptedExecutions(ownerId)
    expect(again).toEqual([])
    backend.close()
  })

  it('supports conversation endpoints and input validation', async () => {
    const backend = makeBackend(new QueuedModelProvider())
    const { ownerId, botId } = await setupBot(backend)

    const created = await backend.api.handle(
      { method: 'POST', path: '/conversations', body: { botId, title: 'Planning' } },
      { ownerId },
    )
    expect(created.status).toBe(201)
    const conversation = (created.result as { conversation: { id: string; title?: string } }).conversation
    expect(conversation.title).toBe('Planning')

    const listed = await backend.api.handle({ method: 'GET', path: '/conversations', query: { botId } }, { ownerId })
    const conversations = (listed.result as { conversations: Array<{ id: string }> }).conversations
    expect(conversations.map((entry) => entry.id)).toContain(conversation.id)

    const fetched = await backend.api.handle({ method: 'GET', path: `/conversations/${conversation.id}` }, { ownerId })
    expect((fetched.result as { conversation: { id: string } }).conversation.id).toBe(conversation.id)

    const messages = await backend.api.handle(
      { method: 'GET', path: `/conversations/${conversation.id}/messages`, query: { limit: '10' } },
      { ownerId },
    )
    expect((messages.result as { messages: unknown[] }).messages).toEqual([])

    await expect(
      backend.api.handle({ method: 'GET', path: `/conversations/${conversation.id}/messages`, query: { limit: '0' } }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions', body: { botId, message: '   ' } }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions', body: { botId, message: 'x'.repeat(100_001) } }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })
    await expect(
      backend.api.handle({ method: 'GET', path: '/executions/exec_00000000-0000-4000-8000-000000000000' }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })

    // Invalid conversation id format is rejected at the API boundary.
    await expect(
      backend.api.handle({ method: 'GET', path: '/conversations/bad-id' }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })

    // Execution id with the right prefix but unknown value is a safe not-found.
    const unknownExecution = ExecutionIdOf.of('exc_00000000-0000-4000-8000-000000000001')
    await expect(
      backend.api.handle({ method: 'GET', path: `/executions/${unknownExecution}` }, { ownerId }),
    ).rejects.toMatchObject({ category: 'execution_not_found' })

    // Bot ids of another kind never pass as bot ids.
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions', body: { botId: BotIdOf.of('bot_00000000-0000-4000-8000-000000000000'), message: 'x' } }, { ownerId }),
    ).rejects.toMatchObject({ category: 'agent_not_found' })
    backend.close()
  })
})
