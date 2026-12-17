/**
 * Nora Collaboration application API. Owner-scoped, typed boundary between
 * any host (HTTP route, CLI) and NoraCollaborationService, mirroring the
 * shape of the existing execution and factory APIs.
 */
import type { GroupId, BotId, OwnerId, TaskId } from '../../domain/identifiers.js'
import type {
  NoraCollaborationService,
  CreateGroupRequest,
  PostMessageRequest,
  AddGroupTaskRequest,
  DelegateRequest,
} from '../collaboration/nora-collaboration-service.js'
import type { GroupConfig } from '../../domain/collaboration/collaboration.js'
import { NoraError, validationError } from '../../domain/errors.js'

export interface NoraRouteInput {
  readonly method: string
  readonly path: string
  readonly body?: unknown
  readonly query?: Record<string, string>
}

export interface NoraRouteMatch {
  readonly pattern: string
  readonly params: Readonly<Record<string, string>>
}

const GROUP_PATH_PATTERN =
  /^\/collaboration\/groups\/([^/]+)(\/members|\/messages\/route|\/messages|\/tasks\/cancel|\/tasks|\/run|\/archive)?$/
const DELEGATION_PATH_PATTERN = /^\/collaboration\/delegations(?:\/([^/]+)(\/run)?)?$/

function splitPath(path: string): readonly string[] {
  return path.split('/').filter((segment) => segment.length > 0)
}

function matchGroupsPath(path: string): NoraRouteMatch | null {
  const match = GROUP_PATH_PATTERN.exec(path)
  if (match === null) return null
  return { pattern: match[2] ?? '', params: { groupId: decodeURIComponent(match[1] ?? '') } }
}

function assertObject(body: unknown, field: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw validationError(`${field}: must be a JSON object`)
  }
  return body as Record<string, unknown>
}

function assertString(value: unknown, field: string, max = 4096): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw validationError(`${field}: must be a non-empty string of at most ${max} characters`)
  }
  return value
}

function assertOnlyKeys(object: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) throw validationError(`${field}: unknown field "${key}"`)
  }
}

export class NoraCollaborationApi {
  constructor(private readonly collaboration: NoraCollaborationService) {}

  /** Returns true when the method/path belongs to this API. */
  matches(method: string, path: string): boolean {
    return (
      path === '/collaboration/groups' ||
      path.startsWith('/collaboration/groups/') ||
      path === '/collaboration/delegations' ||
      path.startsWith('/collaboration/delegations/')
    )
  }

