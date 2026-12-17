import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf } from '../../domain/identifiers.js'
import type { NoraExecutionMethod, NoraRouteDefinition } from '../../application/api/nora-execution-api.js'
import { matchNoraRoute } from '../../application/api/nora-execution-api.js'
import {
  composeSqliteBackend,
  type ComposedSqliteBackend,
} from '../../infrastructure/composition/compose-sqlite-backend.js'

const MIGRATIONS = fileURLToPath(new URL('../../migrations/', import.meta.url))

function makeBackend(): ComposedSqliteBackend {
  return composeSqliteBackend({ filePath: ':memory:', migrationsDir: MIGRATIONS })
}

async function setupBot(backend: ComposedSqliteBackend, ownerId = OwnerIdOf.create()) {
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName: 'Route Bot',
    instructions: 'Be concise.',
  })
  return { ownerId, botId: created.bot.id }
}

const noop: NoraRouteDefinition['handler'] = async () => ({ status: 200, result: null })

function route(method: NoraRouteDefinition['method'], pattern: string): NoraRouteDefinition {
  return { method, pattern, handler: noop }
}

describe('Nora execution route matching', () => {
  it('prefers static patterns over parametric ones regardless of declaration order', () => {
    const routes = [route('GET', '/things/:id'), route('GET', '/things/messages'), route('GET', '/things/:id/result')]

    const literal = matchNoraRoute(routes, 'GET', '/things/messages')
    expect(literal?.route.pattern).toBe('/things/messages')
    expect(literal?.params).toEqual({})

    const parametric = matchNoraRoute(routes, 'GET', '/things/abc/result')
    expect(parametric?.route.pattern).toBe('/things/:id/result')
    expect(parametric?.params).toEqual({ id: 'abc' })
  })

  it('extracts named path parameters and rejects empty segments', () => {
    const routes = [route('GET', '/items/:itemId/parts/:partId')]
    expect(matchNoraRoute(routes, 'GET', '/items/one/parts/two')?.params).toEqual({ itemId: 'one', partId: 'two' })
    expect(matchNoraRoute(routes, 'GET', '/items/one/parts')?.params).toBeUndefined()
    expect(matchNoraRoute(routes, 'GET', '/items/one/parts/extra/two')).toBeNull()
  })

  it('ignores trailing and repeated slashes the same way segment routing did', () => {
    const routes = [route('GET', '/conversations'), route('GET', '/conversations/:conversationId')]
    expect(matchNoraRoute(routes, 'GET', '/conversations/')?.route.pattern).toBe('/conversations')
    expect(matchNoraRoute(routes, 'GET', '/conversations//abc')?.params).toEqual({ conversationId: 'abc' })
  })

  it('returns null for unknown paths and unsupported methods on a known path', () => {
    const routes = [route('GET', '/executions/:executionId'), route('POST', '/executions')]
    const unsupportedMethod = 'DELETE' as unknown as NoraExecutionMethod
    expect(matchNoraRoute(routes, 'GET', '/unknown')).toBeNull()
    expect(matchNoraRoute(routes, unsupportedMethod, '/executions/abc')).toBeNull()
    expect(matchNoraRoute(routes, 'GET', '/executions/abc/messages')).toBeNull()
  })
})

describe('Nora execution API route dispatch', () => {
  it('keeps the GET conversation messages route and validates its path parameter', async () => {
    const backend = makeBackend()
    const { ownerId, botId } = await setupBot(backend)

    const created = await backend.api.handle(
      { method: 'POST', path: '/conversations', body: { botId, title: 'Routes' } },
      { ownerId },
    )
    const conversationId = (created.result as { conversation: { id: string } }).conversation.id

    const messages = await backend.api.handle(
      { method: 'GET', path: `/conversations/${conversationId}/messages` },
      { ownerId },
    )
    expect(messages.status).toBe(200)
    expect(messages.result).toEqual({ messages: [] })

    await expect(
      backend.api.handle({ method: 'GET', path: '/conversations/not-a-conversation/messages' }, { ownerId }),
    ).rejects.toMatchObject({ category: 'validation' })
    backend.close()
  })

  it('rejects unsupported methods and unknown paths with the existing validation error', async () => {
    const backend = makeBackend()
    const { ownerId } = await setupBot(backend)
    const unsupportedMethod = 'DELETE' as unknown as NoraExecutionMethod

    await expect(
      backend.api.handle({ method: unsupportedMethod, path: '/executions/x' }, { ownerId }),
    ).rejects.toMatchObject({
      category: 'validation',
      message: 'unsupported execution operation: DELETE /executions/x',
    })
    await expect(
      backend.api.handle({ method: 'GET', path: '/conversations/cnv_x/messages/extra' }, { ownerId }),
    ).rejects.toMatchObject({
      category: 'validation',
      message: 'unsupported execution operation: GET /conversations/cnv_x/messages/extra',
    })
    await expect(
      backend.api.handle({ method: 'POST', path: '/executions/x/result' }, { ownerId }),
    ).rejects.toMatchObject({
      category: 'validation',
      message: 'unsupported execution operation: POST /executions/x/result',
    })
    backend.close()
  })
})
