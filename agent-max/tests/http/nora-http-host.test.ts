import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { OwnerIdOf } from '../../domain/identifiers.js'
import {
  createBearerTokenAuthenticator,
  startNoraHttpHost,
  type NoraHttpHost,
} from '../../infrastructure/http/nora-http-host.js'
import { FakeModelProvider } from '../helpers/fakes.js'
class NoraApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(init: { readonly status: number; readonly code: string; readonly message: string }) {
    super(init.message)
    this.name = 'NoraApiError'
    this.status = init.status
    this.code = init.code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

class NoraApiClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly pollIntervalMs: number
  private readonly executionTimeoutMs: number

  constructor(options: { baseUrl: string; token: string; pollIntervalMs: number; executionTimeoutMs: number }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.token
    this.pollIntervalMs = options.pollIntervalMs
    this.executionTimeoutMs = options.executionTimeoutMs
  }

  private async request<T>(method: string, path: string, options: { body?: unknown; query?: Record<string, string> } = {}): Promise<T> {
    const search = new URLSearchParams(options.query ?? {}).toString()
    const url = `${this.baseUrl}/v1/nora${path}${search.length > 0 ? `?${search}` : ''}`
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${this.token}` }
    const init: RequestInit = { method, headers }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
    const response = await fetch(url, init)
    const payload = (await response.json()) as unknown
    if (!response.ok) {
      const errorBody = isRecord(payload) && isRecord(payload['error']) ? payload['error'] : {}
      throw new NoraApiError({
        status: response.status,
        code: typeof errorBody['code'] === 'string' ? errorBody['code'] : `http_${response.status}`,
        message: typeof errorBody['message'] === 'string' ? errorBody['message'] : `status ${response.status}`,
      })
    }
    return payload as T
  }

  private async botRecord(method: string, path: string, body?: unknown) {
    const payload = await this.request<Record<string, unknown>>(method, path, body !== undefined ? { body } : {})
    if (!isRecord(payload['bot']) || typeof payload['bot']['id'] !== 'string') throw new Error('invalid bot payload')
    return payload as { bot: { id: string; displayName: string; description?: string; status: string; isDefault: boolean; metadata?: unknown } }
  }

  async listBots(options: { includeArchived?: boolean } = {}) {
    const payload = await this.request<{ bots: { id: string; displayName: string; status: string; isDefault: boolean }[] }>('GET', '/personal-bots', {
      query: options.includeArchived ? { includeArchived: 'true' } : {},
    })
    return payload.bots
  }

  ensureDefaultBot() {
    return this.botRecord('POST', '/personal-bots/default')
  }

  getBot(botId: string) {
    return this.botRecord('GET', `/personal-bots/${encodeURIComponent(botId)}`)
  }

  createBot(request: { displayName: string; description?: string; metadata?: Record<string, string> }) {
    return this.botRecord('POST', '/personal-bots', request)
  }

  renameBot(botId: string, displayName: string) {
    return this.botRecord('POST', `/personal-bots/${encodeURIComponent(botId)}/rename`, { displayName })
  }

  archiveBot(botId: string) {
    return this.botRecord('POST', `/personal-bots/${encodeURIComponent(botId)}/archive`)
  }

  async listConversations(botId: string) {
    const payload = await this.request<{ conversations: { id: string; botId: string; status: string; updatedAt: string }[] }>('GET', '/conversations', {
      query: { botId },
    })
    return payload.conversations
  }

  async openConversation(botId: string) {
    const conversations = await this.listConversations(botId)
    const active = conversations.filter((conversation) => conversation.status === 'active').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    if (active[0] !== undefined) return active[0]
    const payload = await this.request<{ conversation: { id: string; botId: string; status: string; updatedAt: string } }>('POST', '/conversations', {
      body: { botId },
    })
    return payload.conversation
  }

  async listMessages(conversationId: string) {
    const payload = await this.request<{ messages: { role: string; content: string; botId: string }[] }>(
      'GET',
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
    )
    return payload.messages
  }

  async submitMessage(input: { botId: string; conversationId?: string; message: string; requestId: string }) {
    const body = {
      botId: input.botId,
      message: input.message,
      requestId: input.requestId,
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
    }
    return this.request<{
      conversationId: string
      replayed: boolean
      userMessage: { role: string }
      execution: { executionId: string }
    }>('POST', '/executions', { body })
  }

  getExecutionResult(executionId: string) {
    return this.request<{ status: string; content: string | null; failure?: unknown }>('GET', `/executions/${encodeURIComponent(executionId)}/result`)
  }

  listEvents(query: Record<string, string> = {}) {
    return this.request<{
      events: Array<{
        eventId: string
        type: string
        executionId?: string
        agentId?: string
        payload?: Record<string, unknown>
      }>
    }>('GET', '/events', { query })
  }

  createGroup(input: { name: string; memberBotIds: [string, ...string[]]; coordinatorBotId: string }) {
    return this.request<{ group: { groupId: string; name: string; memberBotIds: string[] } }>(
      'POST',
      '/collaboration/groups',
      { body: input },
    )
  }

  routeGroupMessage(groupId: string, message: string, requestId: string) {
    return this.request<Record<string, unknown>>(
      'POST',
      `/collaboration/groups/${encodeURIComponent(groupId)}/messages/route`,
      { body: { message, requestId } },
    )
  }

  runGroup(groupId: string) {
    return this.request<Record<string, unknown>>(
      'POST',
      `/collaboration/groups/${encodeURIComponent(groupId)}/run`,
      { body: {} },
    )
  }

  async waitForExecution(executionId: string) {
    const deadline = Date.now() + this.executionTimeoutMs
    for (;;) {
      const result = await this.getExecutionResult(executionId)
      if (result.status === 'completed' || result.status === 'failed' || result.status === 'cancelled') return result
      if (Date.now() >= deadline) throw new NoraApiError({ status: 504, code: 'execution_timeout', message: `execution ${executionId} timed out` })
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs))
    }
  }
}

const MIGRATIONS = fileURLToPath(new URL('../../migrations/', import.meta.url))
const OWNER_A = OwnerIdOf.create()
const OWNER_B = OwnerIdOf.create()
const TOKEN_A = 'token-owner-a-1234567890'
const TOKEN_B = 'token-owner-b-1234567890'

const openHosts: NoraHttpHost[] = []
const tempDirs: string[] = []

afterEach(async () => {
  while (openHosts.length > 0) await openHosts.pop()!.close()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function startHost(options: { dbPath?: string; modelProvider?: FakeModelProvider } = {}): Promise<NoraHttpHost> {
  const host = await startNoraHttpHost({
    dbPath: options.dbPath ?? ':memory:',
    migrationsDir: MIGRATIONS,
    port: 0,
    logger: () => undefined,
    authenticate: createBearerTokenAuthenticator({ [TOKEN_A]: OWNER_A, [TOKEN_B]: OWNER_B }),
    modelProvider: options.modelProvider ?? new FakeModelProvider(['Hello from Nora']),
  })
  openHosts.push(host)
  return host
}

function clientFor(host: NoraHttpHost, token: string): NoraApiClient {
  return new NoraApiClient({ baseUrl: host.baseUrl, token, pollIntervalMs: 5, executionTimeoutMs: 5000 })
}

async function expectNoraError(promise: Promise<unknown>, status: number): Promise<NoraApiError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(NoraApiError)
    const apiError = error as NoraApiError
    expect(apiError.status).toBe(status)
    return apiError
  }
  throw new Error(`expected NoraApiError with status ${status}`)
}

describe('Nora HTTP host — authentication and owner context', () => {
  it('rejects missing or invalid bearer tokens and exposes health endpoints', async () => {
    const host = await startHost()
    const health = await fetch(`${host.baseUrl}/healthz`)
    expect(health.status).toBe(200)
    const ready = await fetch(`${host.baseUrl}/readyz`)
    expect(ready.status).toBe(200)

    const missing = await fetch(`${host.baseUrl}/v1/nora/personal-bots`)
    expect(missing.status).toBe(401)
    expect(missing.headers.get('www-authenticate')).toBe('Bearer')
    const missingBody = (await missing.json()) as { error: { code: string; requestId: string } }
    expect(missingBody.error.code).toBe('unauthorized')
    expect(missingBody.error.requestId).toMatch(/^req_/)

    const invalid = await fetch(`${host.baseUrl}/v1/nora/personal-bots`, {
      headers: { authorization: 'Bearer not-a-real-token-000000' },
    })
    expect(invalid.status).toBe(401)
  })

  it('resolves the owner server-side and rejects owner fields in request bodies', async () => {
    const host = await startHost()
    const response = await fetch(`${host.baseUrl}/v1/nora/personal-bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN_A}` },
      body: JSON.stringify({ displayName: 'Injected', ownerId: OWNER_B }),
    })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.message).toMatch(/owner/i)
  })

  it('isolates bots, conversations, messages and executions between owners', async () => {
    const host = await startHost()
    const ownerA = clientFor(host, TOKEN_A)
    const ownerB = clientFor(host, TOKEN_B)

    const createdA = await ownerA.createBot({ displayName: 'Alpha Bot' })
    const createdB = await ownerB.createBot({ displayName: 'Beta Bot' })

    const listA = await ownerA.listBots()
    expect(listA.map((bot) => bot.id)).toContain(createdA.bot.id)
    expect(listA.map((bot) => bot.id)).not.toContain(createdB.bot.id)
    const listB = await ownerB.listBots()
    expect(listB.map((bot) => bot.id)).toContain(createdB.bot.id)
    expect(listB.map((bot) => bot.id)).not.toContain(createdA.bot.id)

    await expectNoraError(ownerB.getBot(createdA.bot.id), 404)

    const conversation = await ownerA.openConversation(createdA.bot.id)
    const submitted = await ownerA.submitMessage({
      botId: createdA.bot.id,
      conversationId: conversation.id,
      message: 'Owner A private message',
      requestId: 'ui_owner_a_1',
    })
    const done = await ownerA.waitForExecution(submitted.execution.executionId)
    expect(done.status).toBe('completed')

    await expectNoraError(ownerB.listMessages(conversation.id), 404)
    await expectNoraError(ownerB.getExecutionResult(submitted.execution.executionId), 404)
    await expectNoraError(ownerB.getBot(createdB.bot.id).then(() => ownerB.getBot(createdA.bot.id)), 404)
  })
})

describe('Nora HTTP host — Personal Bots and deterministic default bot', () => {
  it('creates, lists, reads and updates a bot through the real API', async () => {
    const host = await startHost()
    const client = clientFor(host, TOKEN_A)
    const created = await client.createBot({
      displayName: 'Researcher',
      description: 'Finds sources',
      metadata: { color: '#2f6bff' },
    })
    expect(created.bot.displayName).toBe('Researcher')
    expect(created.bot.metadata).toEqual({ color: '#2f6bff' })

    const fetched = await client.getBot(created.bot.id)
    expect(fetched.bot.id).toBe(created.bot.id)
    expect(fetched.bot.description).toBe('Finds sources')

    const renamed = await client.renameBot(created.bot.id, 'Research Lead')
    expect(renamed.bot.displayName).toBe('Research Lead')
    const listed = await client.listBots()
    expect(listed.find((bot) => bot.id === created.bot.id)?.displayName).toBe('Research Lead')

    const archived = await client.archiveBot(created.bot.id)
    expect(archived.bot.status).toBe('archived')
    const activeOnly = await client.listBots()
    expect(activeOnly.map((bot) => bot.id)).not.toContain(created.bot.id)
    const withArchived = await client.listBots({ includeArchived: true })
    expect(withArchived.map((bot) => bot.id)).toContain(created.bot.id)
  })

  it('ensures one persisted default bot per owner idempotently', async () => {
    const host = await startHost()
    const client = clientFor(host, TOKEN_A)
    const first = await client.ensureDefaultBot()
    const second = await client.ensureDefaultBot()
    expect(first.bot.id).toBe(second.bot.id)
    expect(first.bot.isDefault).toBe(true)
    const listed = await client.listBots()
    expect(listed.filter((bot) => bot.isDefault)).toHaveLength(1)
  })
})

describe('Nora HTTP host — chat, idempotency and persistence', () => {
  it('runs a message through Nora and keeps conversation history and idempotent replays', async () => {
    const host = await startHost({ modelProvider: new FakeModelProvider(['Hello from Nora']) })
    const client = clientFor(host, TOKEN_A)
    const bot = await client.createBot({ displayName: 'Chat Bot' })

    const conversation = await client.openConversation(bot.bot.id)
    expect(conversation.botId).toBe(bot.bot.id)
    const reopened = await client.openConversation(bot.bot.id)
    expect(reopened.id).toBe(conversation.id)

    const submitted = await client.submitMessage({
      botId: bot.bot.id,
      conversationId: conversation.id,
      message: 'Hi Nora',
      requestId: 'ui_retry_key_1',
    })
    expect(submitted.replayed).toBe(false)
    expect(submitted.userMessage.role).toBe('user')
    const result = await client.waitForExecution(submitted.execution.executionId)
    expect(result.status).toBe('completed')
    expect(result.content).toBe('Hello from Nora')

    const history = await client.listMessages(conversation.id)
    expect(history.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(history[0]?.content).toBe('Hi Nora')
    expect(history[1]?.content).toBe('Hello from Nora')

    const replay = await client.submitMessage({
      botId: bot.bot.id,
      conversationId: conversation.id,
      message: 'Hi Nora',
      requestId: 'ui_retry_key_1',
    })
    expect(replay.replayed).toBe(true)
    expect(replay.execution.executionId).toBe(submitted.execution.executionId)
    const historyAfterReplay = await client.listMessages(conversation.id)
    expect(historyAfterReplay).toHaveLength(2)
  })

  it('surfaces provider failures as a failed execution with the backend error', async () => {
    const model = new FakeModelProvider(['unused'])
    model.failNextWith(new Error('provider outage'))
    const host = await startHost({ modelProvider: model })
    const client = clientFor(host, TOKEN_A)
    const bot = await client.createBot({ displayName: 'Failing Bot' })
    const conversation = await client.openConversation(bot.bot.id)
    const submitted = await client.submitMessage({
      botId: bot.bot.id,
      conversationId: conversation.id,
      message: 'Will fail',
      requestId: 'ui_failure_1',
    })
    const result = await client.waitForExecution(submitted.execution.executionId)
    expect(result.status).toBe('failed')
    expect(JSON.stringify(result.failure)).toMatch(/provider outage|failed/i)
    const history = await client.listMessages(conversation.id)
    expect(history.map((message) => message.role)).toEqual(['user'])
  })

  it('persists bots, conversations, messages and execution results across a host restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-http-host-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'nora.sqlite')

    const firstHost = await startHost({ dbPath })
    const firstClient = clientFor(firstHost, TOKEN_A)
    const bot = await firstClient.createBot({ displayName: 'Durable Bot' })
    const conversation = await firstClient.openConversation(bot.bot.id)
    const submitted = await firstClient.submitMessage({
      botId: bot.bot.id,
      conversationId: conversation.id,
      message: 'Remember me',
      requestId: 'ui_durable_1',
    })
    const done = await firstClient.waitForExecution(submitted.execution.executionId)
    expect(done.status).toBe('completed')
    await firstHost.close()
    openHosts.splice(openHosts.indexOf(firstHost), 1)

    const secondHost = await startHost({ dbPath })
    const secondClient = clientFor(secondHost, TOKEN_A)
    const bots = await secondClient.listBots()
    expect(bots.map((candidate) => candidate.id)).toContain(bot.bot.id)
    const reopenedConversation = await secondClient.openConversation(bot.bot.id)
    expect(reopenedConversation.id).toBe(conversation.id)
    const history = await secondClient.listMessages(reopenedConversation.id)
    expect(history.map((message) => message.content)).toEqual(['Remember me', 'Hello from Nora'])
    const persistedResult = await secondClient.getExecutionResult(submitted.execution.executionId)
    expect(persistedResult.status).toBe('completed')
    expect(persistedResult.content).toBe('Hello from Nora')
  })

  it('binds messages to the selected bot and does not leak history between bots', async () => {
    const host = await startHost({ modelProvider: new FakeModelProvider(['Bot reply']) })
    const client = clientFor(host, TOKEN_A)
    const first = await client.createBot({ displayName: 'First Bot' })
    const second = await client.createBot({ displayName: 'Second Bot' })

    const firstConversation = await client.openConversation(first.bot.id)
    const submitted = await client.submitMessage({
      botId: first.bot.id,
      conversationId: firstConversation.id,
      message: 'Only for the first bot',
      requestId: 'ui_bot_isolation_1',
    })
    const done = await client.waitForExecution(submitted.execution.executionId)
    expect(done.status).toBe('completed')

    const firstHistory = await client.listMessages(firstConversation.id)
    expect(firstHistory.every((message) => message.botId === first.bot.id)).toBe(true)
    expect(firstHistory.map((message) => message.content)).toEqual(['Only for the first bot', 'Bot reply'])

    const secondConversation = await client.openConversation(second.bot.id)
    expect(secondConversation.id).not.toBe(firstConversation.id)
    expect(secondConversation.botId).toBe(second.bot.id)
    const secondHistory = await client.listMessages(secondConversation.id)
    expect(secondHistory).toHaveLength(0)
  })

  it('rejects malformed JSON with a structured error', async () => {
    const host = await startHost()
    const response = await fetch(`${host.baseUrl}/v1/nora/personal-bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN_A}` },
      body: '{bad json',
    })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; requestId: string } }
    expect(body.error.code).toBe('invalid_json')
    expect(body.error.requestId).toMatch(/^req_/)
  })
})

describe('Nora HTTP host — scoped event stream', () => {
  it('scopes events by bot, conversation, group and owner so activity never leaks between bots or groups', async () => {
    const host = await startHost({
      modelProvider: new FakeModelProvider(['Alpha reply', 'Beta reply', 'Beta group reply', 'Gamma group reply']),
    })
    const ownerA = clientFor(host, TOKEN_A)
    const ownerB = clientFor(host, TOKEN_B)

    const alpha = await ownerA.createBot({ displayName: 'Audit Alpha' })
    const beta = await ownerA.createBot({ displayName: 'Audit Beta' })
    const gamma = await ownerA.createBot({ displayName: 'Audit Gamma' })
    const delta = await ownerA.createBot({ displayName: 'Audit Delta' })

    const alphaConversation = await ownerA.openConversation(alpha.bot.id)
    const alphaSubmitted = await ownerA.submitMessage({
      botId: alpha.bot.id,
      conversationId: alphaConversation.id,
      message: 'Alpha private task',
      requestId: 'scope_alpha_1',
    })
    expect((await ownerA.waitForExecution(alphaSubmitted.execution.executionId)).status).toBe('completed')

    const betaConversation = await ownerA.openConversation(beta.bot.id)
    const betaSubmitted = await ownerA.submitMessage({
      botId: beta.bot.id,
      conversationId: betaConversation.id,
      message: 'Beta private task',
      requestId: 'scope_beta_1',
    })
    expect((await ownerA.waitForExecution(betaSubmitted.execution.executionId)).status).toBe('completed')

    const groupOne = await ownerA.createGroup({
      name: 'Scoped Group One',
      memberBotIds: [alpha.bot.id, beta.bot.id],
      coordinatorBotId: alpha.bot.id,
    })
    await ownerA.routeGroupMessage(groupOne.group.groupId, '@Audit Beta handle group one', 'scope_group_one_1')
    const groupOneRun = await ownerA.runGroup(groupOne.group.groupId)
    expect(groupOneRun['status']).toBe('completed')

    const groupTwo = await ownerA.createGroup({
      name: 'Scoped Group Two',
      memberBotIds: [gamma.bot.id, delta.bot.id],
      coordinatorBotId: gamma.bot.id,
    })
    await ownerA.routeGroupMessage(groupTwo.group.groupId, '@Audit Gamma handle group two', 'scope_group_two_1')
    const groupTwoRun = await ownerA.runGroup(groupTwo.group.groupId)
    expect(groupTwoRun['status']).toBe('completed')

    const allEvents = await ownerA.listEvents({ limit: '500' })
    expect(allEvents.events.length).toBeGreaterThan(0)

    const alphaEvents = await ownerA.listEvents({ limit: '500', botId: alpha.bot.id })
    expect(alphaEvents.events.length).toBeGreaterThan(0)
    expect(alphaEvents.events.some((event) => event.executionId === alphaSubmitted.execution.executionId)).toBe(true)
    expect(alphaEvents.events.some((event) => event.executionId === betaSubmitted.execution.executionId)).toBe(false)
    expect(alphaEvents.events.every((event) => event.payload?.['botId'] !== beta.bot.id)).toBe(true)

    const betaEvents = await ownerA.listEvents({ limit: '500', botId: beta.bot.id })
    expect(betaEvents.events.length).toBeGreaterThan(0)
    expect(betaEvents.events.some((event) => event.executionId === betaSubmitted.execution.executionId)).toBe(true)
    expect(betaEvents.events.some((event) => event.executionId === alphaSubmitted.execution.executionId)).toBe(false)

    const alphaConversationEvents = await ownerA.listEvents({
      limit: '500',
      conversationId: alphaConversation.id,
    })
    expect(alphaConversationEvents.events.some((event) => event.executionId === alphaSubmitted.execution.executionId)).toBe(true)
    expect(alphaConversationEvents.events.some((event) => event.executionId === betaSubmitted.execution.executionId)).toBe(false)

    const groupOneEvents = await ownerA.listEvents({ limit: '500', groupId: groupOne.group.groupId })
    expect(groupOneEvents.events.length).toBeGreaterThan(0)
    const groupOneExecutionIds = new Set(
      groupOneEvents.events
        .map((event) => event.executionId)
        .filter((value): value is string => typeof value === 'string'),
    )
    expect(groupOneExecutionIds.size).toBeGreaterThan(0)
    expect(groupOneExecutionIds.has(betaSubmitted.execution.executionId)).toBe(false)

    const groupTwoEvents = await ownerA.listEvents({ limit: '500', groupId: groupTwo.group.groupId })
    expect(groupTwoEvents.events.length).toBeGreaterThan(0)
    const groupTwoExecutionIds = new Set(
      groupTwoEvents.events
        .map((event) => event.executionId)
        .filter((value): value is string => typeof value === 'string'),
    )
    expect(groupTwoExecutionIds.size).toBeGreaterThan(0)
    for (const executionId of groupOneExecutionIds) expect(groupTwoExecutionIds.has(executionId)).toBe(false)
    for (const executionId of groupTwoExecutionIds) expect(groupOneExecutionIds.has(executionId)).toBe(false)

    const ownerBGroupEvents = await ownerB.listEvents({ limit: '500', groupId: groupOne.group.groupId })
    expect(ownerBGroupEvents.events).toHaveLength(0)
    const ownerBConversationEvents = await ownerB.listEvents({
      limit: '500',
      conversationId: alphaConversation.id,
    })
    expect(ownerBConversationEvents.events).toHaveLength(0)
    await expect(ownerB.listEvents({ limit: '500', botId: alpha.bot.id })).rejects.toBeInstanceOf(NoraApiError)
  })
})
