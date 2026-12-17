import { describe, expect, it } from 'vitest'
import { AgentIdOf, ExecutionIdOf } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'
import { OpenAiCompatibleModelProvider } from '../../infrastructure/model/openai-compatible-model-provider.js'
import {
  FreePiModelProvider,
  discoverFreePiModels,
  freePiRouteOf,
} from '../../infrastructure/model/freepi-model-provider.js'

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

describe('OpenAI-compatible provider native tool calling', () => {
  it('serializes assistant tool_calls and tool results with ids and parses call ids', async () => {
    let capturedBody: Record<string, unknown> | undefined
    const provider = new OpenAiCompatibleModelProvider({
      baseUrl: 'http://worker.test/v1',
      defaultModelId: 'freepi:particle',
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return jsonResponse({
          model: 'particle',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  { id: 'fc_42', type: 'function', function: { name: 'api_tuning', arguments: '{"op":"key_status"}' } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        })
      }) as typeof fetch,
    })

    const result = await provider.invoke({
      executionId: ExecutionIdOf.create(),
      agentId: AgentIdOf.create(),
      messages: [
        { role: 'user', content: 'check keys' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_a', toolId: 'api_tuning', arguments: { op: 'key_status' } }],
        },
        { role: 'tool', content: '{"status":"ok"}', toolCallId: 'call_a', toolName: 'api_tuning' },
      ],
      tools: [
        { toolId: 'api_tuning', name: 'api_tuning', description: 'tuning', inputSchema: { type: 'object' } },
      ],
    })

    const messages = capturedBody?.['messages'] as Array<Record<string, unknown>>
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'call_a', type: 'function', function: { name: 'api_tuning', arguments: '{"op":"key_status"}' } },
      ],
    })
    expect(messages[2]).toEqual({
      role: 'tool',
      content: '{"status":"ok"}',
      tool_call_id: 'call_a',
      name: 'api_tuning',
    })
    expect(result.toolCalls).toEqual([
      { id: 'fc_42', toolId: 'api_tuning', arguments: { op: 'key_status' } },
    ])
  })
})

describe('FreePi model catalogue discovery', () => {
  it('maps the real provider summary to freepi:<model> routes only when the bridge is connected', async () => {
    let requestedUrl = ''
    const connected = await discoverFreePiModels({
      baseUrl: 'http://worker.test/',
      fetchImpl: (async (url: string | URL | Request) => {
        requestedUrl = String(url)
        return jsonResponse({
          data: {
            id: 'freepi',
            models: ['particle', 'deepseek-v4.1-flash', 'particle', 'bad model!'],
            bridge: { connected: true },
          },
        })
      }) as typeof fetch,
    })
    expect(requestedUrl).toBe('http://worker.test/v1/providers/freepi')
    expect(connected).toEqual({
      models: ['freepi:particle', 'freepi:deepseek-v4.1-flash'],
      bridgeConnected: true,
    })

    const disconnected = await discoverFreePiModels({
      baseUrl: 'http://worker.test',
      fetchImpl: (async () =>
        jsonResponse({ data: { models: ['particle'], bridge: { connected: false } } })) as typeof fetch,
    })
    expect(disconnected).toEqual({ models: [], bridgeConnected: false })
  })

  it('normalizes routes and rejects nothing that is not freepi:', () => {
    expect(freePiRouteOf('freepi:particle')).toBe('freepi:particle')
    expect(freePiRouteOf('freepi/GLM-5.3-Flash')).toBe('freepi:glm-5.3-flash')
    expect(freePiRouteOf('openrouter:auto')).toBeNull()
    expect(freePiRouteOf('particle')).toBeNull()
  })
})

describe('FreePi-only model provider', () => {
  const request = (modelId: string) => ({
    executionId: ExecutionIdOf.create(),
    agentId: AgentIdOf.create(),
    messages: [{ role: 'user' as const, content: 'hello' }],
    modelId,
  })

  it('rejects non-FreePi and out-of-catalogue models', async () => {
    const provider = new FreePiModelProvider({
      baseUrl: 'http://worker.test',
      defaultModelId: 'freepi:particle',
      availableModels: ['freepi:particle'],
      fetchImpl: (async () => {
        throw new Error('must not be called')
      }) as typeof fetch,
    })
    await expect(provider.invoke(request('openrouter:auto'))).rejects.toMatchObject({
      category: 'provider_error',
      message: expect.stringContaining('unsupported_provider'),
    })
    await expect(provider.invoke(request('freepi:glm-5.3-flash'))).rejects.toMatchObject({
      category: 'provider_error',
      message: expect.stringContaining('model_not_available'),
    })
  })

  it('invokes the Storm FreePi chat route and canonicalizes the served model', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> | undefined
    const provider = new FreePiModelProvider({
      baseUrl: 'http://worker.test',
      defaultModelId: 'freepi:particle',
      availableModels: ['freepi:particle', 'freepi:glm-5.3-flash'],
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return jsonResponse({
          model: 'particle',
          choices: [{ finish_reason: 'stop', message: { content: 'FREEPI_LIVE_OK' } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        })
      }) as typeof fetch,
    })
    const result = await provider.invoke({
      ...request('freepi:particle'),
      modelId: undefined,
    })
    expect(capturedUrl).toBe('http://worker.test/v1/chat/completions')
    expect(capturedBody?.['model']).toBe('freepi:particle')
    expect(result.modelId).toBe('freepi:particle')
    expect(result.content).toBe('FREEPI_LIVE_OK')
    expect(result.usage.inputTokens).toBe(5)
  })

  it('fails as a NoraError when the catalogue cannot be discovered', async () => {
    await expect(
      discoverFreePiModels({
        baseUrl: 'http://worker.test',
        fetchImpl: (async () => jsonResponse({}, 503)) as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(NoraError)
  })
})
