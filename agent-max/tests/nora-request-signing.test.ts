import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { signNoraRequest } from '../infrastructure/tools/nora-request-signing.js'
import { StormToolProvider } from '../infrastructure/tools/storm-tool-provider.js'
import type { AgentId, ExecutionId, GroupId, OwnerId } from '../domain/identifiers.js'

const KEY = 'test-hmac-key'
const BODY = JSON.stringify({
  arguments: { command: 'echo ok' },
  owner: 'own_alice',
  bot_id: 'bot_1',
  execution_id: 'exc_1',
  group_id: 'grp_1',
  agent_id: 'nora:exc_1',
})

function expectedSignature(method: string, pathname: string, timestamp: string, nonce: string): string {
  const bodyHash = createHash('sha256').update(BODY, 'utf8').digest('hex')
  const canonical = [
    'nora-v1',
    method,
    pathname,
    timestamp,
    nonce,
    'own_alice',
    'exc_1',
    'bot_1',
    'grp_1',
    'nora:exc_1',
    bodyHash,
  ].join('\n')
  return createHmac('sha256', KEY).update(canonical, 'utf8').digest('hex')
}

describe('Nora request signing', () => {
  it('signs method, path, nonce, execution context and raw body', () => {
    const headers = signNoraRequest({
      method: 'POST',
      pathname: '/v1/tools/terminal_exec/invoke',
      body: BODY,
      key: KEY,
      timestamp: '1700000000',
      nonce: 'nonce-1',
      context: {
        owner: 'own_alice',
        executionId: 'exc_1',
        botId: 'bot_1',
        groupId: 'grp_1',
        agentId: 'nora:exc_1',
      },
    })
    expect(headers['x-nora-timestamp']).toBe('1700000000')
    expect(headers['x-nora-nonce']).toBe('nonce-1')
    expect(headers['x-nora-owner']).toBe('own_alice')
    expect(headers['x-nora-agent-id']).toBe('nora:exc_1')
    expect(headers['x-nora-signature']).toBe(expectedSignature('POST', '/v1/tools/terminal_exec/invoke', '1700000000', 'nonce-1'))
  })

  it('sends signed context headers and a matching body hash on Storm tool invocation', async () => {
    let captured: { url: string; init: RequestInit } | undefined
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} }
      return new Response(JSON.stringify({ ok: true, result: { stdout: 'ok' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const provider = new StormToolProvider({
      baseUrl: 'http://worker.test',
      token: 'tok',
      hmacKey: KEY,
      fetchImpl,
    })
    await provider.invoke({
      toolId: 'terminal_exec',
      input: { command: 'echo ok' },
      ownerId: 'own_alice' as OwnerId,
      executionId: 'exc_1' as ExecutionId,
      botId: 'bot_1' as AgentId,
      groupId: 'grp_1' as GroupId,
    })
    expect(captured).toBeDefined()
    const headers = captured!.init.headers as Record<string, string>
    expect(headers['x-nora-owner']).toBe('own_alice')
    expect(headers['x-nora-execution-id']).toBe('exc_1')
    expect(headers['x-nora-bot-id']).toBe('bot_1')
    expect(headers['x-nora-group-id']).toBe('grp_1')
    expect(headers['x-nora-agent-id']).toBe('nora:exc_1')
    const body = String(captured!.init.body)
    const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex')
    const pathname = new URL(captured!.url).pathname
    const canonical = [
      'nora-v1',
      'POST',
      pathname,
      headers['x-nora-timestamp'],
      headers['x-nora-nonce'],
      headers['x-nora-owner'],
      headers['x-nora-execution-id'],
      headers['x-nora-bot-id'],
      headers['x-nora-group-id'],
      headers['x-nora-agent-id'],
      bodyHash,
    ].join('\n')
    expect(headers['x-nora-signature']).toBe(createHmac('sha256', KEY).update(canonical, 'utf8').digest('hex'))
  })

  it('refuses to sign an invocation that has no authenticated owner', async () => {
    const provider = new StormToolProvider({
      baseUrl: 'http://worker.test',
      token: 'tok',
      hmacKey: KEY,
      fetchImpl: (async () => {
        throw new Error('must not reach the Worker')
      }) as typeof fetch,
    })
    const result = await provider.invoke({ toolId: 'terminal_exec', input: {}, executionId: 'exc_1' as ExecutionId })
    expect(result.ok).toBe(false)
  })
})
