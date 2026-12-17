/**
 * HTTP host for the existing Nora application APIs (Personal Bots,
 * Conversations/Executions and Factory). The host owns transport concerns
 * only: bearer authentication resolved server-side into an owner context,
 * JSON body limits, structured request logs with request ids, error
 * projection and graceful shutdown. Business rules stay in the application
 * APIs/services; persistence is the SQLite composition with migrations.
 */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PersonalBotApi } from '../../application/api/personal-bot-api.js'
import { NoraCollaborationApi } from '../../application/api/nora-collaboration-api.js'
import type { NoraExecutionMethod, NoraExecutionRoutes } from '../../application/api/nora-execution-api.js'
import { NoraError, redactSecrets } from '../../domain/errors.js'
import {
  isIdOfKind,
  type BotId,
  type ConversationId,
  type ExecutionId,
  type GroupId,
  type OwnerId,
} from '../../domain/identifiers.js'
import type { ModelProvider } from '../../engine/contracts/model-provider.js'
import { DEFAULT_ENGINE_CONFIGURATION } from '../../engine/contracts/engine-configuration.js'
import type { ToolProvider } from '../../engine/contracts/tool-provider.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../composition/compose-sqlite-backend.js'
import { StormToolProvider } from '../tools/storm-tool-provider.js'
import { handleNoraMcpMessage } from './nora-mcp-endpoint.js'

export const NORA_API_PREFIX = '/v1/nora'
const DEFAULT_PORT = 8788
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

export type NoraHttpAuthentication = (request: IncomingMessage) => Promise<OwnerId | null> | OwnerId | null

export interface NoraHttpLogEntry {
  readonly ts: string
  readonly level: 'info' | 'error'
  readonly event: string
  readonly requestId?: string
  readonly method?: string
  readonly path?: string
  readonly status?: number
  readonly durationMs?: number
  readonly ownerId?: string
  readonly error?: { readonly name: string; readonly code?: string; readonly message: string }
}

export type NoraHttpLogger = (entry: NoraHttpLogEntry) => void

export interface NoraHttpHostOptions {
  /** SQLite file path or ':memory:' (tests). */
  readonly dbPath: string
  /** Migrations directory; defaults to agent-max/migrations. */
  readonly migrationsDir?: string
  readonly authenticate: NoraHttpAuthentication
  readonly modelProvider?: ModelProvider
  readonly availableModels?: readonly string[]
  readonly toolProvider?: ToolProvider
  readonly host?: string
  readonly port?: number
  readonly logger?: NoraHttpLogger
  readonly maxBodyBytes?: number
  /** Per-execution duration budget in ms; defaults to the engine default (60s). */
  readonly executionBudgetMs?: number
  readonly now?: () => string
}

export interface NoraHttpHost {
  readonly server: Server
  readonly backend: ComposedSqliteBackend
  readonly host: string
  readonly port: number
  readonly baseUrl: string
  close(): Promise<void>
}

class HostHttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'HostHttpError'
    this.status = status
    this.code = code
  }
}

/**
 * Maps bearer tokens to owner ids. Tokens are compared through fixed-length
 * SHA-256 digests so lookups do not leak token length or prefix timing.
 */
export function createBearerTokenAuthenticator(tokens: Readonly<Record<string, string>>): NoraHttpAuthentication {
  const entries = Object.entries(tokens).map(([token, ownerId]) => {
    if (token.length < 16) throw new Error('NORA auth token must be at least 16 characters')
    if (!isIdOfKind(ownerId, 'owner')) {
      throw new Error(`NORA token owner must be an own_ id (received "${String(ownerId as unknown).slice(0, 12)}")`)
    }
    return {
      digest: createHash('sha256').update(token, 'utf8').digest(),
      ownerId: ownerId as OwnerId,
    }
  })
  if (entries.length === 0) throw new Error('NORA_API_TOKENS must contain at least one token')
  return (request) => {
    const header = request.headers.authorization
    if (typeof header !== 'string') return null
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
    if (match === null) return null
    const presented = createHash('sha256').update(match[1]!, 'utf8').digest()
    let resolved: OwnerId | null = null
    for (const entry of entries) {
      if (timingSafeEqual(presented, entry.digest)) resolved = entry.ownerId
    }
    return resolved
  }
}

