/**
 * Nora Execution application API (AMX-P3-001 §8, §9). The narrow, typed
 * boundary between any host (HTTP route, CLI, UI) and the conversation /
 * execution services. Owners always come from the authenticated context —
 * an owner field in a request body is rejected.
 */

import type { Conversation } from '../../domain/conversations/conversation.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import { NoraError, validationError } from '../../domain/errors.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { isIdOfKind } from '../../domain/identifiers.js'
import type { ConversationService } from '../conversations/conversation-service.js'
import type { NoraExecutionService, SubmitMessageResult } from '../execution/nora-execution-service.js'

export type NoraExecutionMethod = 'GET' | 'POST'

export interface NoraExecutionRoutes {
  readonly method: NoraExecutionMethod
  readonly path: string
  readonly body?: unknown
  readonly query?: Record<string, string>
}

export interface NoraExecutionApiContext {
  readonly ownerId: OwnerId
}

export interface NoraRouteContext {
  readonly params: Readonly<Record<string, string>>
  readonly query: Readonly<Record<string, string>> | undefined
  readonly body: Record<string, unknown>
  readonly ownerId: OwnerId
}

export interface NoraRouteDefinition {
  readonly method: NoraExecutionMethod
  readonly pattern: string
  readonly handler: (context: NoraRouteContext) => Promise<{ status: number; result: unknown }>
}

export interface NoraRouteMatch {
  readonly route: NoraRouteDefinition
  readonly params: Readonly<Record<string, string>>
}

function splitPath(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0)
}

function matchPathPattern(
  pattern: readonly string[],
  segments: readonly string[],
): Readonly<Record<string, string>> | null {
  if (pattern.length !== segments.length) return null
  const params: Record<string, string> = {}
  for (let index = 0; index < pattern.length; index += 1) {
    const expected = pattern[index] as string
    const actual = segments[index] as string
    if (expected.startsWith(':')) {
      const name = expected.slice(1)
      if (name.length === 0 || actual.length === 0) return null
      params[name] = actual
    } else if (expected !== actual) {
      return null
    }
  }
  return params
}

function parameterCount(pattern: string): number {
  return splitPath(pattern).filter((segment) => segment.startsWith(':')).length
}

/** Static routes (fewer path parameters) are always tried before parametric ones. */
function orderRoutes(routes: readonly NoraRouteDefinition[]): readonly NoraRouteDefinition[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort((a, b) => parameterCount(a.route.pattern) - parameterCount(b.route.pattern) || a.index - b.index)
    .map(({ route }) => route)
}

export function matchNoraRoute(
  routes: readonly NoraRouteDefinition[],
  method: NoraExecutionMethod,
  path: string,
): NoraRouteMatch | null {
  const segments = splitPath(path)
  for (const route of orderRoutes(routes)) {
    if (route.method !== method) continue
    const params = matchPathPattern(splitPath(route.pattern), segments)
    if (params !== null) return { route, params }
  }
  return null
}

export class NoraExecutionApi {
  private readonly conversations: ConversationService
  private readonly executions: NoraExecutionService
  private readonly routes: readonly NoraRouteDefinition[]

  constructor(deps: { readonly conversations: ConversationService; readonly executions: NoraExecutionService }) {
    this.conversations = deps.conversations
    this.executions = deps.executions
    this.routes = orderRoutes(this.buildRoutes())
  }

  private assertId(value: unknown, kind: 'bot' | 'conversation' | 'execution'): string {
    if (!isIdOfKind(value, kind)) {
      throw validationError(`${kind}Id: "${String(value).slice(0, 24)}" is not a valid ${kind} id`)
    }
    return value
  }

