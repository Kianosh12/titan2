/**
 * Personal Bot application API (spec AMX-P2-002 §13). The narrow, typed
 * boundary between any host (HTTP route, CLI, UI) and PersonalBotService.
 * Hosts mount this surface under their own conventions; the route names
 * below are the canonical ones a host is expected to expose:
 *
 *   POST   /personal-bots                     create
 *   GET    /personal-bots                     list (query: includeArchived)
 *   GET    /personal-bots/:botId              get
 *   PATCH  /personal-bots/:botId              update metadata
 *   POST   /personal-bots/:botId/rename       rename
 *   PUT    /personal-bots/:botId/configuration update configuration
 *   POST   /personal-bots/:botId/archive      archive
 *   POST   /personal-bots/:botId/restore      restore
 *   GET    /personal-bots/:botId/versions     version history
 *   POST   /personal-bots/:botId/conversations bind conversation
 *   GET    /personal-bots/:botId/conversations list bindings
 *   GET    /personal-bots/default             idempotent default bot (read/write alias of POST)
 *   POST   /personal-bots/default             idempotent default bot
 *
 * The authenticated owner arrives only through `context.ownerId`; a
 * request body can never carry or override it.
 */

import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { PersonalBot } from '../../domain/bots/personal-bot.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import { isIdOfKind } from '../../domain/identifiers.js'
import { NoraError, validationError } from '../../domain/errors.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import type { PersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'

export interface PersonalBotApiContext {
  /** Resolved from the host's trusted authentication layer. */
  readonly ownerId: OwnerId
}

export interface PersonalBotDto {
  readonly id: string
  readonly displayName: string
  readonly description?: string
  readonly avatar?: string
  readonly status: PersonalBot['status']
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
  readonly activeVersion: number
  readonly isDefault: boolean
  readonly agentId: string
  readonly metadata?: PersonalBot['metadata']
}

export interface PersonalBotApiRecord {
  readonly bot: PersonalBotDto
  /** Configuration snapshot the bot currently exposes (may be null before first resolve). */
  readonly configuration: AgentDefinition | null
}

export interface PersonalBotRoutes {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  readonly path: string
  readonly body?: unknown
  readonly query?: Record<string, string>
}

export class PersonalBotApi {
  private readonly service: PersonalBotService

  constructor(service: PersonalBotService) {
    this.service = service
  }

  private assertBotId(value: unknown): BotId {
    if (typeof value !== 'string' || !isIdOfKind(value, 'bot')) {
      throw validationError(`botId: "${String(value).slice(0, 24)}" is not a valid bot id`)
    }
    return value as BotId
  }