/** Reads NORA_API_TOKENS (JSON object: token -> own_ id). Missing config denies every request. */
export function createEnvAuthenticator(env: Record<string, string | undefined> = process.env): NoraHttpAuthentication {
  const raw = env['NORA_API_TOKENS']
  if (raw === undefined || raw.trim().length === 0) return () => null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('NORA_API_TOKENS must be a JSON object mapping token -> owner id')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('NORA_API_TOKENS must be a JSON object mapping token -> owner id')
  }
  const tokens: Record<string, string> = {}
  for (const [token, ownerId] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof ownerId !== 'string') throw new Error('NORA_API_TOKENS owner ids must be strings')
    tokens[token] = ownerId
  }
  return createBearerTokenAuthenticator(tokens)
}

function defaultMigrationsDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../migrations')
}

function defaultLogger(entry: NoraHttpLogEntry): void {
  const line = JSON.stringify(entry)
  if (entry.level === 'error') console.error(line)
  else console.log(line)
}

function statusForNoraError(error: NoraError): number {
  switch (error.category) {
    case 'validation':
      return 400
    case 'agent_not_found':
    case 'execution_not_found':
    case 'resource_not_found':
      return 404
    case 'invalid_state_transition':
    case 'cancellation':
      return 409
    case 'provider_error':
    case 'tool_error':
      return 502
    case 'timeout':
      return 504
    case 'resource_limit':
      return 429
    case 'persistence_error':
      return 503
    case 'configuration':
    case 'internal_engine_error':
      return 500
  }
}

async function readJsonBody(request: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > maxBodyBytes) {
      throw new HostHttpError(413, 'payload_too_large', `request body exceeds ${maxBodyBytes} bytes`)
    }
    chunks.push(buffer)
  }
  if (size === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new HostHttpError(400, 'invalid_json', 'request body must be valid JSON')
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-request-id': requestId,
    ...extraHeaders,
  })
  response.end(body)
}

function queryOf(url: URL): Record<string, string> | undefined {
  if (url.searchParams.size === 0) return undefined
  const query: Record<string, string> = {}
  for (const [key, value] of url.searchParams.entries()) query[key] = value
  return query
}

function methodOf(request: IncomingMessage): string {
  return (request.method ?? 'GET').toUpperCase()
}

function requestIdOf(request: IncomingMessage): string {
  const header = request.headers['x-request-id']
  if (typeof header === 'string' && REQUEST_ID_PATTERN.test(header)) return header
  return `req_${randomUUID()}`
}

function subpathAfter(pathname: string, prefix: string): string | null {
  if (pathname === prefix) return '/'
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length)
  return null
}

