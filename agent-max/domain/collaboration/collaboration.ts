/**
 * Nora collaboration domain (Phase 5): delegations between Nora-owned
 * bots, collaboration groups, dependency-aware tasks, structured group
 * messages and controlled evidence sharing. Pure domain rules — no
 * engine, store or service dependency.
 */

import type { BotId, EvidenceId, GroupId, MessageId, OwnerId, TaskId } from '../identifiers.js'
import { validationError } from '../errors.js'
import { assertSafeText } from '../intelligence/content-policy.js'

export const MAX_DELEGATION_DEPTH = 3
export const GROUP_TITLE_MAX_LENGTH = 200
export const GROUP_CONTENT_MAX_LENGTH = 4000

export type DelegationStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface DelegationRecord {
  readonly delegationId: string
  readonly ownerId: OwnerId
  readonly parentBotId: BotId
  readonly delegateBotId: BotId
  readonly parentExecutionId?: string
  readonly executionId?: string
  readonly task: string
  readonly depth: number
  readonly status: DelegationStatus
  readonly resultSummary?: string
  readonly errorCategory?: string
  readonly errorMessage?: string
  readonly idempotencyKey?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface DelegationDraft {
  readonly delegationId: string
  readonly ownerId: OwnerId
  readonly parentBotId: BotId
  readonly delegateBotId: BotId
  readonly parentExecutionId?: string
  readonly task: string
  readonly depth: number
  readonly idempotencyKey?: string
  readonly now: string
}

export function createDelegation(draft: DelegationDraft): DelegationRecord {
  if (draft.parentBotId === draft.delegateBotId) {
    throw validationError('delegation: a bot cannot delegate to itself')
  }
  assertSafeText(draft.task, 'delegation.task', { rejectPoisoning: true })
  if (draft.task.trim().length === 0) throw validationError('delegation.task: must be non-empty')
  if (!Number.isInteger(draft.depth) || draft.depth < 1) throw validationError('delegation.depth: must be >= 1')
  if (draft.depth > MAX_DELEGATION_DEPTH) {
    throw validationError(`delegation: maximum depth ${MAX_DELEGATION_DEPTH} exceeded`)
  }
  return {
    delegationId: draft.delegationId,
    ownerId: draft.ownerId,
    parentBotId: draft.parentBotId,
    delegateBotId: draft.delegateBotId,
    ...(draft.parentExecutionId !== undefined && { parentExecutionId: draft.parentExecutionId }),
    task: draft.task,
    depth: draft.depth,
    status: 'pending',
    ...(draft.idempotencyKey !== undefined && { idempotencyKey: draft.idempotencyKey }),
    createdAt: draft.now,
    updatedAt: draft.now,
  }
}

/** Depth and cycle guard based on the parent chain of a bot delegation. */
export function assertDelegationChainAllowed(input: {
  readonly parentBotId: BotId
  readonly delegateBotId: BotId
  readonly ancestorBotIds: readonly BotId[]
  readonly nextDepth: number
}): void {
  if (input.parentBotId === input.delegateBotId) {
    throw validationError('delegation: a bot cannot delegate to itself')
  }
  if (input.ancestorBotIds.includes(input.delegateBotId)) {
    throw validationError('delegation: cycle detected in delegation chain')
  }
  if (input.nextDepth > MAX_DELEGATION_DEPTH) {
    throw validationError(`delegation: maximum depth ${MAX_DELEGATION_DEPTH} exceeded`)
  }
}

export function transitionDelegation(
  record: DelegationRecord,
  next: DelegationStatus,
  now: string,
  patch?: { readonly executionId?: string; readonly resultSummary?: string; readonly errorCategory?: string; readonly errorMessage?: string },
): DelegationRecord {
  const allowed: Record<DelegationStatus, readonly DelegationStatus[]> = {
    pending: ['running', 'cancelled', 'failed'],
    running: ['completed', 'failed', 'cancelled'],
    completed: [],
    failed: [],
    cancelled: [],
  }
  if (!allowed[record.status].includes(next)) {
    throw validationError(`delegation: illegal transition ${record.status} -> ${next}`)
  }
  if (patch?.resultSummary !== undefined) assertSafeText(patch.resultSummary.slice(0, GROUP_CONTENT_MAX_LENGTH), 'delegation.resultSummary')
  if (patch?.errorMessage !== undefined) assertSafeText(patch.errorMessage.slice(0, GROUP_CONTENT_MAX_LENGTH), 'delegation.errorMessage')
  return {
    ...record,
    status: next,
    ...(patch?.executionId !== undefined && { executionId: patch.executionId }),
    ...(patch?.resultSummary !== undefined && { resultSummary: patch.resultSummary.slice(0, GROUP_CONTENT_MAX_LENGTH) }),
    ...(patch?.errorCategory !== undefined && { errorCategory: patch.errorCategory }),
    ...(patch?.errorMessage !== undefined && { errorMessage: patch.errorMessage.slice(0, GROUP_CONTENT_MAX_LENGTH) }),
    updatedAt: now,
  }
}

// ------------------------------------------------------------------
// Groups
// ------------------------------------------------------------------

export type GroupRole = 'coordinator' | 'member'

export interface CollaborationGroup {
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly name: string
  readonly createdAt: string
}

export interface GroupConfig {
  readonly modelId?: string
  readonly modelLevel?: string
  readonly supervisorBotId?: BotId
  readonly memberModels?: Readonly<Record<string, string>>
  readonly adminBotIds?: readonly BotId[]
  readonly mutedBotIds?: readonly BotId[]
  readonly muteNotifications?: boolean
  readonly onlyAdminsAdd?: boolean
}

export interface GroupSettings {
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly archivedAt?: string
  readonly config: GroupConfig
}

export const USER_MESSAGE_SENDER = 'user' as BotId

export interface GroupMember {
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly role: GroupRole
  readonly joinedAt: string
}

export function createGroup(draft: { readonly groupId: GroupId; readonly ownerId: OwnerId; readonly name: string; readonly now: string }): CollaborationGroup {
  assertSafeText(draft.name, 'group.name')
  if (draft.name.trim().length === 0) throw validationError('group.name: must be non-empty')
  return { groupId: draft.groupId, ownerId: draft.ownerId, name: draft.name.slice(0, GROUP_TITLE_MAX_LENGTH), createdAt: draft.now }
}

export function createGroupMember(input: {
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly role: GroupRole
  readonly now: string
}): GroupMember {
  return { groupId: input.groupId, ownerId: input.ownerId, botId: input.botId, role: input.role, joinedAt: input.now }
}

export type GroupTaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface GroupTask {
  readonly taskId: TaskId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly title: string
  readonly description: string
  readonly dependsOn: readonly TaskId[]
  readonly assignedBotId?: BotId
  readonly status: GroupTaskStatus
  readonly resultSummary?: string
  readonly errorMessage?: string
  readonly attempts: number
  readonly dedupeKey?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface GroupTaskDraft {
  readonly taskId: TaskId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly title: string
  readonly description: string
  readonly dependsOn?: readonly TaskId[]
  readonly assignedBotId?: BotId
  readonly dedupeKey?: string
  readonly now: string
}

export function createGroupTask(draft: GroupTaskDraft): GroupTask {
  assertSafeText(draft.title, 'groupTask.title')
  assertSafeText(draft.description, 'groupTask.description', { rejectPoisoning: true })
  if (draft.title.trim().length === 0) throw validationError('groupTask.title: must be non-empty')
  const dependsOn = draft.dependsOn ?? []
  if (new Set(dependsOn).size !== dependsOn.length) throw validationError('groupTask.dependsOn: duplicate dependency')
  if (dependsOn.includes(draft.taskId)) throw validationError('groupTask.dependsOn: task cannot depend on itself')
  return {
    taskId: draft.taskId,
    groupId: draft.groupId,
    ownerId: draft.ownerId,
    title: draft.title.slice(0, GROUP_TITLE_MAX_LENGTH),
    description: draft.description.slice(0, GROUP_CONTENT_MAX_LENGTH),
    dependsOn,
    ...(draft.assignedBotId !== undefined && { assignedBotId: draft.assignedBotId }),
    status: 'pending',
    attempts: 0,
    ...(draft.dedupeKey !== undefined && { dedupeKey: draft.dedupeKey }),
    createdAt: draft.now,
    updatedAt: draft.now,
  }
}

/** Validates that every dependency exists in the same group and the graph is acyclic. */
export function validateTaskGraph(tasks: readonly GroupTask[]): void {
  const byId = new Map<string, GroupTask>(tasks.map((task) => [task.taskId as string, task]))
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (!byId.has(dep)) throw validationError(`groupTask: dependency ${dep} does not exist in the group`)
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw validationError('groupTask: dependency cycle detected')
    visiting.add(id)
    const task = byId.get(id)
    if (task !== undefined) {
      for (const dep of task.dependsOn) visit(dep)
    }
    visiting.delete(id)
    visited.add(id)
  }
  for (const task of tasks) visit(task.taskId)
}

export function transitionGroupTask(
  task: GroupTask,
  next: GroupTaskStatus,
  now: string,
  patch?: { readonly resultSummary?: string; readonly errorMessage?: string },
): GroupTask {
  const allowed: Record<GroupTaskStatus, readonly GroupTaskStatus[]> = {
    pending: ['running', 'cancelled', 'failed'],
    running: ['completed', 'failed', 'cancelled'],
    completed: [],
    failed: [],
    cancelled: [],
  }
  if (!allowed[task.status].includes(next)) {
    throw validationError(`groupTask: illegal transition ${task.status} -> ${next}`)
  }
  if (patch?.resultSummary !== undefined) assertSafeText(patch.resultSummary.slice(0, GROUP_CONTENT_MAX_LENGTH), 'groupTask.resultSummary')
  if (patch?.errorMessage !== undefined) assertSafeText(patch.errorMessage.slice(0, GROUP_CONTENT_MAX_LENGTH), 'groupTask.errorMessage')
  return {
    ...task,
    status: next,
    ...(patch?.resultSummary !== undefined && { resultSummary: patch.resultSummary.slice(0, GROUP_CONTENT_MAX_LENGTH) }),
    ...(patch?.errorMessage !== undefined && { errorMessage: patch.errorMessage.slice(0, GROUP_CONTENT_MAX_LENGTH) }),
    attempts: next === 'running' ? task.attempts + 1 : task.attempts,
    updatedAt: now,
  }
}

export function isTaskReady(task: GroupTask, byId: ReadonlyMap<string, GroupTask>): boolean {
  if (task.status !== 'pending') return false
  return task.dependsOn.every((dep) => byId.get(dep)?.status === 'completed')
}

export function hasFailedDependency(task: GroupTask, byId: ReadonlyMap<string, GroupTask>): boolean {
  return task.dependsOn.some((dep) => {
    const parent = byId.get(dep)
    return parent !== undefined && (parent.status === 'failed' || parent.status === 'cancelled')
  })
}

// ------------------------------------------------------------------
// Group messages and shared evidence
// ------------------------------------------------------------------

export type GroupMessageKind = 'note' | 'handoff' | 'question' | 'result'

export interface GroupMessage {
  readonly messageId: MessageId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly senderBotId: BotId
  readonly kind: GroupMessageKind
  readonly content: string
  readonly dedupeKey?: string
  readonly createdAt: string
}

export function createGroupMessage(input: {
  readonly messageId: MessageId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly senderBotId: BotId
  readonly kind: GroupMessageKind
  readonly content: string
  readonly dedupeKey?: string
  readonly now: string
}): GroupMessage {
  assertSafeText(input.content.slice(0, GROUP_CONTENT_MAX_LENGTH), 'groupMessage.content', { rejectPoisoning: true })
  if (input.content.trim().length === 0) throw validationError('groupMessage.content: must be non-empty')
  return {
    messageId: input.messageId,
    groupId: input.groupId,
    ownerId: input.ownerId,
    senderBotId: input.senderBotId,
    kind: input.kind,
    content: input.content.slice(0, GROUP_CONTENT_MAX_LENGTH),
    ...(input.dedupeKey !== undefined && { dedupeKey: input.dedupeKey }),
    createdAt: input.now,
  }
}

export interface SharedEvidence {
  readonly evidenceId: EvidenceId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly sourceBotId: BotId
  readonly kind: string
  readonly content: string
  readonly shared: boolean
  readonly createdAt: string
}

export function createSharedEvidence(input: {
  readonly evidenceId: EvidenceId
  readonly groupId: GroupId
  readonly ownerId: OwnerId
  readonly sourceBotId: BotId
  readonly kind: string
  readonly content: string
  readonly shared: boolean
  readonly now: string
}): SharedEvidence {
  assertSafeText(input.content.slice(0, GROUP_CONTENT_MAX_LENGTH), 'groupEvidence.content', { rejectPoisoning: true })
  assertSafeText(input.kind, 'groupEvidence.kind')
  if (input.kind.trim().length === 0) throw validationError('groupEvidence.kind: must be non-empty')
  return {
    evidenceId: input.evidenceId,
    groupId: input.groupId,
    ownerId: input.ownerId,
    sourceBotId: input.sourceBotId,
    kind: input.kind,
    content: input.content.slice(0, GROUP_CONTENT_MAX_LENGTH),
    shared: input.shared,
    createdAt: input.now,
  }
}

export interface GroupBudget {
  readonly maxTasks: number
  readonly maxDurationMs: number
  readonly maxDelegations: number
}

export const DEFAULT_GROUP_BUDGET: GroupBudget = {
  maxTasks: 8,
  maxDurationMs: 120_000,
  maxDelegations: 8,
}

export function validateGroupBudget(budget: GroupBudget): GroupBudget {
  if (!Number.isInteger(budget.maxTasks) || budget.maxTasks < 1) throw validationError('groupBudget.maxTasks: invalid')
  if (!Number.isInteger(budget.maxDelegations) || budget.maxDelegations < 1) throw validationError('groupBudget.maxDelegations: invalid')
  if (!Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1) throw validationError('groupBudget.maxDurationMs: invalid')
  return budget
}

export type GroupRunStatus = 'completed' | 'failed' | 'cancelled' | 'budget_exceeded'

export interface GroupRunResult {
  readonly groupId: GroupId
  readonly status: GroupRunStatus
  readonly tasks: readonly GroupTask[]
  readonly executedTasks: number
  readonly delegationIds: readonly string[]
  readonly reason?: string
}