  async handle(
    ownerId: OwnerId,
    input: NoraRouteInput,
  ): Promise<{ readonly status: number; readonly result: unknown }> {
    const method = input.method
    const path = input.path

    if (path === '/collaboration/groups' && method === 'GET') {
      const includeArchived = input.query?.['includeArchived'] === 'true'
      return {
        status: 200,
        result: { groups: await this.collaboration.listGroups(ownerId, { includeArchived }) },
      }
    }

    const delegationMatch = DELEGATION_PATH_PATTERN.exec(path)
    if (delegationMatch !== null) {
      const delegationId = delegationMatch[1]
      const action = delegationMatch[2]
      if (delegationId === undefined && method === 'GET') {
        const parentRaw = input.query?.['parentBotId']
        const parentBotId =
          typeof parentRaw === 'string' && parentRaw.length > 0 ? (parentRaw as BotId) : undefined
        return {
          status: 200,
          result: {
            delegations: await this.collaboration.listDelegations(ownerId, {
              ...(parentBotId !== undefined && { parentBotId }),
            }),
          },
        }
      }
      if (delegationId === undefined && method === 'POST') {
        const body = assertObject(input.body, 'body')
        assertOnlyKeys(
          body,
          ['parentBotId', 'delegateBotId', 'task', 'parentExecutionId', 'idempotencyKey', 'run'],
          'body',
        )
        const request: DelegateRequest = {
          ownerId,
          parentBotId: assertString(body['parentBotId'], 'parentBotId', 64) as BotId,
          delegateBotId: assertString(body['delegateBotId'], 'delegateBotId', 64) as BotId,
          task: assertString(body['task'], 'task'),
          ...(body['parentExecutionId'] !== undefined && {
            parentExecutionId: assertString(body['parentExecutionId'], 'parentExecutionId', 64),
          }),
          ...(body['idempotencyKey'] !== undefined && {
            idempotencyKey: assertString(body['idempotencyKey'], 'idempotencyKey', 128),
          }),
        }
        if (body['run'] === true) {
          const delegation = await this.collaboration.delegateAndRun(request)
          return { status: 201, result: { delegation } }
        }
        const created = await this.collaboration.delegate(request)
        return { status: created.replayed ? 200 : 201, result: created }
      }
      if (delegationId !== undefined && action === undefined && method === 'GET') {
        const delegation = await this.collaboration.getDelegation(ownerId, decodeURIComponent(delegationId))
        if (delegation === null) throw new NoraError({ category: 'validation', message: 'delegation is not available for this owner' })
        return { status: 200, result: { delegation } }
      }
      if (delegationId !== undefined && action === '/run' && method === 'POST') {
        const delegation = await this.collaboration.runDelegation(ownerId, decodeURIComponent(delegationId))
        return { status: 200, result: { delegation } }
      }
      throw new NoraError({ category: 'validation', message: `unsupported collaboration route: ${method} ${path}` })
    }

    if (path === '/collaboration/groups' && method === 'POST') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['name', 'memberBotIds', 'coordinatorBotId'], 'body')
      const memberBotIds = body['memberBotIds']
      if (!Array.isArray(memberBotIds) || memberBotIds.length === 0) {
        throw validationError('memberBotIds: must be a non-empty array of bot ids')
      }
      const request: CreateGroupRequest = {
        ownerId,
        name: assertString(body['name'], 'name', 128),
        memberBotIds: memberBotIds.map((id) => assertString(id, 'memberBotIds', 64) as BotId),
        coordinatorBotId: assertString(body['coordinatorBotId'], 'coordinatorBotId', 64) as BotId,
      }
      const created = await this.collaboration.createGroup(request)
      return { status: 201, result: created }
    }

    const match = matchGroupsPath(path)
    if (match === null) throw new NoraError({ category: 'validation', message: `unsupported collaboration route: ${method} ${path}` })
    const groupId = match.params['groupId'] as GroupId

    if (match.pattern === '' && method === 'GET') {
      const group = await this.collaboration.getGroup(ownerId, groupId)
      const settings = await this.collaboration.getGroupSettings(ownerId, groupId)
      return {
        status: 200,
        result: {
          group: {
            ...group,
            ...(settings?.archivedAt !== undefined && { archivedAt: settings.archivedAt }),
            ...(settings !== null && Object.keys(settings.config).length > 0 && { config: settings.config }),
          },
          settings,
        },
      }
    }
    if (match.pattern === '' && method === 'PATCH') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['name', 'config'], 'body')
      let config: GroupConfig | undefined
      if (body['config'] !== undefined) {
        config = assertObject(body['config'], 'config') as GroupConfig
      }
      const updated = await this.collaboration.updateGroup({
        ownerId,
        groupId,
        ...(body['name'] !== undefined && { name: assertString(body['name'], 'name', 200) }),
        ...(config !== undefined && { config }),
      })
      return {
        status: 200,
        result: {
          group: {
            ...updated.group,
            ...(updated.settings?.archivedAt !== undefined && { archivedAt: updated.settings.archivedAt }),
            ...(updated.settings !== null &&
              Object.keys(updated.settings.config).length > 0 && { config: updated.settings.config }),
          },
          settings: updated.settings,
        },
      }
    }
    if (match.pattern === '/archive' && method === 'POST') {
      const settings = await this.collaboration.archiveGroup(ownerId, groupId)
      return { status: 200, result: { archived: true, settings } }
    }
    if (match.pattern === '/messages/route' && method === 'POST') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['message', 'requestId', 'dedupeKey'], 'body')
      const routed = await this.collaboration.routeGroupMessage({
        ownerId,
        groupId,
        message: assertString(body['message'], 'message', 4000),
        ...(body['requestId'] !== undefined && { requestId: assertString(body['requestId'], 'requestId', 128) }),
        ...(body['dedupeKey'] !== undefined && { dedupeKey: assertString(body['dedupeKey'], 'dedupeKey', 128) }),
      })
      return { status: 201, result: routed }
    }
    if (match.pattern === '/members' && method === 'GET') {
      return { status: 200, result: { members: await this.collaboration.listMembers(ownerId, groupId) } }
    }
    if (match.pattern === '/members' && method === 'POST') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['botId', 'role'], 'body')
      const role = body['role'] === 'coordinator' ? 'coordinator' : 'member'
      const member = await this.collaboration.addGroupMember(
        ownerId,
        groupId,
        assertString(body['botId'], 'botId', 64) as BotId,
        role,
      )
      return { status: 201, result: { member } }
    }
    if (match.pattern === '/messages' && method === 'GET') {
      const requesterRaw = input.query?.['requesterBotId']
      if (typeof requesterRaw !== 'string' || requesterRaw.length === 0) {
        throw validationError('requesterBotId: query parameter is required')
      }
      const messages = await this.collaboration.listMessages(ownerId, groupId, requesterRaw as BotId)
      return { status: 200, result: { messages } }
    }
    if (match.pattern === '/messages' && method === 'POST') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['senderBotId', 'kind', 'content', 'dedupeKey'], 'body')
      const kind = body['kind']
      if (kind !== 'note' && kind !== 'handoff' && kind !== 'question' && kind !== 'result') {
        throw validationError('kind: must be one of note, handoff, question, result')
      }
      const request: PostMessageRequest = {
        ownerId,
        groupId,
        senderBotId: assertString(body['senderBotId'], 'senderBotId', 64) as BotId,
        kind,
        content: assertString(body['content'], 'content'),
        ...(body['dedupeKey'] !== undefined && { dedupeKey: assertString(body['dedupeKey'], 'dedupeKey', 128) }),
      }
      const message = await this.collaboration.postMessage(request)
      return { status: 201, result: { message } }
    }
    if (match.pattern === '/tasks' && method === 'GET') {
      return { status: 200, result: { tasks: await this.collaboration.listGroupTasks(ownerId, groupId) } }
    }
    if (match.pattern === '/tasks' && method === 'POST') {
      const body = assertObject(input.body, 'body')
      assertOnlyKeys(body, ['title', 'description', 'dependsOn', 'assignedBotId', 'dedupeKey'], 'body')
      const dependsOn = Array.isArray(body['dependsOn'])
        ? body['dependsOn'].map((id) => assertString(id, 'dependsOn', 64) as TaskId)
        : undefined
      const request: AddGroupTaskRequest = {
        ownerId,
        groupId,
        title: assertString(body['title'], 'title', 256),
        description: assertString(body['description'], 'description'),
        ...(dependsOn !== undefined && { dependsOn }),
        ...(body['assignedBotId'] !== undefined && { assignedBotId: assertString(body['assignedBotId'], 'assignedBotId', 64) as BotId }),
        ...(body['dedupeKey'] !== undefined && { dedupeKey: assertString(body['dedupeKey'], 'dedupeKey', 128) }),
      }
      const created = await this.collaboration.addGroupTask(request)
      return { status: created.created ? 201 : 200, result: created }
    }
    if (match.pattern === '/run' && method === 'POST') {
      const result = await this.collaboration.executeGroup(ownerId, groupId)
      return { status: 200, result }
    }
    if (match.pattern === '/tasks/cancel' && method === 'POST') {
      const tasks = await this.collaboration.cancelGroupTasks(ownerId, groupId)
      return { status: 200, result: { tasks } }
    }

    throw new NoraError({ category: 'validation', message: `unsupported collaboration route: ${method} ${path}` })
  }
}