  private assertNoOwnerInBody(body: unknown): void {
    if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
      for (const key of ['ownerId', 'owner_id', 'owner']) {
        if (key in (body as Record<string, unknown>)) {
          throw new NoraError({
            category: 'validation',
            message: `"${key}" cannot be supplied in a request body; the owner comes from the authenticated context`,
          })
        }
      }
    }
  }

  private pathParam(
    params: Readonly<Record<string, string>>,
    name: string,
    kind: 'bot' | 'conversation' | 'execution',
  ): string {
    const value = params[name]
    if (value === undefined) {
      throw validationError(`${name}: missing route parameter`)
    }
    return this.assertId(value, kind)
  }

  private buildRoutes(): readonly NoraRouteDefinition[] {
    return [
      {
        method: 'POST',
        pattern: '/conversations',
        handler: async ({ ownerId, body }) => {
          const botId = this.assertId(body['botId'], 'bot') as BotId
          const conversation = await this.conversations.createConversation({
            ownerId,
            botId,
            ...(body['title'] !== undefined && { title: requireString(body, 'title') }),
          })
          return { status: 201, result: { conversation: toConversationDto(conversation) } }
        },
      },
      {
        method: 'GET',
        pattern: '/conversations',
        handler: async ({ ownerId, query }) => {
          const rawBotId = query?.['botId']
          const includeArchived = query?.['includeArchived'] === 'true'
          const conversations = await this.conversations.listConversations(ownerId, {
            ...(rawBotId !== undefined && { botId: this.assertId(rawBotId, 'bot') as BotId }),
            ...(includeArchived && { includeArchived: true }),
          })
          return { status: 200, result: { conversations: conversations.map(toConversationDto) } }
        },
      },
      {
        method: 'GET',
        pattern: '/conversations/:conversationId',
        handler: async ({ ownerId, params }) => {
          const conversationId = this.pathParam(params, 'conversationId', 'conversation') as ConversationId
          const conversation = await this.conversations.getConversation(conversationId, ownerId)
          return { status: 200, result: { conversation: toConversationDto(conversation) } }
        },
      },
      {
        method: 'GET',
        pattern: '/conversations/:conversationId/messages',
        handler: async ({ ownerId, params, query }) => {
          const conversationId = this.pathParam(params, 'conversationId', 'conversation') as ConversationId
          const rawLimit = query?.['limit']
          let limit: number | undefined
          if (rawLimit !== undefined) {
            const parsed = Number(rawLimit)
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
              throw validationError('limit: must be an integer between 1 and 500')
            }
            limit = parsed
          }
          const messages = await this.conversations.getHistory(
            conversationId,
            ownerId,
            limit !== undefined ? { limit } : undefined,
          )
          return { status: 200, result: { messages } }
        },
      },
      {
        method: 'POST',
        pattern: '/executions',
        handler: async ({ ownerId, body }) => {
          const botId = this.assertId(body['botId'], 'bot') as BotId
          const rawMessage = body['message'] !== undefined ? body['message'] : body['content']
          if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
            throw validationError('message: must be a non-empty string')
          }
          const conversationId =
            body['conversationId'] !== undefined
              ? (this.assertId(body['conversationId'], 'conversation') as ConversationId)
              : undefined
          const requestId = body['requestId'] !== undefined ? requireString(body, 'requestId') : undefined
          const submitted = await this.executions.submitMessage({
            ownerId,
            botId,
            message: rawMessage,
            ...(conversationId !== undefined && { conversationId }),
            ...(requestId !== undefined && { requestId }),
          })
          return { status: 201, result: toSubmitResult(submitted) }
        },
      },
      {
        method: 'GET',
        pattern: '/executions/:executionId',
        handler: async ({ ownerId, params }) => {
          const executionId = this.pathParam(
            params,
            'executionId',
            'execution',
          ) as Parameters<typeof this.executions.getExecutionStatus>[0]
          const execution = await this.executions.getExecutionStatus(executionId, ownerId)
          return { status: 200, result: { execution: toExecutionDto(execution) } }
        },
      },
      {
        method: 'GET',
        pattern: '/executions/:executionId/result',
        handler: async ({ ownerId, params }) => {
          const executionId = this.pathParam(
            params,
            'executionId',
            'execution',
          ) as Parameters<typeof this.executions.getExecutionResult>[0]
          const result = await this.executions.getExecutionResult(executionId, ownerId)
          return { status: 200, result }
        },
      },
      {
        method: 'POST',
        pattern: '/executions/:executionId/cancel',
        handler: async ({ ownerId, params }) => {
          const executionId = this.pathParam(
            params,
            'executionId',
            'execution',
          ) as Parameters<typeof this.executions.cancelExecution>[0]
          const execution = await this.executions.cancelExecution(executionId, ownerId)
          return { status: 200, result: { execution: toExecutionDto(execution) } }
        },
      },
    ]
  }

  async handle(routes: NoraExecutionRoutes, context: NoraExecutionApiContext): Promise<{ status: number; result: unknown }> {
    this.assertNoOwnerInBody(routes.body)
    const body = routes.body === undefined ? {} : bodyAsObject(routes.body)
    const matched = matchNoraRoute(this.routes, routes.method, routes.path)
    if (matched === null) {
      throw new NoraError({
        category: 'validation',
        message: `unsupported execution operation: ${routes.method} ${routes.path}`,
      })
    }
    return matched.route.handler({
      params: matched.params,
      query: routes.query,
      body,
      ownerId: context.ownerId,
    })
  }
}

function bodyAsObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('body: must be a JSON object')
  }
  return body as Record<string, unknown>
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw validationError(`${field}: must be a non-empty string`)
  }
  return value
}

function toConversationDto(conversation: Conversation): Record<string, unknown> {
  return {
    id: conversation.id,
    botId: conversation.botId,
    ...(conversation.title !== undefined && { title: conversation.title }),
    status: conversation.status,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(conversation.archivedAt !== undefined && { archivedAt: conversation.archivedAt }),
  }
}

function toExecutionDto(execution: ExecutionRecord): Record<string, unknown> {
  return {
    executionId: execution.executionId,
    agentId: execution.agentId,
    ...(execution.conversationId !== undefined && { conversationId: execution.conversationId }),
    ...(execution.requestId !== undefined && { requestId: execution.requestId }),
    status: execution.status,
    input: execution.input,
    createdAt: execution.createdAt,
    updatedAt: execution.updatedAt,
    ...(execution.startedAt !== undefined && { startedAt: execution.startedAt }),
    ...(execution.finishedAt !== undefined && { finishedAt: execution.finishedAt }),
    ...(execution.outputSummary !== undefined && { outputSummary: execution.outputSummary }),
    ...(execution.failure !== undefined && { failure: execution.failure }),
  }
}

function toSubmitResult(submitted: SubmitMessageResult): Record<string, unknown> {
  return {
    conversationId: submitted.conversationId,
    execution: toExecutionDto(submitted.execution),
    userMessage: submitted.userMessage,
    replayed: submitted.replayed,
  }
}
