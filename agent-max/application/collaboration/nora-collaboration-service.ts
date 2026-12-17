/**
 * NoraCollaborationService (Phase 5): owner-scoped coordination of
 * Nora-owned bots — delegations executed through the single NoraEngine,
 * collaboration groups, dependency-aware task runs, structured group
 * messages and explicitly shared evidence. It creates no second engine
 * or registry; every delegated run is an engine execution.
 */

import { assertBotSelectable } from '../../domain/bots/personal-bot.js'
import {
  DEFAULT_GROUP_BUDGET,
  assertDelegationChainAllowed,
  createDelegation,
  createGroup,
  createGroupMember,
  createGroupMessage,
  createGroupTask,
  createSharedEvidence,
  hasFailedDependency,
  isTaskReady,
  transitionDelegation,
  transitionGroupTask,
  validateGroupBudget,
  validateTaskGraph,
  type CollaborationGroup,
  type DelegationRecord,
  type GroupBudget,
  type GroupConfig,
  type GroupMember,
  type GroupMessage,
  type GroupMessageKind,
  type GroupRole,
  type GroupRunResult,
  type GroupSettings,
  type GroupTask,
  type SharedEvidence,
  USER_MESSAGE_SENDER,
} from '../../domain/collaboration/collaboration.js'
import { NoraError, validationError } from '../../domain/errors.js'
import { redactSecrets } from '../../domain/intelligence/content-policy.js'
import type { BotId, EvidenceId, GroupId, MessageId, OwnerId, TaskId } from '../../domain/identifiers.js'
import {
  DelegationIdOf,
  EvidenceIdOf,
  ExecutionIdOf,
  GroupIdOf,
  MessageIdOf,
  TaskIdOf,
} from '../../domain/identifiers.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { CollaborationStore } from '../../engine/contracts/collaboration-store.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'

export interface NoraCollaborationServiceDeps {
  readonly engine: NoraEngine
  readonly personalBots: PersonalBotService
  readonly store: CollaborationStore
  readonly now?: () => string
  readonly newDelegationId?: () => string
  readonly newGroupId?: () => GroupId
  readonly newTaskId?: () => TaskId
  readonly newMessageId?: () => MessageId
  readonly newEvidenceId?: () => EvidenceId
}

export interface CreateGroupRequest {
  readonly ownerId: OwnerId
  readonly name: string
  readonly memberBotIds: readonly BotId[]
  readonly coordinatorBotId: BotId
}

export interface AddGroupTaskRequest {
  readonly ownerId: OwnerId
  readonly groupId: GroupId
  readonly title: string
  readonly description: string
  readonly dependsOn?: readonly TaskId[]
  readonly assignedBotId?: BotId
  readonly dedupeKey?: string
}

export interface DelegateRequest {
  readonly ownerId: OwnerId
  readonly parentBotId: BotId
  readonly delegateBotId: BotId
  readonly task: string
  readonly parentExecutionId?: string
  readonly idempotencyKey?: string
}

export interface RunDelegationOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly groupId?: GroupId
}

export interface PostMessageRequest {
  readonly ownerId: OwnerId
  readonly groupId: GroupId
  readonly senderBotId: BotId
  readonly kind: GroupMessageKind
  readonly content: string
  readonly dedupeKey?: string
}

export interface ShareEvidenceRequest {
  readonly ownerId: OwnerId
  readonly groupId: GroupId
  readonly sourceBotId: BotId
  readonly kind: string
  readonly content: string
  readonly shared?: boolean
}

export interface ExecuteGroupOptions {
  readonly timeoutMs?: number
  readonly budget?: Partial<GroupBudget>
  readonly signal?: AbortSignal
}

export interface CollaborationGroupView extends CollaborationGroup {
  readonly archivedAt?: string
  readonly config?: GroupConfig
}

export interface UpdateGroupRequest {
  readonly ownerId: OwnerId
  readonly groupId: GroupId
  readonly name?: string
  readonly config?: GroupConfig
}

export interface RouteGroupMessageRequest {
  readonly ownerId: OwnerId
  readonly groupId: GroupId
  readonly message: string
  readonly requestId?: string
  readonly dedupeKey?: string
}

export interface GroupMessageRouteResult {
  readonly groupId: GroupId
  readonly userMessage: GroupMessage
  readonly selectedBotIds: readonly BotId[]
  readonly mentions: readonly string[]
  readonly mentionMode: 'explicit' | 'all' | 'coordinator'
  readonly tasks: readonly GroupTask[]
  readonly coordinatorPlanExecutionId?: string
}

const DEFAULT_DELEGATION_TIMEOUT_MS = 60_000

function safeErrorMessage(error: unknown): { readonly category: string; readonly message: string } {
  const normalized = NoraError.normalize(error)
  return { category: normalized.category, message: redactSecrets(normalized.message).slice(0, 1000) }
}

interface CoordinatorPlan {
  readonly participants?: readonly unknown[]
  readonly tasks?: readonly unknown[]
}

