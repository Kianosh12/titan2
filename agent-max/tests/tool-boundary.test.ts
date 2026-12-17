import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { AgentIdOf, ExecutionIdOf, OwnerIdOf } from '../domain/identifiers.js'
import { normalizeProviderError, type ModelInvocationRequest, type ModelInvocationResult, type ModelProvider } from '../engine/contracts/model-provider.js'
import { handleNoraMcpMessage } from '../infrastructure/http/nora-mcp-endpoint.js'
import { composeSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { StormToolProvider } from '../infrastructure/tools/storm-tool-provider.js'
import { Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

const SEARCH_PLAN = JSON.stringify({
  intent: 'multi_step',
  goal: 'Search docs and summarize',
  summary: 'Search then summarize',
  steps: [
    { title: 'Search docs', description: 'Search project docs', toolId: 'search' },
    { title: 'Summarize', description: 'Summarize results' },
  ],
  rationale: 'Retrieval before answering',
})

class ScriptedModelProvider implements ModelProvider {
  readonly providerId = 'scripted-model'
  private readonly handlers: Array<(request: ModelInvocationRequest) => Promise<ModelInvocationResult> | ModelInvocationResult>

  constructor(handlers: Array<(request: ModelInvocationRequest) => Promise<ModelInvocationResult> | ModelInvocationResult>) {
    this.handlers = handlers
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    const handler = this.handlers.shift()
    if (handler === undefined) return this.result(request, { content: 'ok' })
    return handler(request)
  }

  result(request: ModelInvocationRequest, overrides: Partial<ModelInvocationResult>): ModelInvocationResult {
    return {
      content: '',
      modelId: request.modelId ?? 'scripted-model-1',
      usage: { inputTokens: 10, outputTokens: 5 },
      durationMs: 1,
      finishReason: 'stop',
      ...overrides,
    }
  }

  normalizeError(error: unknown, executionId?: Parameters<ModelProvider['normalizeError']>[1]): ReturnType<typeof normalizeProviderError> {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

describe('Nora MCP tool boundary', () => {
  it('lists only permitted tools, executes through the boundary once, and preserves tool metadata', async () => {
    const ownerId = OwnerIdOf.create()
    const tools = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('search', { capabilityMetadata: { capabilities: ['retrieval'] } }),
        result: { hits: ['doc-1'] },
      },
      {
        descriptor: makeToolDescriptor('forbidden'),
        result: { hits: ['secret'] },
      },
    ])
    let backend: ReturnType<typeof composeSqliteBackend> | undefined
    const model = new ScriptedModelProvider([
      (request) => ({
        content: SEARCH_PLAN,
        modelId: request.modelId ?? 'planner-model',
        usage: { inputTokens: 10, outputTokens: 5 },
        durationMs: 1,
        finishReason: 'stop',
      }),
      async (request) => {
        const active = backend!
        expect(active.runtime.listBoundaryTools(ownerId)?.map((tool) => tool.toolId)).toEqual(['search'])

        const listed = await handleNoraMcpMessage(
          { runtime: active.runtime, toolProvider: tools },
          ownerId,
          { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        ) as { result: { tools: Array<{ name: string }> } }
        expect(listed.result.tools.map((tool) => tool.name)).toEqual(['search'])

        const response = await handleNoraMcpMessage(
          { runtime: active.runtime, toolProvider: tools },
          ownerId,
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'search',
              arguments: { q: 'release notes' },
              _meta: { toolCallId: 'call_boundary_1' },
            },
          },
        ) as { result: { structuredContent: { ok: boolean; toolId: string; toolCallId: string } } }
        expect(response.result.structuredContent).toMatchObject({
          ok: true,
          toolId: 'search',
          toolCallId: 'call_boundary_1',
        })

        return model.result(request, {
          content: 'Found release notes in doc-1.',
          finishReason: 'tool_calls',
          toolCalls: [{
            id: 'call_boundary_1',
            toolId: 'search',
            arguments: { q: 'release notes' },
            executed: true,
            result: JSON.stringify({ hits: ['doc-1'] }),
          }],
        })
      },
    ])
    backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: model,
      toolProvider: tools,
    })
    try {
      const created = await backend.personalBots.createBot({
        ownerId,
        displayName: 'Boundary Bot',
        instructions: 'You are Nora.',
      })
      await backend.personalBots.updateConfiguration(created.bot.id, ownerId, {
        toolPermissions: [{ toolId: 'search', allowed: true }],
        changeNote: 'allow search',
      })
      await backend.botIntelligenceProfiles.create(ownerId, created.bot.id, {
        planningPolicy: { mode: 'model_driven', maxSteps: 4 },
        executionBudget: { maxSteps: 4, maxToolCalls: 2 },
      })

      const submitted = await backend.executions.submitMessage({
        ownerId,
        botId: created.bot.id,
        message: 'search and summarize release notes',
      })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('Found release notes in doc-1.')

      expect(tools.invoked).toHaveLength(1)
      expect(tools.invoked[0]).toMatchObject({
        toolId: 'search',
        ownerId,
        botId: created.bot.agentId,
        toolCallId: 'call_boundary_1',
        input: { q: 'release notes' },
      })

      const events = await backend.eventRecordStore.listByOwner(ownerId)
      const types = events.map((event) => event.type)
      expect(types).toContain('tool.call.received')
      expect(types).toContain('tool.invocation.started')
      expect(types).toContain('tool.invocation.completed')
      expect(types).toContain('tool.result.returned')

      const checkpoint = await backend.planStore.getCheckpoint(ownerId, submitted.execution.executionId)
      const assistant = checkpoint?.messages.find((message) => message.toolCalls !== undefined)
      expect(assistant?.toolCalls?.[0]).toMatchObject({
        id: 'call_boundary_1',
        toolId: 'search',
        name: 'search',
        executed: true,
        result: JSON.stringify({ hits: ['doc-1'] }),
      })
    } finally {
      backend.close()
    }
  })

  it('forwards authenticated owner and bot identity to Storm tool invocation', async () => {
    const ownerId = OwnerIdOf.create()
    const botId = AgentIdOf.create()
    const executionId = ExecutionIdOf.create()
    const captured: Array<{ url: string; init?: RequestInit }> = []
    const provider = new StormToolProvider({
      baseUrl: 'http://storm.test',
      token: 'storm-token',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        captured.push({ url: String(url), ...(init !== undefined && { init }) })
        return new Response(JSON.stringify({ record: { status: 'ok', output: { ok: true } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch,
    })

    const result = await provider.invoke({
      toolId: 'now',
      executionId,
      input: { timezone: 'UTC' },
      ownerId,
      botId,
      toolCallId: 'call_storm_1',
      idempotencyKey: 'idem_storm_1',
    })

    expect(result.ok).toBe(true)
    expect(captured).toHaveLength(1)
    expect(captured[0]?.url).toBe('http://storm.test/v1/tools/now/invoke')
    const headers = new Headers(captured[0]?.init?.headers)
    expect(headers.get('authorization')).toBe('Bearer storm-token')
    expect(headers.get('x-storm-user')).toBe(ownerId)
    const body = JSON.parse(String(captured[0]?.init?.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      arguments: { timezone: 'UTC' },
      owner: ownerId,
      bot_id: botId,
      tool_call_id: 'call_storm_1',
      call_id: 'idem_storm_1',
      agent_id: `nora:${executionId}`,
    })
  })
})