  /** Rejects any attempt to smuggle an owner id through a request payload. */
  private assertNoOwnerInBody(body: unknown): void {
    if (body !== null && typeof body === 'object') {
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

  async handle(routes: PersonalBotRoutes, context: PersonalBotApiContext): Promise<{ status: number; result: unknown }> {
    this.assertNoOwnerInBody(routes.body)
    const ownerId = context.ownerId

    if (routes.method === 'POST' && routes.path === '/') {
      const body = bodyAsObject(routes.body)
      const created = await this.service.createBot({
        ownerId,
        displayName: requireString(body, 'displayName'),
        ...(body['description'] !== undefined && { description: requireString(body, 'description') }),
        ...(body['avatar'] !== undefined && { avatar: requireString(body, 'avatar') }),
        ...(body['instructions'] !== undefined && { instructions: requireString(body, 'instructions') }),
        ...(body['configuration'] !== undefined && { configuration: body['configuration'] as PersonalBotConfiguration }),
        ...(body['metadata'] !== undefined && { metadata: body['metadata'] as PersonalBot['metadata'] }),
      })
      return { status: 201, result: serialize(created.bot, created.definition) }
    }

    if (routes.method === 'GET' && routes.path === '/') {
      const includeArchived = routes.query?.['includeArchived'] === 'true'
      const bots = await this.list(ownerId, includeArchived ? { includeArchived: true } : undefined)
      return { status: 200, result: { bots } }
    }

    const [rawBotId, action] = parsePath(routes.path)

    if (rawBotId === 'default' && (routes.method === 'POST' || routes.method === 'GET')) {
      const resolved = await this.service.ensureDefaultBot(ownerId)
      return { status: routes.method === 'POST' ? 201 : 200, result: serialize(resolved.bot, resolved.definition) }
    }

    const botId = this.assertBotId(rawBotId)

    switch (`${routes.method} ${action ?? ''}`.trim()) {
      case 'GET': {
        const got = await this.service.getBot(botId, ownerId)
        return { status: 200, result: serialize(got.bot, got.definition) }
      }
      case 'GET versions': {
        const versions = await this.service.getVersionHistory(botId, ownerId)
        return { status: 200, result: { versions: versions.map((definition) => definitionSnapshot(definition)) } }
      }
      case 'GET conversations': {
        return { status: 200, result: { conversationIds: await this.service.listConversations(botId, ownerId) } }
      }
      case 'PATCH': {
        const body = bodyAsObject(routes.body)
        const updated = await this.service.updateMetadata(botId, ownerId, {
          ...(body['description'] !== undefined && { description: requireString(body, 'description') }),
          ...(body['avatar'] !== undefined && { avatar: requireString(body, 'avatar') }),
          ...(body['metadata'] !== undefined && { metadata: body['metadata'] as PersonalBot['metadata'] }),
        })
        return { status: 200, result: serialize(updated) }
      }
      case 'POST rename': {
        const body = bodyAsObject(routes.body)
        const renamed = await this.service.renameBot(botId, ownerId, requireString(body, 'displayName'))
        return { status: 200, result: serialize(renamed) }
      }
      case 'PUT configuration': {
        const body = bodyAsObject(routes.body)
        const updated = await this.service.updateConfiguration(botId, ownerId, body['configuration'] as PersonalBotConfiguration)
        return { status: 200, result: serialize(updated.bot, updated.definition) }
      }
      case 'POST archive': {
        const archived = await this.service.archiveBot(botId, ownerId)
        return { status: 200, result: serialize(archived) }
      }
      case 'POST restore': {
        const restored = await this.service.restoreBot(botId, ownerId)
        return { status: 200, result: serialize(restored) }
      }
      case 'POST conversations': {
        const body = bodyAsObject(routes.body)
        const conversationId = requireString(body, 'conversationId')
        if (!isIdOfKind(conversationId, 'conversation')) {
          throw validationError('conversationId: must be a conversation id with the "cnv_" prefix')
        }
        await this.service.bindConversation(botId, ownerId, conversationId as ConversationId)
        return { status: 201, result: { conversationId, botId } }
      }
      default:
        throw new NoraError({ category: 'validation', message: `unsupported personal bot operation: ${routes.method} ${routes.path}` })
    }
  }

  list(ownerId: OwnerId, options?: { readonly includeArchived?: boolean }): Promise<readonly PersonalBotDto[]> {
    return this.service.listBots(ownerId, options).then((entries) => entries.map((entry) => toDto(entry.bot)))
  }
}

function toDto(bot: PersonalBot): PersonalBotDto {
  return {
    id: bot.id,
    displayName: bot.displayName,
    ...(bot.description !== undefined && { description: bot.description }),
    ...(bot.avatar !== undefined && { avatar: bot.avatar }),
    status: bot.status,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
    ...(bot.archivedAt !== undefined && { archivedAt: bot.archivedAt }),
    activeVersion: bot.activeVersion,
    isDefault: bot.isDefault,
    agentId: bot.agentId,
    ...(bot.metadata !== undefined && { metadata: bot.metadata }),
  }
}

function serialize(bot: PersonalBot, definition?: AgentDefinition | null): PersonalBotApiRecord {
  return {
    bot: toDto(bot),
    configuration: definition ?? null,
  }
}

function definitionSnapshot(definition: AgentDefinition): Record<string, unknown> {
  return {
    id: definition.id,
    version: definition.version,
    name: definition.name,
    type: definition.type,
    instructions: definition.instructions,
    modelPreferences: definition.modelPreferences ?? null,
    createdAt: definition.createdAt,
    updatedAt: definition.updatedAt,
  }
}

function parsePath(path: string): [string, string | undefined] {
  const segments = path.split('/').filter((segment) => segment.length > 0)
  const head = segments[0]
  if (head === undefined) throw validationError('path: personal bot path cannot be empty')
  const rest = segments.slice(1).join('/')
  return [head, rest.length > 0 ? rest : undefined]
}

function bodyAsObject(body: unknown): Record<string, unknown> {
  if (body === undefined) return {}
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
