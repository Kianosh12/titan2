import { describe, expect, it } from 'vitest'
import { AgentIdOf, ExecutionIdOf, OwnerIdOf } from '../domain/identifiers.js'
import type { AgentDefinition } from '../domain/agents/agent-definition.js'
import type { ConversationMessage } from '../domain/conversations/conversation.js'
import {
  assembleContext,
  DEFAULT_PLATFORM_INSTRUCTIONS,
} from '../engine/context/context-assembler.js'
import {
  evaluateToolPermission,
  executeToolCall,
  filterPermittedTools,
  validateToolInput,
} from '../engine/tools/tool-executor.js'
import { OpenAiCompatibleModelProvider } from '../infrastructure/model/openai-compatible-model-provider.js'
import { NoraError } from '../domain/errors.js'
import { Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

function makeAgent(overrides?: Partial<AgentDefinition>): AgentDefinition {
  const now = new Date().toISOString()
  return {
    id: AgentIdOf.create(),
    ownerId: OwnerIdOf.create(),
    name: 'Bot',
    type: 'personal_bot',
    instructions: 'Bot rules: answer briefly.',
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function message(role: ConversationMessage['role'], content: string, index: number): ConversationMessage {
  return {
    id: `msg_${String(index).padStart(8, '0')}-0000-4000-8000-000000000000` as ConversationMessage['id'],
    conversationId: 'cnv_00000000-0000-4000-8000-000000000000' as ConversationMessage['conversationId'],
    ownerId: OwnerIdOf.create(),
    botId: 'bot_00000000-0000-4000-8000-000000000000' as ConversationMessage['botId'],
    role,
    content,
    sequence: index + 1,
    createdAt: nowIso(),
  }
}

function nowIso(): string {
  return '2026-12-15T00:00:00.000Z'
}

describe('context assembly', () => {
  it('keeps platform, bot, history and tool messages strictly separated in order', () => {
    const agent = makeAgent()
    const history: ConversationMessage[] = [
      message('user', 'earlier question', 0),
      message('assistant', 'earlier answer', 1),
      message('tool', '{"ok":true}', 2),
    ]
    const assembled = assembleContext({
      agent,
      history,
      input: { message: 'current question' },
      hasCurrentInputMessage: false,
    })
    expect(assembled.messages.map((entry) => entry.role)).toEqual([
      'system',
      'system',
      'user',
      'assistant',
      'tool',
      'user',
    ])
    expect(assembled.messages[0]?.content).toBe(DEFAULT_PLATFORM_INSTRUCTIONS)
    expect(assembled.messages[1]?.content).toBe('Bot rules: answer briefly.')
    expect(assembled.messages[5]?.content).toBe('current question')
    expect(assembled.droppedMessageCount).toBe(0)
  })

  it('omits the platform system entry when explicitly disabled or custom', () => {
    const agent = makeAgent()
    const disabled = assembleContext({
      agent,
      history: [],
      input: { message: 'hi' },
      hasCurrentInputMessage: false,
      options: { platformInstructions: null },
    })
    expect(disabled.messages.filter((entry) => entry.role === 'system')).toHaveLength(1)
    expect(disabled.messages[0]?.content).toBe('Bot rules: answer briefly.')

    const custom = assembleContext({
      agent,
      history: [],
      input: { message: 'hi' },
      hasCurrentInputMessage: false,
      options: { platformInstructions: 'Platform v9' },
    })
    expect(custom.messages[0]?.content).toBe('Platform v9')
  })

  it('does not duplicate the current user message when it is already in history', () => {
    const agent = makeAgent()
    const history: ConversationMessage[] = [message('user', 'already stored', 0)]
    const assembled = assembleContext({
      agent,
      history,
      input: { message: 'already stored' },
      hasCurrentInputMessage: true,
    })
    expect(assembled.messages.filter((entry) => entry.role === 'user')).toHaveLength(1)
    expect(assembled.includedMessageCount).toBe(1)
  })

  it('trims oldest messages to satisfy limits but always keeps the newest user turn', () => {
    const agent = makeAgent()
    const history: ConversationMessage[] = [
      message('user', 'u1', 0),
      message('assistant', 'a1', 1),
      message('user', 'u2', 2),
      message('assistant', 'a2', 3),
    ]
    const trimmed = assembleContext({
      agent,
      history,
      input: { message: 'newest' },
      hasCurrentInputMessage: false,
      options: { limits: { maxMessages: 2 } },
    })
    expect(trimmed.messages.filter((entry) => entry.role !== 'system').map((entry) => entry.content)).toEqual([
      'a2',
      'newest',
    ])
    expect(trimmed.droppedMessageCount).toBe(3)

    const tinyChars = assembleContext({
      agent,
      history,
      input: { message: 'newest answer text is long enough' },
      hasCurrentInputMessage: false,
      options: { limits: { maxChars: 10 } },
    })
    // Bot instructions are never dropped and the newest user message always stays.
    expect(tinyChars.messages.some((entry) => entry.content === 'Bot rules: answer briefly.')).toBe(true)
    expect(tinyChars.messages[tinyChars.messages.length - 1]?.content).toBe('newest answer text is long enough')
  })
})

describe('tool permission enforcement', () => {
  const descriptor = makeToolDescriptor('search', {
    permissionMetadata: { requiredScopes: ['read'] },
  })

  it('denies by default and evaluates explicit permissions and scopes', () => {
    expect(evaluateToolPermission(makeAgent(), descriptor).allowed).toBe(false)
    expect(
      evaluateToolPermission(
        makeAgent({ toolPermissions: [{ toolId: 'search', allowed: false }] }),
        descriptor,
      ).allowed,
    ).toBe(false)
    expect(
      evaluateToolPermission(
        makeAgent({ toolPermissions: [{ toolId: 'search', allowed: true, scopes: ['write'] }] }),
        descriptor,
      ).allowed,
    ).toBe(false)
    expect(
      evaluateToolPermission(
        makeAgent({ toolPermissions: [{ toolId: 'search', allowed: true, scopes: ['read'] }] }),
        descriptor,
      ).allowed,
    ).toBe(true)
  })

  it('unlocks Nora-approved approval tools only with an explicit bot permission and never delete_file', () => {
    const approvalDescriptor = makeToolDescriptor('deploy', {
      permissionMetadata: { requiresApproval: true },
    })
    const deleteDescriptor = makeToolDescriptor('delete_file', {
      permissionMetadata: { requiresApproval: true },
    })
    const agent = makeAgent({
      toolPermissions: [
        { toolId: 'search', allowed: true, scopes: ['read'] },
        { toolId: 'deploy', allowed: true },
        { toolId: 'delete_file', allowed: true },
      ],
    })
    expect(evaluateToolPermission(agent, approvalDescriptor).allowed).toBe(true)
    expect(evaluateToolPermission(makeAgent(), approvalDescriptor).allowed).toBe(false)
    expect(evaluateToolPermission(agent, deleteDescriptor).allowed).toBe(false)
    const filtered = filterPermittedTools(agent, [descriptor, approvalDescriptor, deleteDescriptor])
    expect(filtered.map((entry) => entry.toolId)).toEqual(['search', 'deploy'])
  })

  it('validates tool input against the descriptor schema', () => {
    const schema = descriptor.inputSchema
    expect(validateToolInput(schema, { q: 'hi' })).toBeNull()
    expect(validateToolInput(schema, {})).toBe('missing required property "q"')
    expect(validateToolInput(schema, { q: 42 })).not.toBeNull()
    expect(validateToolInput(schema, 'nope')).toBe('input must be a JSON object')
  })

  it('denies before invoking the provider when the tool is not permitted', async () => {
    const provider = new Phase3ToolProvider([{ descriptor, result: { hits: [] } }])
    const outcome = await executeToolCall({
      provider,
      descriptor,
      agent: makeAgent(),
      executionId: ExecutionIdOf.create(),
      input: { q: 'hi' },
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.denied).toBe(true)
    expect(provider.invoked).toHaveLength(0)
  })

  it('rejects invalid input without invoking the provider, and normalizes provider failures', async () => {
    const agent = makeAgent({ toolPermissions: [{ toolId: 'search', allowed: true, scopes: ['read'] }] })
    const provider = new Phase3ToolProvider([
      { descriptor, result: { hits: ['a'] } },
      {
        descriptor: makeToolDescriptor('stale'),
        failure: new Error('upstream exploded'),
      },
    ])
    const invalid = await executeToolCall({
      provider,
      descriptor,
      agent,
      executionId: ExecutionIdOf.create(),
      input: { wrong: true },
    })
    expect(invalid.ok).toBe(false)
    expect(invalid.error?.category).toBe('validation')
    expect(provider.invoked).toHaveLength(0)

    const ok = await executeToolCall({
      provider,
      descriptor,
      agent,
      executionId: ExecutionIdOf.create(),
      input: { q: 'hi' },
    })
    expect(ok.ok).toBe(true)
    expect(ok.output).toEqual({ hits: ['a'] })

    const staleDescriptor = makeToolDescriptor('stale')
    const staleAgent = makeAgent({ toolPermissions: [{ toolId: 'stale', allowed: true }] })
    const failed = await executeToolCall({
      provider,
      descriptor: staleDescriptor,
      agent: staleAgent,
      executionId: ExecutionIdOf.create(),
      input: { q: 'x' },
    })
    expect(failed.ok).toBe(false)
    expect(failed.error?.category).toBe('provider_error')
    expect(failed.error?.message).toContain('[test-tools]')
  })

  it('enforces a tool timeout and reports category timeout', async () => {
    const hanging = makeToolDescriptor('slow')
    const provider = new Phase3ToolProvider([{ descriptor: hanging, hang: true }])
    const agent = makeAgent({ toolPermissions: [{ toolId: 'slow', allowed: true }] })
    const outcome = await executeToolCall({
      provider,
      descriptor: hanging,
      agent,
      executionId: ExecutionIdOf.create(),
      input: { q: 'x' },
      timeoutMs: 25,
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.error?.category).toBe('timeout')
  })
})

describe('OpenAI-compatible model provider adapter', () => {
  const okResponse = (payload: unknown): Response =>
    new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })

  it('maps preferences/tools to the gateway request and parses tool_calls + usage', async () => {
    let captured: { url: string; init: RequestInit } | undefined
    const provider = new OpenAiCompatibleModelProvider({
      providerId: 'gateway',
      baseUrl: 'https://gateway.test/v1/',
      apiKey: 'sk-secret-value',
      defaultModelId: 'default-model',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        captured = { url: String(url), init: init ?? {} }
        return okResponse({
          model: 'served-model',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [{ function: { name: 'search', arguments: '{"q":"nora"}' } }],
              },
            },
          ],
          usage: { prompt_tokens: 21, completion_tokens: 9 },
        })
      }) as typeof fetch,
    })
    const result = await provider.invoke({
      executionId: ExecutionIdOf.create(),
      agentId: AgentIdOf.create(),
      messages: [{ role: 'user', content: 'find nora' }],
      modelId: 'chosen-model',
      temperature: 0.3,
      maxTokens: 200,
      reasoningEffort: 'high',
      tools: [
        {
          toolId: 'search',
          name: 'search',
          description: 'Search the library',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        },
      ],
    })
    expect(captured?.url).toBe('https://gateway.test/v1/chat/completions')
    const headers = captured?.init.headers as Record<string, string>
    expect(headers['authorization']).toBe('Bearer sk-secret-value')
    const body = JSON.parse(String(captured?.init.body)) as Record<string, unknown>
    expect(body['model']).toBe('chosen-model')
    expect(body['temperature']).toBe(0.3)
    expect(body['max_tokens']).toBe(200)
    expect(body['reasoning_effort']).toBe('high')
    expect(body['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'search',
          description: 'Search the library',
          parameters: { type: 'object', properties: { q: { type: 'string' } } },
        },
      },
    ])
    expect(result.finishReason).toBe('tool_calls')
    expect(result.toolCalls).toEqual([{ toolId: 'search', arguments: { q: 'nora' } }])
    expect(result.usage).toEqual({ inputTokens: 21, outputTokens: 9 })
    expect(result.modelId).toBe('served-model')
  })

  it('normalizes HTTP failures by status and never leaks the api key', async () => {
    const cases: Array<{ status: number; category: string; retryability: string; needle: string }> = [
      { status: 429, category: 'provider_error', retryability: 'retryable', needle: 'rate_limited' },
      { status: 401, category: 'provider_error', retryability: 'not_retryable', needle: 'auth_failed' },
      { status: 404, category: 'provider_error', retryability: 'retry_with_new_config', needle: 'model_unavailable' },
      { status: 503, category: 'provider_error', retryability: 'retryable', needle: 'upstream_error' },
      { status: 408, category: 'timeout', retryability: 'retryable', needle: 'gateway timeout' },
    ]
    for (const entry of cases) {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: 'gateway',
        baseUrl: 'https://gateway.test/v1',
        apiKey: 'sk-super-secret-token',
        defaultModelId: 'default-model',
        fetchImpl: (async () =>
          new Response(`upstream failed with sk-super-secret-token status ${entry.status}`, { status: entry.status })) as typeof fetch,
      })
      await expect(
        provider.invoke({
          executionId: ExecutionIdOf.create(),
          agentId: AgentIdOf.create(),
          messages: [{ role: 'user', content: 'hi' }],
        }),
      ).rejects.toMatchObject({ category: entry.category, retryability: entry.retryability })
      try {
        await provider.invoke({
          executionId: ExecutionIdOf.create(),
          agentId: AgentIdOf.create(),
          messages: [{ role: 'user', content: 'hi' }],
        })
      } catch (error) {
        expect(error).toBeInstanceOf(NoraError)
        expect((error as NoraError).message).not.toContain('sk-super-secret-token')
        expect((error as NoraError).message).toContain(entry.needle)
      }
    }
  })

  it('reports malformed responses and timeouts as normalized provider errors', async () => {
    const malformed = new OpenAiCompatibleModelProvider({
      providerId: 'gateway',
      baseUrl: 'https://gateway.test/v1',
      defaultModelId: 'default-model',
      fetchImpl: (async () => new Response('not-json', { status: 200 })) as typeof fetch,
    })
    await expect(
      malformed.invoke({
        executionId: ExecutionIdOf.create(),
        agentId: AgentIdOf.create(),
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ category: 'provider_error', retryability: 'retryable' })

    const slow = new OpenAiCompatibleModelProvider({
      providerId: 'gateway',
      baseUrl: 'https://gateway.test/v1',
      defaultModelId: 'default-model',
      fetchImpl: ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })) as typeof fetch,
    })
    await expect(
      slow.invoke({
        executionId: ExecutionIdOf.create(),
        agentId: AgentIdOf.create(),
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 20,
      }),
    ).rejects.toMatchObject({ category: 'timeout' })
  })
})