function parseCoordinatorPlan(output: string): CoordinatorPlan | null {
  const withoutFences = output.replace(/```(?:json)?/gi, '').trim()
  const start = withoutFences.indexOf('{')
  const end = withoutFences.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(withoutFences.slice(start, end + 1)) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as CoordinatorPlan
  } catch {
    return null
  }
}

export class NoraCollaborationService {
  private readonly engine: NoraEngine
  private readonly personalBots: PersonalBotService
  private readonly store: CollaborationStore
  private readonly now: () => string
  private readonly newDelegationId: () => string
  private readonly newGroupId: () => GroupId
  private readonly newTaskId: () => TaskId
  private readonly newMessageId: () => MessageId
  private readonly newEvidenceId: () => EvidenceId

  constructor(deps: NoraCollaborationServiceDeps) {
    this.engine = deps.engine
    this.personalBots = deps.personalBots
    this.store = deps.store
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newDelegationId = deps.newDelegationId ?? (() => `${DelegationIdOf.create()}`)
    this.newGroupId = deps.newGroupId ?? (() => GroupIdOf.create())
    this.newTaskId = deps.newTaskId ?? (() => TaskIdOf.create())
    this.newMessageId = deps.newMessageId ?? (() => MessageIdOf.create())
    this.newEvidenceId = deps.newEvidenceId ?? (() => EvidenceIdOf.create())
  }

  private async requireSelectableBot(ownerId: OwnerId, botId: BotId) {
    const { bot } = await this.personalBots.getBot(botId, ownerId)
    assertBotSelectable(bot)
    return bot
  }

  private async requireGroup(ownerId: OwnerId, groupId: GroupId): Promise<CollaborationGroup> {
    const group = await this.store.getGroup(groupId, ownerId)
    if (group === null) throw new NoraError({ category: 'validation', message: 'group is not available for this owner' })
    return group
  }

  private async requireMember(ownerId: OwnerId, groupId: GroupId, botId: BotId): Promise<GroupMember> {
    await this.requireGroup(ownerId, groupId)
    const member = await this.store.getMember(groupId, botId, ownerId)
    if (member === null) {
      throw new NoraError({ category: 'validation', message: 'bot is not a member of this group' })
    }
    await this.requireSelectableBot(ownerId, botId)
    return member
  }

  // ------------------------------------------------------------------
  // Groups and members
  // ------------------------------------------------------------------

  async createGroup(request: CreateGroupRequest): Promise<{ readonly group: CollaborationGroup; readonly members: readonly GroupMember[] }> {
    if (request.memberBotIds.length === 0) throw validationError('group: at least one member is required')
    if (!request.memberBotIds.includes(request.coordinatorBotId)) {
      throw validationError('group: coordinator must be a member')
    }
    if (new Set(request.memberBotIds).size !== request.memberBotIds.length) {
      throw validationError('group: duplicate member bot ids')
    }
    for (const botId of request.memberBotIds) await this.requireSelectableBot(request.ownerId, botId)
    const now = this.now()
    const group = createGroup({ groupId: this.newGroupId(), ownerId: request.ownerId, name: request.name, now })
    await this.store.saveGroup(group)
    const members: GroupMember[] = []
    for (const botId of request.memberBotIds) {
      const member = createGroupMember({
        groupId: group.groupId,
        ownerId: request.ownerId,
        botId,
        role: botId === request.coordinatorBotId ? 'coordinator' : 'member',
        now,
      })
      await this.store.addMember(member)
      members.push(member)
    }
    return { group, members }
  }

  async addGroupMember(ownerId: OwnerId, groupId: GroupId, botId: BotId, role: GroupRole = 'member'): Promise<GroupMember> {
    await this.requireGroup(ownerId, groupId)
    await this.requireSelectableBot(ownerId, botId)
    const member = createGroupMember({ groupId, ownerId, botId, role, now: this.now() })
    await this.store.addMember(member)
    return (await this.store.getMember(groupId, botId, ownerId)) ?? member
  }

  async getGroup(ownerId: OwnerId, groupId: GroupId): Promise<CollaborationGroup> {
    return this.requireGroup(ownerId, groupId)
  }

  async listGroups(
    ownerId: OwnerId,
    options?: { readonly includeArchived?: boolean },
  ): Promise<readonly CollaborationGroupView[]> {
    const groups = await this.store.listGroups(ownerId)
    const settings = await this.store.listGroupSettings(ownerId)
    const byGroup = new Map(settings.map((entry) => [entry.groupId, entry]))
    const views: CollaborationGroupView[] = []
    for (const group of groups) {
      const state = byGroup.get(group.groupId)
      if (state?.archivedAt !== undefined && options?.includeArchived !== true) continue
      views.push({
        ...group,
        ...(state?.archivedAt !== undefined && { archivedAt: state.archivedAt }),
        ...(state !== undefined && Object.keys(state.config).length > 0 && { config: state.config }),
      })
    }
    return views
  }

  async getGroupSettings(ownerId: OwnerId, groupId: GroupId): Promise<GroupSettings | null> {
    await this.requireGroup(ownerId, groupId)
    return this.store.getGroupSettings(groupId, ownerId)
  }

  private async validateGroupConfig(ownerId: OwnerId, groupId: GroupId, config: GroupConfig): Promise<GroupConfig> {
    const normalized: {
      modelId?: string
      modelLevel?: string
      supervisorBotId?: BotId
      memberModels?: Record<string, string>
      adminBotIds?: BotId[]
      mutedBotIds?: BotId[]
      muteNotifications?: boolean
      onlyAdminsAdd?: boolean
    } = {}
    if (config.modelId !== undefined) {
      if (typeof config.modelId !== 'string' || !/^freepi:[a-z0-9][a-z0-9._-]*$/i.test(config.modelId.trim())) {
        throw validationError('group.config.modelId: must be a FreePi model identifier (freepi:<model>)')
      }
      normalized.modelId = `freepi:${config.modelId.trim().slice('freepi:'.length).toLowerCase()}`
    }
    if (config.modelLevel !== undefined) {
      if (typeof config.modelLevel !== 'string' || config.modelLevel.trim().length === 0 || config.modelLevel.length > 32) {
        throw validationError('group.config.modelLevel: must be a non-empty string')
      }
      normalized.modelLevel = config.modelLevel.trim().toLowerCase()
    }
    if (config.supervisorBotId !== undefined) {
      await this.requireMember(ownerId, groupId, config.supervisorBotId)
      normalized.supervisorBotId = config.supervisorBotId
    }
    if (config.memberModels !== undefined) {
      if (config.memberModels === null || typeof config.memberModels !== 'object' || Array.isArray(config.memberModels)) {
        throw validationError('group.config.memberModels: must be an object')
      }
      const memberModels: Record<string, string> = {}
      for (const [botId, modelId] of Object.entries(config.memberModels)) {
        await this.requireMember(ownerId, groupId, botId as BotId)
        if (typeof modelId !== 'string' || !/^freepi:[a-z0-9][a-z0-9._-]*$/i.test(modelId.trim())) {
          throw validationError('group.config.memberModels: every value must be a FreePi model identifier')
        }
        memberModels[botId] = `freepi:${modelId.trim().slice('freepi:'.length).toLowerCase()}`
      }
      normalized.memberModels = memberModels
    }
    for (const key of ['adminBotIds', 'mutedBotIds'] as const) {
      const raw = config[key]
      if (raw === undefined) continue
      if (!Array.isArray(raw)) throw validationError(`group.config.${key}: must be an array of bot ids`)
      for (const botId of raw) await this.requireMember(ownerId, groupId, botId)
      normalized[key] = [...raw]
    }
    for (const key of ['muteNotifications', 'onlyAdminsAdd'] as const) {
      const raw = config[key]
      if (raw === undefined) continue
      if (typeof raw !== 'boolean') throw validationError(`group.config.${key}: must be a boolean`)
      normalized[key] = raw
    }
    return normalized
  }

  async updateGroup(request: UpdateGroupRequest): Promise<{ readonly group: CollaborationGroup; readonly settings: GroupSettings | null }> {
    let group = await this.requireGroup(request.ownerId, request.groupId)
    if (request.name !== undefined) {
      if (typeof request.name !== 'string' || request.name.trim().length === 0) {
        throw validationError('group.name: must be non-empty')
      }
      group = (await this.store.updateGroupName(request.groupId, request.ownerId, request.name.trim().slice(0, 200))) ?? group
    }
    if (request.config !== undefined) {
      const existing = await this.store.getGroupSettings(request.groupId, request.ownerId)
      const config = await this.validateGroupConfig(request.ownerId, request.groupId, request.config)
      await this.store.saveGroupSettings({
        groupId: request.groupId,
        ownerId: request.ownerId,
        ...(existing?.archivedAt !== undefined && { archivedAt: existing.archivedAt }),
        config: { ...(existing?.config ?? {}), ...config },
      })
    }
    return { group, settings: await this.store.getGroupSettings(request.groupId, request.ownerId) }
  }

  async archiveGroup(ownerId: OwnerId, groupId: GroupId): Promise<GroupSettings> {
    await this.requireGroup(ownerId, groupId)
    const existing = await this.store.getGroupSettings(groupId, ownerId)
    const settings: GroupSettings = {
      groupId,
      ownerId,
      archivedAt: existing?.archivedAt ?? this.now(),
      config: existing?.config ?? {},
    }
    await this.store.saveGroupSettings(settings)
    return settings
  }

  async listMembers(ownerId: OwnerId, groupId: GroupId): Promise<readonly GroupMember[]> {
    await this.requireGroup(ownerId, groupId)
    return this.store.listMembers(groupId, ownerId)
  }

  // ------------------------------------------------------------------
  // Tasks
  // ------------------------------------------------------------------

  async addGroupTask(request: AddGroupTaskRequest): Promise<{ readonly task: GroupTask; readonly created: boolean }> {
    await this.requireGroup(request.ownerId, request.groupId)
    if (request.dedupeKey !== undefined) {
      const existing = await this.store.findTaskByDedupe(request.groupId, request.ownerId, request.dedupeKey)
      if (existing !== null) return { task: existing, created: false }
    }
    if (request.assignedBotId !== undefined) {
      await this.requireMember(request.ownerId, request.groupId, request.assignedBotId)
    }
    const task = createGroupTask({
      taskId: this.newTaskId(),
      groupId: request.groupId,
      ownerId: request.ownerId,
      title: request.title,
      description: request.description,
      ...(request.dependsOn !== undefined && { dependsOn: request.dependsOn }),
      ...(request.assignedBotId !== undefined && { assignedBotId: request.assignedBotId }),
      ...(request.dedupeKey !== undefined && { dedupeKey: request.dedupeKey }),
      now: this.now(),
    })
    const existingTasks = await this.store.listTasks(request.groupId, request.ownerId)
    validateTaskGraph([...existingTasks, task])
    await this.store.saveTask(task)
    return { task, created: true }
  }

  async listGroupTasks(ownerId: OwnerId, groupId: GroupId): Promise<readonly GroupTask[]> {
    await this.requireGroup(ownerId, groupId)
    return this.store.listTasks(groupId, ownerId)
  }

  async cancelGroupTasks(ownerId: OwnerId, groupId: GroupId): Promise<readonly GroupTask[]> {
    await this.requireGroup(ownerId, groupId)
    const tasks = await this.store.listTasks(groupId, ownerId)
    const result: GroupTask[] = []
    for (const task of tasks) {
      if (task.status !== 'pending') {
        result.push(task)
        continue
      }
      const next = transitionGroupTask(task, 'cancelled', this.now(), { errorMessage: 'group cancelled' })
      result.push((await this.store.updateTask(next, 'pending')) ?? task)
    }
    return result
  }

  // ------------------------------------------------------------------
  // Delegations
  // ------------------------------------------------------------------

  private async ancestorChain(ownerId: OwnerId, botId: BotId): Promise<BotId[]> {
    const all = await this.store.listDelegations(ownerId)
    const ancestors: BotId[] = []
    const visited = new Set<string>()
    let current: BotId | undefined = botId
    while (current !== undefined) {
      if (visited.has(current)) break
      visited.add(current)
      ancestors.push(current)
      const parent = all.find((record) => record.delegateBotId === current)
      current = parent?.parentBotId
    }
    return ancestors
  }

  async delegate(request: DelegateRequest): Promise<{ readonly delegation: DelegationRecord; readonly replayed: boolean }> {
    if (request.idempotencyKey !== undefined) {
      const existing = await this.store.findDelegationByKey(request.ownerId, request.idempotencyKey)
      if (existing !== null) return { delegation: existing, replayed: true }
    }
    await this.requireSelectableBot(request.ownerId, request.parentBotId)
    await this.requireSelectableBot(request.ownerId, request.delegateBotId)
    const chain = await this.ancestorChain(request.ownerId, request.parentBotId)
    const ancestors = chain.slice(1)
    const depth = chain.length
    assertDelegationChainAllowed({
      parentBotId: request.parentBotId,
      delegateBotId: request.delegateBotId,
      ancestorBotIds: ancestors,
      nextDepth: depth,
    })
    const now = this.now()
    const delegation = createDelegation({
      delegationId: this.newDelegationId(),
      ownerId: request.ownerId,
      parentBotId: request.parentBotId,
      delegateBotId: request.delegateBotId,
      ...(request.parentExecutionId !== undefined && { parentExecutionId: request.parentExecutionId }),
      task: request.task,
      depth,
      ...(request.idempotencyKey !== undefined && { idempotencyKey: request.idempotencyKey }),
      now,
    })
    try {
      await this.store.saveDelegation(delegation)
    } catch (error) {
      if (request.idempotencyKey !== undefined) {
        const existing = await this.store.findDelegationByKey(request.ownerId, request.idempotencyKey)
        if (existing !== null) return { delegation: existing, replayed: true }
      }
      throw error
    }
    return { delegation, replayed: false }
  }

  private async runBotExecution(
    ownerId: OwnerId,
    botId: BotId,
    message: string,
    requestId: string,
    options?: RunDelegationOptions,
  ): Promise<{ readonly status: string; readonly outputSummary?: string; readonly failure?: { category: string; message: string }; readonly executionId: string }> {
    const { bot } = await this.personalBots.getBot(botId, ownerId)
    const created = await this.engine.createExecution({
      agentId: bot.agentId,
      ownerId,
      input: { message, ...(options?.groupId !== undefined && { groupId: options.groupId }) },
      requestId,
    })
    await this.engine.queueExecution(created.executionId, ownerId)
    const timeoutMs = options?.timeoutMs ?? DEFAULT_DELEGATION_TIMEOUT_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancelledBySignal = (): void => {
      void this.engine.cancel(created.executionId, ownerId).catch(() => undefined)
    }
    const onAbort = (): void => cancelledBySignal()
    if (options?.signal !== undefined) {
      if (options.signal.aborted) {
        const cancelled = await this.engine.cancel(created.executionId, ownerId)
        return { status: cancelled.status, executionId: created.executionId }
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          cancelledBySignal()
          resolve('timeout')
        }, timeoutMs)
      })
      await Promise.race([this.engine.execute(created.executionId, ownerId).then(() => 'done' as const), timeout])
      const record = await this.engine.getExecution(created.executionId, ownerId)
      if (record === null) {
        return { status: 'failed', failure: { category: 'persistence_error', message: 'execution record missing' }, executionId: created.executionId }
      }
      if (record.status === 'completed') {
        return { status: 'completed', outputSummary: redactSecrets(record.outputSummary ?? ''), executionId: created.executionId }
      }
      if (record.status === 'cancelled') {
        return { status: 'cancelled', executionId: created.executionId }
      }
      return {
        status: 'failed',
        failure: {
          category: record.failure?.category ?? 'runtime_error',
          message: redactSecrets(record.failure?.message ?? 'delegated execution failed'),
        },
        executionId: created.executionId,
      }
    } catch (error) {
      const normalized = safeErrorMessage(error)
      return { status: 'failed', failure: normalized, executionId: created.executionId }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
    }
  }

  async runDelegation(ownerId: OwnerId, delegationId: string, options?: RunDelegationOptions): Promise<DelegationRecord> {
    const current = await this.store.getDelegation(delegationId, ownerId)
    if (current === null) throw new NoraError({ category: 'validation', message: 'delegation is not available for this owner' })
    if (current.status === 'completed' || current.status === 'failed' || current.status === 'cancelled') return current
    if (current.status === 'running') {
      throw new NoraError({ category: 'resource_limit', message: 'delegation is already running' })
    }
    const started = transitionDelegation(current, 'running', this.now())
    const claimed = await this.store.updateDelegation(started, 'pending')
    if (claimed === null) {
      const latest = await this.store.getDelegation(delegationId, ownerId)
      if (latest !== null && (latest.status === 'completed' || latest.status === 'failed' || latest.status === 'cancelled')) return latest
      throw new NoraError({ category: 'resource_limit', message: 'delegation is already running' })
    }
    let result: Awaited<ReturnType<NoraCollaborationService['runBotExecution']>>
    try {
      result = await this.runBotExecution(ownerId, claimed.delegateBotId, claimed.task, `delegation:${claimed.delegationId}`, options)
    } catch (error) {
      result = { status: 'failed', failure: safeErrorMessage(error), executionId: '' }
    }
    const withExecution = await this.store.updateDelegation(
      { ...claimed, ...(result.executionId.length > 0 && { executionId: result.executionId }), updatedAt: this.now() },
    )
    const base = withExecution ?? claimed
    let finished: DelegationRecord
    if (result.status === 'completed') {
      finished = transitionDelegation(base, 'completed', this.now(), {
        ...(result.executionId.length > 0 && { executionId: result.executionId }),
        resultSummary: result.outputSummary ?? '',
      })
    } else if (result.status === 'cancelled') {
      finished = transitionDelegation(base, 'cancelled', this.now())
    } else {
      finished = transitionDelegation(base, 'failed', this.now(), {
        errorCategory: result.failure?.category ?? 'runtime_error',
        errorMessage: result.failure?.message ?? 'delegated execution failed',
      })
    }
    return (await this.store.updateDelegation(finished, 'running')) ?? finished
  }

  async delegateAndRun(request: DelegateRequest, options?: RunDelegationOptions): Promise<DelegationRecord> {
    const { delegation } = await this.delegate(request)
    return this.runDelegation(request.ownerId, delegation.delegationId, options)
  }

  async cancelDelegation(ownerId: OwnerId, delegationId: string): Promise<DelegationRecord> {
    const current = await this.store.getDelegation(delegationId, ownerId)
    if (current === null) throw new NoraError({ category: 'validation', message: 'delegation is not available for this owner' })
    if (current.status === 'completed' || current.status === 'failed' || current.status === 'cancelled') return current
    if (current.executionId !== undefined) {
      try {
        await this.engine.cancel(ExecutionIdOf.of(current.executionId), ownerId)
      } catch {
        // The execution may already be terminal.
      }
    }
    const cancelled = transitionDelegation(current, 'cancelled', this.now())
    return (await this.store.updateDelegation(cancelled, current.status)) ?? cancelled
  }

  async listDelegations(ownerId: OwnerId, options?: { readonly parentBotId?: BotId }): Promise<readonly DelegationRecord[]> {
    return this.store.listDelegations(ownerId, options)
  }

  async getDelegation(ownerId: OwnerId, delegationId: string): Promise<DelegationRecord | null> {
    return this.store.getDelegation(delegationId, ownerId)
  }

  // ------------------------------------------------------------------
  // Group messages and shared evidence
  // ------------------------------------------------------------------

  async postMessage(request: PostMessageRequest): Promise<GroupMessage> {
    await this.requireMember(request.ownerId, request.groupId, request.senderBotId)
    if (request.dedupeKey !== undefined) {
      const existing = await this.store.getMessageByDedupe(request.groupId, request.ownerId, request.dedupeKey)
      if (existing !== null) return existing
    }
    const message = createGroupMessage({
      messageId: this.newMessageId(),
      groupId: request.groupId,
      ownerId: request.ownerId,
      senderBotId: request.senderBotId,
      kind: request.kind,
      content: request.content,
      ...(request.dedupeKey !== undefined && { dedupeKey: request.dedupeKey }),
      now: this.now(),
    })
    const appended = await this.store.appendMessage(message)
    return appended.message
  }

  async listMessages(
    ownerId: OwnerId,
    groupId: GroupId,
    requesterBotId: BotId,
    options?: { readonly limit?: number },
  ): Promise<readonly GroupMessage[]> {
    await this.requireMember(ownerId, groupId, requesterBotId)
    return this.store.listMessages(groupId, ownerId, options)
  }

  async postUserMessage(
    ownerId: OwnerId,
    groupId: GroupId,
    content: string,
    dedupeKey?: string,
  ): Promise<GroupMessage> {
    await this.requireGroup(ownerId, groupId)
    if (dedupeKey !== undefined) {
      const existing = await this.store.getMessageByDedupe(groupId, ownerId, dedupeKey)
      if (existing !== null) return existing
    }
    const message = createGroupMessage({
      messageId: this.newMessageId(),
      groupId,
      ownerId,
      senderBotId: USER_MESSAGE_SENDER,
      kind: 'note',
      content: content.slice(0, 4000),
      ...(dedupeKey !== undefined && { dedupeKey }),
      now: this.now(),
    })
    const appended = await this.store.appendMessage(message)
    return appended.message
  }

  async routeGroupMessage(request: RouteGroupMessageRequest): Promise<GroupMessageRouteResult> {
    if (typeof request.message !== 'string' || request.message.trim().length === 0) {
      throw validationError('message: must be a non-empty string')
    }
    const group = await this.requireGroup(request.ownerId, request.groupId)
    const members = await this.store.listMembers(request.groupId, request.ownerId)
    if (members.length === 0) throw validationError('group has no members')
    const memberInfos: { botId: BotId; role: GroupRole; name: string }[] = []
    for (const member of members) {
      const { bot, definition } = await this.personalBots.getBot(member.botId, request.ownerId)
      assertBotSelectable(bot)
      memberInfos.push({
        botId: member.botId,
        role: member.role,
        name: definition?.name?.trim() || String(member.botId),
      })
    }
    const groupSettings = await this.store.getGroupSettings(request.groupId, request.ownerId)
    const supervisorId = groupSettings?.config.supervisorBotId
    const coordinatorInfo =
      memberInfos.find((info) => info.botId === supervisorId) ??
      memberInfos.find((info) => info.role === 'coordinator') ??
      memberInfos[0]!
    const memberIds = new Set<BotId>(memberInfos.map((info) => info.botId))
    const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const aliasOwners = new Map<string, BotId | null>()
    const registerAlias = (key: string, botId: BotId): void => {
      const existing = aliasOwners.get(key)
      if (existing === undefined) aliasOwners.set(key, botId)
      else if (existing !== botId) aliasOwners.set(key, null)
    }
    for (const info of memberInfos) {
      const normalizedName = info.name.trim().toLowerCase().replace(/[\s_]+/g, ' ')
      if (normalizedName.length > 0) registerAlias(`name:${normalizedName}`, info.botId)
      registerAlias(`id:${String(info.botId).toLowerCase()}`, info.botId)
    }
    const mentionAliases = [...aliasOwners.entries()]
      .map(([key, botId]) => {
        const value = key.slice(key.indexOf(':') + 1)
        const source = key.startsWith('name:')
          ? value.split(' ').filter(Boolean).map(escapeRegExp).join('[\\s_]+')
          : escapeRegExp(value)
        return { botId, pattern: new RegExp(`^${source}`, 'iu'), sortLength: value.length }
      })
      .sort((a, b) => b.sortLength - a.sortLength)
    const resolveBotRef = (raw: string): BotId | null => {
      const value = raw.trim()
      if (value.length === 0) return null
      if (memberIds.has(value as BotId)) return value as BotId
      const normalizedName = value.toLowerCase().replace(/[\s_]+/g, ' ')
      const byName = aliasOwners.get(`name:${normalizedName}`)
      if (byName !== undefined) return byName
      return aliasOwners.get(`id:${value.toLowerCase()}`) ?? null
    }
    const rawMentions: string[] = []
    const parsedMentions: { readonly token: string; readonly botId?: BotId | null; readonly unmatched?: boolean }[] = []
    let allMentioned = false
    let cursor = 0
    while (cursor < request.message.length) {
      const at = request.message.indexOf('@', cursor)
      if (at === -1) break
      const previous = at > 0 ? request.message[at - 1] : undefined
      if (previous !== undefined && /[\p{L}\p{N}_]/u.test(previous)) {
        cursor = at + 1
        continue
      }
      const rest = request.message.slice(at + 1)
      const allToken = /^all(?=$|[^\p{L}\p{N}_])/iu.exec(rest)
      if (allToken !== null) {
        allMentioned = true
        rawMentions.push(allToken[0])
        cursor = at + 1 + allToken[0].length
        continue
      }
      let matched: (typeof mentionAliases)[number] | undefined
      let matchedText = ''
      for (const alias of mentionAliases) {
        const match = alias.pattern.exec(rest)
        if (match === null) continue
        const next = rest[match[0].length]
        if (next !== undefined && /[\p{L}\p{N}_]/u.test(next)) continue
        matched = alias
        matchedText = match[0]
        break
      }
      if (matched !== undefined) {
        rawMentions.push(matchedText)
        parsedMentions.push({ token: matchedText, botId: matched.botId })
        cursor = at + 1 + matchedText.length
        continue
      }
      const fallback = /^([\p{L}\p{N}_-]+)/u.exec(rest)
      const token = fallback?.[1] ?? ''
      if (token.length === 0) {
        cursor = at + 1
        continue
      }
      rawMentions.push(token)
      parsedMentions.push({ token, unmatched: true })
      cursor = at + 1 + token.length
    }
    const routeKey = request.dedupeKey ?? request.requestId
    const baseKey = routeKey !== undefined
      ? `group-route:${request.groupId}:${routeKey}`
      : `group-route:${request.groupId}:${this.newMessageId()}`
    const userDedupeKey = routeKey !== undefined ? `user:${baseKey}` : undefined
    const mentionMode: 'explicit' | 'all' | 'coordinator' = allMentioned || rawMentions.some((token) => token.toLowerCase() === 'all')
      ? 'all'
      : rawMentions.length > 0
        ? 'explicit'
        : 'coordinator'
    if (userDedupeKey !== undefined) {
      const existingMessage = await this.store.getMessageByDedupe(request.groupId, request.ownerId, userDedupeKey)
      if (existingMessage !== null) {
        const existingTasks = (await this.store.listTasks(request.groupId, request.ownerId)).filter(
          (task) => task.dedupeKey?.startsWith(`${baseKey}:task:`) === true,
        )
        if (existingTasks.length > 0) {
          const selected = existingTasks
            .map((task) => task.assignedBotId)
            .filter((botId): botId is BotId => botId !== undefined)
          return {
            groupId: request.groupId,
            userMessage: existingMessage,
            selectedBotIds: [...new Set(selected)],
            mentions: rawMentions,
            mentionMode,
            tasks: existingTasks,
          }
        }
      }
    }
    let selected: BotId[] = []
    let mode: 'explicit' | 'all' | 'coordinator' = mentionMode
    let coordinatorPlanExecutionId: string | undefined
    const plannedTaskInfo = new Map<BotId, { title?: string; description?: string }>()
    if (mentionMode === 'all') {
      selected = memberInfos.map((info) => info.botId)
    } else if (mentionMode === 'explicit') {
      const available = memberInfos.map((info) => `@${info.name.replace(/\s+/g, '_')}`).join(', ')
      for (const mention of parsedMentions) {
        if (mention.unmatched === true) {
          throw validationError(`unknown mention @${mention.token}; available members: ${available} or @all`)
        }
        if (mention.botId === null) {
          throw validationError(`ambiguous mention @${mention.token}; use a unique member name`)
        }
        if (mention.botId === undefined || selected.includes(mention.botId)) continue
        selected.push(mention.botId)
      }
    } else {
      const coordinator = coordinatorInfo
      const memberLines = memberInfos
        .map((info) => `- ${info.name} (botId: ${info.botId})${info.botId === coordinator.botId ? ' [coordinator]' : ''}`)
        .join('\n')
      const planPrompt = [
        `You are the coordinator of the collaboration group "${group.name}".`,
        'Decide which group members should participate in responding to the user message.',
        'For general requests or requests needing multiple perspectives, include all relevant members.',
        'Respond with ONLY a JSON object, no markdown, no prose, no tool calls:',
        '{"participants":["<botId>"],"tasks":[{"botId":"<botId>","title":"<short task title>","description":"<specific instruction for this member>"}]}',
        'Use only the exact botId values listed below.',
        `Members:\n${memberLines}`,
        `User message:\n${request.message}`,
      ].join('\n')
      const planRequestId = `group-plan:${request.groupId}:${routeKey ?? this.newMessageId()}`
      const planRun = await this.runBotExecution(request.ownerId, coordinator.botId, planPrompt, planRequestId, { timeoutMs: 60_000, groupId: request.groupId })
      if (planRun.status !== 'completed') {
        const reason = planRun.failure?.message ?? planRun.status
        throw validationError(`group coordinator could not determine participants: ${reason}`)
      }
      const plan = parseCoordinatorPlan(planRun.outputSummary ?? '')
      coordinatorPlanExecutionId = planRun.executionId
      const planParticipants: BotId[] = []
      const collect = (value: unknown): void => {
        if (typeof value !== 'string') return
        const resolved = resolveBotRef(value)
        if (resolved !== null && !planParticipants.includes(resolved)) planParticipants.push(resolved)
      }
      if (Array.isArray(plan?.participants)) {
        for (const participant of plan.participants) collect(participant)
      }
      if (Array.isArray(plan?.tasks)) {
        for (const entry of plan.tasks) {
          if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
          const record = entry as Record<string, unknown>
          const resolved = typeof record['botId'] === 'string' ? resolveBotRef(record['botId']) : null
          if (resolved === null) continue
          if (!planParticipants.includes(resolved)) planParticipants.push(resolved)
          plannedTaskInfo.set(resolved, {
            ...(typeof record['title'] === 'string' && { title: record['title'].slice(0, 200) }),
            ...(typeof record['description'] === 'string' && { description: record['description'].slice(0, 3000) }),
          })
        }
      }
      if (planParticipants.length === 0) {
        throw validationError('group coordinator did not select any valid group members')
      }
      selected = planParticipants
      mode = 'coordinator'
    }
    if (selected.length === 0) throw validationError('group message selected no eligible members')
    const userMessage = await this.postUserMessage(request.ownerId, request.groupId, request.message, userDedupeKey)
    const coordinatorId = coordinatorInfo.botId
    const nameById = new Map(memberInfos.map((info) => [info.botId, info.name]))
    interface TaskSpec {
      readonly botId: BotId
      readonly title: string
      readonly description: string
      readonly dependsOnBots?: readonly BotId[]
    }
    const specs: TaskSpec[] = []
    const baseDescription = (botId: BotId): string => {
      const planned = plannedTaskInfo.get(botId)
      const name = nameById.get(botId) ?? String(botId)
      if (planned?.description !== undefined && planned.description.trim().length > 0) {
        return `${planned.description.trim()}\n\nUser message:\n${request.message}\n\nYou are ${name}. Respond with your own contribution only; never fabricate another member's response.`
      }
      return `${request.message}\n\nYou are ${name}. Respond directly to the user's group message with your own contribution. Do not fabricate or speak for other members.`
    }
    if (mode === 'explicit') {
      for (const botId of selected) {
        specs.push({
          botId,
          title: `${nameById.get(botId) ?? 'Member'} responds`,
          description: baseDescription(botId),
        })
      }
    } else {
      const others = selected.filter((botId) => botId !== coordinatorId)
      const coordinatorSelected = selected.includes(coordinatorId)
      if (coordinatorSelected && others.length > 0) {
        for (const botId of others) {
          specs.push({
            botId,
            title: `${nameById.get(botId) ?? 'Member'} contributes`,
            description: baseDescription(botId),
          })
        }
        specs.push({
          botId: coordinatorId,
          title: `${nameById.get(coordinatorId) ?? 'Coordinator'} response`,
          description: `${baseDescription(coordinatorId)}\n\nCompleted member contributions are appended below when you run. Add your own contribution and synthesize the real member contributions into the final response. Never fabricate member responses.`,
          dependsOnBots: others,
        })
      } else if (!coordinatorSelected && selected.length > 1) {
        for (const botId of selected) {
          specs.push({
            botId,
            title: `${nameById.get(botId) ?? 'Member'} contributes`,
            description: baseDescription(botId),
          })
        }
        specs.push({
          botId: coordinatorId,
          title: 'Group coordinator synthesis',
          description: `User message:\n${request.message}\n\nYou are coordinating the group. Completed member contributions are appended below when you run. Synthesize a final response grounded only in those real contributions. Do not fabricate member responses.`,
          dependsOnBots: selected,
        })
      } else {
        const botId = selected[0]!
        specs.push({
          botId,
          title: `${nameById.get(botId) ?? 'Member'} responds`,
          description: baseDescription(botId),
        })
      }
    }
    const tasks: GroupTask[] = []
    const taskIdByBot = new Map<BotId, TaskId>()
    let hadTask = false
    for (const spec of specs) {
      const dependsOn = spec.dependsOnBots
        ?.map((botId) => taskIdByBot.get(botId))
        .filter((taskId): taskId is TaskId => taskId !== undefined)
      const dedupeSuffix = taskIdByBot.has(spec.botId) ? `${spec.botId}:synthesis` : spec.botId
      const result = await this.addGroupTask({
        ownerId: request.ownerId,
        groupId: request.groupId,
        title: spec.title.slice(0, 200),
        description: spec.description.slice(0, 4000),
        ...(dependsOn !== undefined && dependsOn.length > 0 && { dependsOn }),
        assignedBotId: spec.botId,
        dedupeKey: `${baseKey}:task:${dedupeSuffix}`,
      })
      if (result.created) hadTask = true
      taskIdByBot.set(spec.botId, result.task.taskId)
      tasks.push(result.task)
    }
    return {
      groupId: request.groupId,
      userMessage,
      selectedBotIds: selected,
      mentions: rawMentions,
      mentionMode: mode,
      tasks,
      ...(hadTask && coordinatorPlanExecutionId !== undefined && { coordinatorPlanExecutionId }),
    }
  }

  async shareEvidence(request: ShareEvidenceRequest): Promise<SharedEvidence> {
    await this.requireMember(request.ownerId, request.groupId, request.sourceBotId)
    const evidence = createSharedEvidence({
      evidenceId: this.newEvidenceId(),
      groupId: request.groupId,
      ownerId: request.ownerId,
      sourceBotId: request.sourceBotId,
      kind: request.kind,
      content: request.content,
      shared: request.shared ?? true,
      now: this.now(),
    })
    await this.store.saveEvidence(evidence)
    return evidence
  }

  async listVisibleEvidence(
    ownerId: OwnerId,
    groupId: GroupId,
    requesterBotId: BotId,
  ): Promise<readonly SharedEvidence[]> {
    await this.requireMember(ownerId, groupId, requesterBotId)
    return this.store.listEvidence(groupId, ownerId, { sharedOnly: true })
  }

  // ------------------------------------------------------------------
  // Group execution
  // ------------------------------------------------------------------

  private async coordinatorOf(ownerId: OwnerId, groupId: GroupId): Promise<GroupMember> {
    const members = await this.store.listMembers(groupId, ownerId)
    const settings = await this.store.getGroupSettings(groupId, ownerId)
    const supervisorId = settings?.config.supervisorBotId
    const coordinator =
      members.find((member) => member.botId === supervisorId) ??
      members.find((member) => member.role === 'coordinator') ??
      members[0]
    if (coordinator === undefined) throw validationError('group has no members')
    return coordinator
  }

  private async cancelUnfinished(ownerId: OwnerId, groupId: GroupId, reason: string): Promise<readonly GroupTask[]> {
    const tasks = await this.store.listTasks(groupId, ownerId)
    const updated: GroupTask[] = []
    for (const task of tasks) {
      if (task.status !== 'pending' && task.status !== 'running') {
        updated.push(task)
        continue
      }
      const cancelled = transitionGroupTask(task, 'cancelled', this.now(), { errorMessage: reason })
      updated.push((await this.store.updateTask(cancelled, task.status)) ?? task)
    }
    return updated
  }

  async executeGroup(ownerId: OwnerId, groupId: GroupId, options?: ExecuteGroupOptions): Promise<GroupRunResult> {
    await this.requireGroup(ownerId, groupId)
    const coordinator = await this.coordinatorOf(ownerId, groupId)
    const budget = validateGroupBudget({ ...DEFAULT_GROUP_BUDGET, ...(options?.budget ?? {}) })
    const maxDurationMs = options?.timeoutMs ?? budget.maxDurationMs
    const startedAt = Date.now()
    const executedTaskIds = new Set<string>()
    const delegationIds: string[] = []
    let status: GroupRunResult['status'] | undefined
    let reason: string | undefined
    const initialTasks = await this.store.listTasks(groupId, ownerId)

    for (let iteration = 0; iteration < initialTasks.length * 2 + budget.maxTasks + 1; iteration += 1) {
      if (options?.signal?.aborted) {
        await this.cancelUnfinished(ownerId, groupId, 'group cancelled')
        status = 'cancelled'
        reason = 'cancelled'
        break
      }
      if (Date.now() - startedAt > maxDurationMs) {
        await this.cancelUnfinished(ownerId, groupId, 'group timeout exceeded')
        status = 'budget_exceeded'
        reason = 'group duration budget exceeded'
        break
      }
      const tasks = await this.store.listTasks(groupId, ownerId)
      const byId = new Map<string, GroupTask>(tasks.map((task) => [task.taskId, task]))
      let propagated = false
      for (const task of tasks) {
        if (task.status === 'pending' && hasFailedDependency(task, byId)) {
          const cancelled = transitionGroupTask(task, 'cancelled', this.now(), { errorMessage: 'dependency_failed' })
          await this.store.updateTask(cancelled, 'pending')
          propagated = true
        }
      }
      if (propagated) continue

      const ready = tasks.filter((task) => isTaskReady(task, byId))
      if (ready.length === 0) break
      if (executedTaskIds.size >= budget.maxTasks) {
        await this.cancelUnfinished(ownerId, groupId, 'group task budget exceeded')
        status = 'budget_exceeded'
        reason = 'group task budget exceeded'
        break
      }
      if (delegationIds.length >= budget.maxDelegations) {
        await this.cancelUnfinished(ownerId, groupId, 'group delegation budget exceeded')
        status = 'budget_exceeded'
        reason = 'group delegation budget exceeded'
        break
      }
      const task = ready[0]
      if (task === undefined) break
      if (task.assignedBotId === undefined) {
        const failed = transitionGroupTask(task, 'failed', this.now(), { errorMessage: 'task has no assigned bot' })
        await this.store.updateTask(failed, 'pending')
        continue
      }
      const running = transitionGroupTask(task, 'running', this.now())
      const claimed = await this.store.updateTask(running, 'pending')
      if (claimed === null) continue
      const assignedBotId = claimed.assignedBotId
      if (assignedBotId === undefined) continue
      executedTaskIds.add(claimed.taskId)
      const remainingMs = Math.max(1, maxDurationMs - (Date.now() - startedAt))

      let succeeded = false
      let resultSummary = ''
      let errorMessage = ''
      try {
        const dependencyResults = (claimed.dependsOn ?? [])
          .map((dependencyId) => byId.get(dependencyId))
          .filter(
            (dependency): dependency is GroupTask =>
              dependency !== undefined && dependency.status === 'completed' && (dependency.resultSummary ?? '').length > 0,
          )
          .map(
            (dependency) =>
              `[${dependency.assignedBotId ?? 'member'} · ${dependency.taskId}]\n${dependency.resultSummary ?? ''}`,
          )
        const message =
          dependencyResults.length > 0
            ? `${claimed.title}\n${claimed.description}\n\nCompleted member contributions (persisted results):\n${dependencyResults.join('\n\n')}`
            : `${claimed.title}\n${claimed.description}`
        if (assignedBotId === coordinator.botId) {
          const direct = await this.runBotExecution(
            ownerId,
            assignedBotId,
            message,
            `group:${groupId}:${claimed.taskId}`,
            { timeoutMs: remainingMs, groupId, ...(options?.signal !== undefined && { signal: options.signal }) },
          )
          if (direct.status === 'completed') {
            succeeded = true
            resultSummary = direct.outputSummary ?? ''
          } else {
            errorMessage = direct.failure?.message ?? `task ${direct.status}`
          }
        } else {
          const delegated = await this.delegate({
            ownerId,
            parentBotId: coordinator.botId,
            delegateBotId: assignedBotId,
            task: message,
            idempotencyKey: `group:${groupId}:${claimed.taskId}`,
          })
          delegationIds.push(delegated.delegation.delegationId)
          const finished = await this.runDelegation(ownerId, delegated.delegation.delegationId, {
            timeoutMs: remainingMs,
            groupId,
            ...(options?.signal !== undefined && { signal: options.signal }),
          })
          if (finished.status === 'completed') {
            succeeded = true
            resultSummary = finished.resultSummary ?? ''
          } else {
            errorMessage = finished.errorMessage ?? `delegation ${finished.status}`
          }
        }
      } catch (error) {
        const safe = safeErrorMessage(error)
        errorMessage = safe.message
      }

      if (succeeded) {
        const completed = transitionGroupTask(claimed, 'completed', this.now(), { resultSummary })
        await this.store.updateTask(completed, 'running')
        await this.postMessage({
          ownerId,
          groupId,
          senderBotId: assignedBotId,
          kind: 'result',
          content: resultSummary.length > 0 ? resultSummary : `task ${claimed.taskId} completed`,
          dedupeKey: `task-result:${claimed.taskId}`,
        }).catch(() => undefined)
      } else {
        const failedTask = transitionGroupTask(claimed, 'failed', this.now(), { errorMessage: redactSecrets(errorMessage) })
        await this.store.updateTask(failedTask, 'running')
      }
    }

    const finalTasks = await this.store.listTasks(groupId, ownerId)
    if (status === undefined) {
      if (finalTasks.some((task) => task.status === 'failed')) status = 'failed'
      else if (finalTasks.some((task) => task.status === 'cancelled')) status = 'cancelled'
      else status = 'completed'
    }
    return {
      groupId,
      status,
      tasks: finalTasks,
      executedTasks: executedTaskIds.size,
      delegationIds,
      ...(reason !== undefined && { reason }),
    }
  }
}
