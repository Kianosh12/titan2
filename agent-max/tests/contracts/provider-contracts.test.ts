import { describe, expect, it } from 'vitest'
import { NoraError } from '../../domain/errors.js'
import { ExecutionIdOf } from '../../domain/identifiers.js'
import { normalizeProviderError } from '../../engine/contracts/model-provider.js'
import { FakeModelProvider, FakeToolProvider } from '../helpers/fakes.js'

describe('ModelProvider contract', () => {
  it('returns a normalized result with usage metadata', async () => {
    const provider = new FakeModelProvider(['answer'])
    const result = await provider.invoke({
      executionId: ExecutionIdOf.create(),
      agentId: 'agt_00000000-0000-4000-8000-000000000000' as never,
      messages: [{ role: 'user', content: 'hello' }],
    })
    expect(result.content).toBe('answer')
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
    expect(result.finishReason).toBe('stop')
  })

  it('normalizes arbitrary provider failures into provider_error', () => {
    const provider = new FakeModelProvider()
    const normalized = provider.normalizeError(new Error('socket hang up'), ExecutionIdOf.create())
    expect(normalized).toBeInstanceOf(NoraError)
    expect(normalized.category).toBe('provider_error')
    expect(normalized.retryability).toBe('retryable')
    expect(normalized.executionId).toBeDefined()
  })

  it('keeps NoraError categories through normalization', () => {
    const provider = new FakeModelProvider()
    const timeout = new NoraError({ category: 'timeout', message: 'too slow' })
    const normalized = normalizeProviderError('fake-model', timeout)
    expect(normalized.category).toBe('timeout')
    expect(normalized.message).toContain('fake-model')
  })

  it('never leaks secret-shaped text through error messages', () => {
    const normalized = NoraError.normalize(new Error('auth failed with api_key=sk-abc1234567890'))
    expect(normalized.message).not.toContain('sk-abc1234567890')
    expect(normalized.message).toContain('[redacted]')
  })
})

describe('ToolProvider contract', () => {
  it('declares tools with schemas and metadata', () => {
    const provider = new FakeToolProvider([{ toolId: 'web.search' }])
    const tools = provider.listTools()
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ toolId: 'web.search', inputSchema: { type: 'object' } })
  })

  it('returns successful invocation results and records calls', async () => {
    const provider = new FakeToolProvider([{ toolId: 'web.search', result: { hits: 3 } }])
    const result = await provider.invoke({
      toolId: 'web.search',
      executionId: ExecutionIdOf.create(),
      input: { query: 'test' },
    })
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ hits: 3 })
    expect(provider.invoked).toHaveLength(1)
  })

  it('normalizes tool failures as retryable tool errors', () => {
    const provider = new FakeToolProvider([{ toolId: 'web.search', failure: new Error('rate limited') }])
    const normalized = provider.normalizeError(new Error('rate limited'), ExecutionIdOf.create())
    expect(normalized.category).toBe('provider_error')
    expect(normalized.retryability).toBe('retryable')
  })
})