export async function startNoraHttpHost(options: NoraHttpHostOptions): Promise<NoraHttpHost> {
  const logger = options.logger ?? defaultLogger
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const backend = composeSqliteBackend({
    filePath: options.dbPath,
    migrationsDir: options.migrationsDir ?? defaultMigrationsDir(),
    ...(options.modelProvider !== undefined && { modelProvider: options.modelProvider }),
    ...(options.availableModels !== undefined && { modelSelection: { availableModels: options.availableModels } }),
    ...(options.toolProvider !== undefined && { toolProvider: options.toolProvider }),
    ...(options.now !== undefined && { now: options.now }),
    ...(options.executionBudgetMs !== undefined && {
      runtimeOptions: {
        executionBudget: { maxDurationMs: options.executionBudgetMs },
        // The runtime default model timeout (60s) is shorter than a FreePi CLI
        // turn; tie it to the execution budget so a valid turn can finish.
        modelTimeoutMs: Math.max(60_000, Math.floor(options.executionBudgetMs * 0.75)),
      },
      configuration: {
        ...DEFAULT_ENGINE_CONFIGURATION,
        defaultExecutionTimeoutMs: Math.max(DEFAULT_ENGINE_CONFIGURATION.defaultExecutionTimeoutMs, options.executionBudgetMs + 30_000),
      },
    }),
  })
  const personalBotApi = new PersonalBotApi(backend.personalBots)
  const collaborationApi = new NoraCollaborationApi(backend.collaboration)

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const startedAt = Date.now()
    const requestId = requestIdOf(request)
    const method = methodOf(request)
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://localhost')
    } catch {
      sendJson(response, 400, { error: { code: 'invalid_request', message: 'invalid request url', requestId } }, requestId)
      return
    }
    const pathname = url.pathname
    let ownerId: OwnerId | null = null
    let status = 500
    let errorEntry: NoraHttpLogEntry['error']
    let responseHeaders: Record<string, string> = {}

    try {
      if (pathname === '/healthz') {
        status = 200
        sendJson(response, 200, { status: 'ok' }, requestId)
        return
      }
      if (pathname === '/readyz') {
        status = 200
        sendJson(response, 200, { status: 'ready' }, requestId)
        return
      }
      if (pathname !== NORA_API_PREFIX && !pathname.startsWith(`${NORA_API_PREFIX}/`)) {
        throw new HostHttpError(404, 'not_found', 'unknown route')
      }

      const resolved = await options.authenticate(request)
      if (resolved === null || !isIdOfKind(resolved, 'owner')) {
        responseHeaders = { 'www-authenticate': 'Bearer' }
        throw new HostHttpError(401, 'unauthorized', 'valid bearer token required')
      }
      ownerId = resolved as OwnerId

      const body = await readJsonBody(request, maxBodyBytes)
      const query = queryOf(url)
      const apiPath = subpathAfter(pathname, NORA_API_PREFIX)
      if (apiPath === null) throw new HostHttpError(404, 'not_found', 'unknown route')

      if (apiPath === '/mcp') {
        if (method !== 'POST') {
          throw new HostHttpError(405, 'method_not_allowed', 'MCP endpoint accepts POST only')
        }
        const handled = await handleNoraMcpMessage(
          {
            runtime: backend.runtime,
            ...(backend.toolProvider !== undefined && { toolProvider: backend.toolProvider }),
          },
          ownerId,
          body,
        )
        if (handled === null) {
          status = 202
          response.writeHead(202, responseHeaders)
          response.end()
          return
        }
        status = 200
        sendJson(response, 200, handled, requestId)
        return
      }

      if (apiPath === '/models' && method === 'GET') {
        const configured = backend.modelSelection?.availableModels ?? []
        const models: string[] = []
        for (const raw of configured) {
          if (typeof raw !== 'string') continue
          const route = /^freepi:[a-z0-9][a-z0-9._-]*$/i.exec(raw.trim())
          if (route === null) continue
          const normalized = `freepi:${raw.trim().slice('freepi:'.length).toLowerCase()}`
          if (!models.includes(normalized)) models.push(normalized)
        }
        status = 200
        sendJson(
          response,
          200,
          {
            models,
            state: models.length > 0 ? 'available' : 'unavailable',
            ...(models.length === 0 && { message: 'FreePi model catalog is unavailable' }),
          },
          requestId,
        )
        return
      }

      if (apiPath === '/events' && method === 'GET') {
        const limitRaw = query?.['limit']
        const limit = typeof limitRaw === 'string' && /^\d+$/.test(limitRaw) ? Math.min(Number(limitRaw), 500) : 200
        const afterRaw = query?.['after']
        const after = typeof afterRaw === 'string' && afterRaw.length > 0 ? afterRaw : undefined
        const param = (name: string): string | undefined => {
          const value = query?.[name]
          return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
        }
        const botId = param('botId')
        const groupId = param('groupId')
        const conversationId = param('conversationId')
        const executionId = param('executionId')
        const payloadOf = (event: { readonly payload?: unknown }): Record<string, unknown> =>
          typeof event.payload === 'object' && event.payload !== null
            ? (event.payload as Record<string, unknown>)
            : {}
        let all = await backend.eventRecordStore.listByOwner(ownerId)
        if (botId !== undefined) {
          const bot = await backend.personalBots.getBot(botId as BotId, ownerId)
          const ownedExecutions = await backend.executionStore.listByOwner(ownerId)
          const botExecutionIds = new Set(
            ownedExecutions
              .filter((record) => record.agentId === bot.bot.agentId)
              .map((record) => String(record.executionId)),
          )
          all = all.filter((event) => {
            if (event.agentId === bot.bot.agentId) return true
            if (event.executionId !== undefined && botExecutionIds.has(String(event.executionId))) return true
            const payload = payloadOf(event)
            return (
              payload['botId'] === botId ||
              (typeof payload['agentId'] === 'string' && payload['agentId'] === bot.bot.agentId)
            )
          })
        }
        if (conversationId !== undefined) {
          const conversation = await backend.conversationStore.get(conversationId as ConversationId, ownerId)
          if (conversation === null) {
            all = []
          } else {
            const ownedExecutions = await backend.executionStore.listByOwner(ownerId)
            const conversationExecutionIds = new Set(
              ownedExecutions
                .filter(
                  (record) =>
                    record.conversationId !== undefined && String(record.conversationId) === conversationId,
                )
                .map((record) => String(record.executionId)),
            )
            all = all.filter(
              (event) =>
                (event.executionId !== undefined &&
                  conversationExecutionIds.has(String(event.executionId))) ||
                payloadOf(event)['conversationId'] === conversationId,
            )
          }
        }
        if (groupId !== undefined) {
          const group = await backend.collaborationStore.getGroup(groupId as GroupId, ownerId)
          if (group === null) {
            all = []
          } else {
            const ownedExecutions = await backend.executionStore.listByOwner(ownerId)
            const groupPrefix = `group:${groupId}:`
            const planPrefix = `group-plan:${groupId}:`
            const groupExecutionIds = new Set(
              ownedExecutions
                .filter((record) => {
                  if (typeof record.requestId !== 'string') return false
                  return record.requestId.startsWith(groupPrefix) || record.requestId.startsWith(planPrefix)
                })
                .map((record) => String(record.executionId)),
            )
            const delegations = await backend.collaborationStore.listDelegations(ownerId)
            for (const delegation of delegations) {
              if (delegation.executionId === undefined) continue
              if (
                typeof delegation.idempotencyKey === 'string' &&
                delegation.idempotencyKey.startsWith(groupPrefix)
              ) {
                groupExecutionIds.add(String(delegation.executionId))
              } else if (
                delegation.parentExecutionId !== undefined &&
                groupExecutionIds.has(String(delegation.parentExecutionId))
              ) {
                groupExecutionIds.add(String(delegation.executionId))
              }
            }
            let changed = true
            while (changed) {
              changed = false
              for (const record of ownedExecutions) {
                if (groupExecutionIds.has(String(record.executionId))) continue
                const parent = record.parentExecutionId !== undefined ? String(record.parentExecutionId) : undefined
                const root = record.lineageRootId !== undefined ? String(record.lineageRootId) : undefined
                if (
                  (parent !== undefined && groupExecutionIds.has(parent)) ||
                  (root !== undefined && groupExecutionIds.has(root))
                ) {
                  groupExecutionIds.add(String(record.executionId))
                  changed = true
                }
              }
            }
            all = all.filter(
              (event) =>
                (event.executionId !== undefined && groupExecutionIds.has(String(event.executionId))) ||
                payloadOf(event)['groupId'] === groupId,
            )
          }
        }
        if (executionId !== undefined) {
          const execution = await backend.executionStore.get(executionId as ExecutionId, ownerId)
          if (execution === null) {
            all = []
          } else {
            all = all.filter(
              (event) => event.executionId !== undefined && String(event.executionId) === executionId,
            )
          }
        }
        const filtered = after === undefined ? all : all.filter((event) => event.eventId > after)
        const events = filtered.slice(-limit)
        status = 200
        sendJson(response, 200, { events }, requestId)
        return
      }

      if (apiPath === '/tools' && method === 'GET') {
        const provider = backend.toolProvider
        if (provider === undefined) {
          throw new HostHttpError(503, 'configuration_error', 'no tool provider is configured for this host')
        }
        let tools: readonly { toolId: string; description: string; inputSchema: Readonly<Record<string, unknown>>; requiresApproval: boolean }[]
        if (provider instanceof StormToolProvider) {
          const descriptors = await provider.refresh({ ownerId })
          tools = descriptors.map((descriptor) => ({
            toolId: descriptor.toolId,
            description: descriptor.description,
            inputSchema: descriptor.inputSchema,
            requiresApproval: descriptor.permissionMetadata?.requiresApproval === true,
          }))
        } else {
          tools = provider.listTools().map((descriptor) => ({
            toolId: descriptor.toolId,
            description: descriptor.description,
            inputSchema: descriptor.inputSchema,
            requiresApproval: descriptor.permissionMetadata?.requiresApproval === true,
          }))
        }
        status = 200
        sendJson(response, 200, { tools }, requestId)
        return
      }

      const botsPath = subpathAfter(apiPath, '/personal-bots')
      if (botsPath !== null) {
        if (method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'PUT' && method !== 'DELETE') {
          throw new HostHttpError(405, 'method_not_allowed', `method ${method} is not allowed`)
        }
        const handled = await personalBotApi.handle(
          {
            method: method as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
            path: botsPath,
            ...(body !== undefined && { body }),
            ...(query !== undefined && { query }),
          },
          { ownerId },
        )
        status = handled.status
        sendJson(response, handled.status, handled.result, requestId)
        return
      }

      if (apiPath === '/conversations' || apiPath.startsWith('/conversations/') || apiPath === '/executions' || apiPath.startsWith('/executions/')) {
        if (method !== 'GET' && method !== 'POST') {
          throw new HostHttpError(405, 'method_not_allowed', `method ${method} is not allowed`)
        }
        const routes: NoraExecutionRoutes = {
          method: method as NoraExecutionMethod,
          path: apiPath,
          ...(body !== undefined && { body }),
          ...(query !== undefined && { query }),
        }
        const handled = await backend.api.handle(routes, { ownerId })
        status = handled.status
        sendJson(response, handled.status, handled.result, requestId)
        return
      }

      const collaborationPath = subpathAfter(apiPath, '/collaboration')
      if (collaborationPath !== null) {
        if (method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
          throw new HostHttpError(405, 'method_not_allowed', `method ${method} is not allowed`)
        }
        const handled = await collaborationApi.handle(ownerId, {
          method,
          path: `/collaboration${collaborationPath}`,
          ...(body !== undefined && { body }),
          ...(query !== undefined && { query }),
        })
        status = handled.status
        sendJson(response, handled.status, handled.result, requestId)
        return
      }

      const factoryPath = subpathAfter(apiPath, '/factory')
      if (factoryPath !== null) {
        if (method !== 'GET' && method !== 'POST') {
          throw new HostHttpError(405, 'method_not_allowed', `method ${method} is not allowed`)
        }
        const handled = await backend.factoryApi.handle(
          {
            method: method as 'GET' | 'POST',
            path: factoryPath,
            ...(body !== undefined && { body }),
            ...(query !== undefined && { query }),
          },
          { ownerId },
        )
        status = handled.status
        sendJson(response, handled.status, handled.result, requestId)
        return
      }

      throw new HostHttpError(404, 'not_found', 'unknown route')
    } catch (error) {
      if (error instanceof HostHttpError) {
        status = error.status
        errorEntry = { name: error.name, code: error.code, message: error.message }
        sendJson(
          response,
          status,
          { error: { code: error.code, message: error.message, requestId } },
          requestId,
          responseHeaders,
        )
      } else if (error instanceof NoraError) {
        status = statusForNoraError(error)
        errorEntry = { name: error.name, code: error.code, message: error.message }
        sendJson(
          response,
          status,
          {
            error: {
              code: error.code,
              category: error.category,
              message: error.message,
              retryability: error.retryability,
              requestId,
              ...(error.executionId !== undefined && { executionId: error.executionId }),
              ...(error.correlationId !== undefined && { correlationId: error.correlationId }),
            },
          },
          requestId,
          responseHeaders,
        )
      } else {
        status = 500
        const rawMessage = error instanceof Error ? error.message : String(error)
        const safeMessage = redactSecrets(rawMessage)
        errorEntry = {
          name: error instanceof Error ? error.name : 'Error',
          code: 'internal_error',
          message: safeMessage,
        }
        sendJson(
          response,
          500,
          { error: { code: 'internal_error', message: 'internal server error', requestId } },
          requestId,
          responseHeaders,
        )
      }
    } finally {
      const entry: NoraHttpLogEntry = {
        ts: new Date().toISOString(),
        level: status >= 500 ? 'error' : 'info',
        event: 'http.request',
        requestId,
        method,
        path: pathname,
        status,
        durationMs: Date.now() - startedAt,
        ...(ownerId !== null && { ownerId }),
        ...(errorEntry !== undefined && { error: errorEntry }),
      }
      logger(entry)
    }
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: { code: 'internal_error', message: 'internal server error' } }, requestIdOf(request))
      } else {
        response.end()
      }
    })
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000

  const host = options.host ?? DEFAULT_HOST
  const wantedPort = options.port ?? DEFAULT_PORT
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(wantedPort, host, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })
  const address = server.address() as AddressInfo

  return {
    server,
    backend,
    host,
    port: address.port,
    baseUrl: `http://${host}:${address.port}`,
    close: async () => {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      })
      backend.close()
    },
  }
}
