/**
 * Nora persistent intelligence domain (Phase 6): owner-scoped memories
 * split into conversation, working and long-term scopes; execution
 * experiences; a validated skill registry; and recurring schedules.
 * Pure domain rules — no engine, store or service dependency.
 */

import type {
  BotId,
  ExecutionId,
  ExperienceId,
  MemoryId,
  OwnerId,
  ScheduleId,
  SkillId,
} from '../identifiers.js'
import { validationError } from '../errors.js'
import { assertSafeText } from '../intelligence/content-policy.js'

export const MEMORY_SCOPES = ['conversation', 'working', 'long_term'] as const
export type MemoryScope = (typeof MEMORY_SCOPES)[number]

export const MEMORY_CONTENT_MAX_LENGTH = 8000
export const MEMORY_TAGS_MAX = 16
export const MEMORY_IMPORTANCE_MAX = 5

export interface MemoryRecord {
  readonly memoryId: MemoryId
  readonly ownerId: OwnerId
  readonly scope: MemoryScope
  readonly botId?: BotId
  readonly conversationId?: string
  readonly key?: string
  readonly content: string
  readonly importance: number
  readonly tags: readonly string[]
  readonly sourceExecutionId?: ExecutionId
  readonly createdAt: string
  readonly updatedAt: string
  readonly expiresAt?: string
  readonly deletedAt?: string
}

export interface CreateMemoryInput {
  readonly memoryId: MemoryId
  readonly ownerId: OwnerId
  readonly scope: MemoryScope
  readonly botId?: BotId
  readonly conversationId?: string
  readonly key?: string
  readonly content: string
  readonly importance?: number
  readonly tags?: readonly string[]
  readonly sourceExecutionId?: ExecutionId
  readonly ttlMs?: number
  readonly now: string
}

function validateScopeBindings(input: {
  readonly scope: MemoryScope
  readonly botId?: BotId
  readonly conversationId?: string
}): void {
  if (!MEMORY_SCOPES.includes(input.scope)) throw validationError(`memory.scope: invalid scope "${String(input.scope)}"`)
  if (input.scope === 'conversation' && (input.conversationId === undefined || input.conversationId.length === 0)) {
    throw validationError('memory.conversationId: conversation memory requires a conversation id')
  }
  if (input.scope === 'working' && input.botId === undefined) {
    throw validationError('memory.botId: working memory requires a bot id')
  }
}

export function createMemory(input: CreateMemoryInput): MemoryRecord {
  validateScopeBindings(input)
  assertSafeText(input.content.slice(0, MEMORY_CONTENT_MAX_LENGTH), 'memory.content', { rejectPoisoning: true })
  if (input.content.trim().length === 0) throw validationError('memory.content: must be non-empty')
  if (input.key !== undefined) {
    assertSafeText(input.key, 'memory.key')
    if (input.key.trim().length === 0) throw validationError('memory.key: must be non-empty when provided')
  }
  const importance = input.importance ?? 1
  if (!Number.isInteger(importance) || importance < 0 || importance > MEMORY_IMPORTANCE_MAX) {
    throw validationError(`memory.importance: must be an integer 0..${MEMORY_IMPORTANCE_MAX}`)
  }
  const tags = (input.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag.length > 0)
  if (tags.length > MEMORY_TAGS_MAX) throw validationError(`memory.tags: at most ${MEMORY_TAGS_MAX} tags`)
  for (const tag of tags) assertSafeText(tag, 'memory.tags')
  if (input.ttlMs !== undefined && (!Number.isInteger(input.ttlMs) || input.ttlMs < 1)) {
    throw validationError('memory.ttlMs: must be a positive integer')
  }
  const expiresAt = input.ttlMs === undefined
    ? undefined
    : new Date(Date.parse(input.now) + input.ttlMs).toISOString()
  return {
    memoryId: input.memoryId,
    ownerId: input.ownerId,
    scope: input.scope,
    ...(input.botId !== undefined && { botId: input.botId }),
    ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
    ...(input.key !== undefined && { key: input.key }),
    content: input.content.slice(0, MEMORY_CONTENT_MAX_LENGTH),
    importance,
    tags,
    ...(input.sourceExecutionId !== undefined && { sourceExecutionId: input.sourceExecutionId }),
    createdAt: input.now,
    updatedAt: input.now,
    ...(expiresAt !== undefined && { expiresAt }),
  }
}

export function updateMemoryContent(
  record: MemoryRecord,
  patch: { readonly content?: string; readonly importance?: number; readonly tags?: readonly string[]; readonly now: string },
): MemoryRecord {
  if (record.deletedAt !== undefined) throw validationError('memory: cannot update a deleted memory')
  if (patch.content !== undefined) {
    assertSafeText(patch.content.slice(0, MEMORY_CONTENT_MAX_LENGTH), 'memory.content', { rejectPoisoning: true })
    if (patch.content.trim().length === 0) throw validationError('memory.content: must be non-empty')
  }
  if (patch.importance !== undefined && (!Number.isInteger(patch.importance) || patch.importance < 0 || patch.importance > MEMORY_IMPORTANCE_MAX)) {
    throw validationError(`memory.importance: must be an integer 0..${MEMORY_IMPORTANCE_MAX}`)
  }
  const tags = patch.tags?.map((tag) => tag.trim()).filter((tag) => tag.length > 0)
  if (tags !== undefined) {
    if (tags.length > MEMORY_TAGS_MAX) throw validationError(`memory.tags: at most ${MEMORY_TAGS_MAX} tags`)
    for (const tag of tags) assertSafeText(tag, 'memory.tags')
  }
  return {
    ...record,
    ...(patch.content !== undefined && { content: patch.content.slice(0, MEMORY_CONTENT_MAX_LENGTH) }),
    ...(patch.importance !== undefined && { importance: patch.importance }),
    ...(tags !== undefined && { tags }),
    updatedAt: patch.now,
  }
}

export function isMemoryActive(record: MemoryRecord, now: string): boolean {
  if (record.deletedAt !== undefined) return false
  if (record.expiresAt !== undefined && record.expiresAt <= now) return false
  return true
}

export interface MemoryRetentionPolicy {
  readonly conversationMaxAgeMs?: number
  readonly workingMaxAgeMs?: number
  readonly longTermMaxAgeMs?: number
  readonly maxPerScope?: number
}

export function validateRetentionPolicy(policy: MemoryRetentionPolicy): MemoryRetentionPolicy {
  const values = [policy.conversationMaxAgeMs, policy.workingMaxAgeMs, policy.longTermMaxAgeMs]
  for (const value of values) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
      throw validationError('memoryRetention: max age values must be positive integers')
    }
  }
  if (policy.maxPerScope !== undefined && (!Number.isInteger(policy.maxPerScope) || policy.maxPerScope < 1)) {
    throw validationError('memoryRetention.maxPerScope: must be a positive integer')
  }
  return policy
}

/** Returns memory ids that exceed age or per-scope count limits (oldest/lowest importance first). */
export function memoriesExceedingRetention(
  records: readonly MemoryRecord[],
  policy: MemoryRetentionPolicy,
  now: string,
): readonly MemoryId[] {
  validateRetentionPolicy(policy)
  const nowMs = Date.parse(now)
  const toRemove = new Set<MemoryId>()
  const maxAgeFor = (scope: MemoryScope): number | undefined =>
    scope === 'conversation' ? policy.conversationMaxAgeMs : scope === 'working' ? policy.workingMaxAgeMs : policy.longTermMaxAgeMs

  for (const scope of MEMORY_SCOPES) {
    const active = records.filter((record) => record.scope === scope && isMemoryActive(record, now))
    const maxAge = maxAgeFor(scope)
    const surplus: MemoryRecord[] = []
    for (const record of active) {
      if (maxAge !== undefined && nowMs - Date.parse(record.updatedAt) > maxAge) {
        toRemove.add(record.memoryId)
      } else {
        surplus.push(record)
      }
    }
    if (policy.maxPerScope !== undefined && surplus.length > policy.maxPerScope) {
      const ordered = [...surplus].sort((a, b) => {
        if (a.importance !== b.importance) return a.importance - b.importance
        return a.updatedAt.localeCompare(b.updatedAt)
      })
      const overflow = ordered.slice(0, ordered.length - policy.maxPerScope)
      for (const record of overflow) toRemove.add(record.memoryId)
    }
  }
  return [...toRemove]
}

// ------------------------------------------------------------------
// Experiences
// ------------------------------------------------------------------

export type ExperienceOutcome = 'completed' | 'failed'

export interface ExperienceRecord {
  readonly experienceId: ExperienceId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId?: ExecutionId
  readonly taskSummary: string
  readonly outcome: ExperienceOutcome
  readonly lesson: string
  readonly createdAt: string
}

export function createExperience(input: {
  readonly experienceId: ExperienceId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId?: ExecutionId
  readonly taskSummary: string
  readonly outcome: ExperienceOutcome
  readonly lesson: string
  readonly now: string
}): ExperienceRecord {
  assertSafeText(input.taskSummary.slice(0, 1000), 'experience.taskSummary')
  assertSafeText(input.lesson.slice(0, 2000), 'experience.lesson', { rejectPoisoning: true })
  if (input.taskSummary.trim().length === 0) throw validationError('experience.taskSummary: must be non-empty')
  if (input.lesson.trim().length === 0) throw validationError('experience.lesson: must be non-empty')
  if (input.outcome !== 'completed' && input.outcome !== 'failed') throw validationError('experience.outcome: invalid')
  return {
    experienceId: input.experienceId,
    ownerId: input.ownerId,
    botId: input.botId,
    ...(input.executionId !== undefined && { executionId: input.executionId }),
    taskSummary: input.taskSummary.slice(0, 1000),
    outcome: input.outcome,
    lesson: input.lesson.slice(0, 2000),
    createdAt: input.now,
  }
}

// ------------------------------------------------------------------
// Skills
// ------------------------------------------------------------------

export const SKILL_STATUSES = ['draft', 'validated', 'deprecated'] as const
export type SkillStatus = (typeof SKILL_STATUSES)[number]

export interface SkillRecord {
  readonly skillId: SkillId
  readonly ownerId: OwnerId
  readonly name: string
  readonly description: string
  readonly instructions: string
  readonly status: SkillStatus
  readonly version: number
  readonly sourceExperienceId?: ExperienceId
  readonly createdAt: string
  readonly updatedAt: string
  readonly validatedAt?: string
}

export function createSkill(input: {
  readonly skillId: SkillId
  readonly ownerId: OwnerId
  readonly name: string
  readonly description: string
  readonly instructions: string
  readonly sourceExperienceId?: ExperienceId
  readonly now: string
}): SkillRecord {
  const name = input.name.trim()
  if (name.length === 0 || name.length > 100) throw validationError('skill.name: must be 1..100 characters')
  assertSafeText(name, 'skill.name')
  assertSafeText(input.description.slice(0, 1000), 'skill.description')
  if (input.description.trim().length === 0) throw validationError('skill.description: must be non-empty')
  assertSafeText(input.instructions.slice(0, 4000), 'skill.instructions', { rejectPoisoning: true })
  if (input.instructions.trim().length === 0) throw validationError('skill.instructions: must be non-empty')
  return {
    skillId: input.skillId,
    ownerId: input.ownerId,
    name,
    description: input.description.slice(0, 1000),
    instructions: input.instructions.slice(0, 4000),
    status: 'draft',
    version: 1,
    ...(input.sourceExperienceId !== undefined && { sourceExperienceId: input.sourceExperienceId }),
    createdAt: input.now,
    updatedAt: input.now,
  }
}

export function validateSkillRecord(record: SkillRecord, now: string): SkillRecord {
  if (record.status !== 'draft') throw validationError(`skill: only draft skills can be validated (status ${record.status})`)
  if (record.description.trim().length === 0 || record.instructions.trim().length === 0) {
    throw validationError('skill: description and instructions must be non-empty before validation')
  }
  assertSafeText(record.instructions, 'skill.instructions', { rejectPoisoning: true })
  return { ...record, status: 'validated', validatedAt: now, updatedAt: now }
}

export function reviseSkill(
  record: SkillRecord,
  patch: { readonly description?: string; readonly instructions?: string; readonly now: string },
): SkillRecord {
  if (record.status === 'deprecated') throw validationError('skill: cannot revise a deprecated skill')
  const description = patch.description ?? record.description
  const instructions = patch.instructions ?? record.instructions
  assertSafeText(description.slice(0, 1000), 'skill.description')
  assertSafeText(instructions.slice(0, 4000), 'skill.instructions', { rejectPoisoning: true })
  if (description.trim().length === 0 || instructions.trim().length === 0) {
    throw validationError('skill: description and instructions must be non-empty')
  }
  return {
    ...record,
    description: description.slice(0, 1000),
    instructions: instructions.slice(0, 4000),
    status: 'draft',
    version: record.version + 1,
    updatedAt: patch.now,
    validatedAt: undefined,
  }
}

export function assertSkillUsable(record: SkillRecord): void {
  if (record.status !== 'validated') {
    throw validationError(`skill: skill "${record.name}" is not validated (status ${record.status})`)
  }
}

export function deprecateSkill(record: SkillRecord, now: string): SkillRecord {
  if (record.status === 'deprecated') return record
  return { ...record, status: 'deprecated', updatedAt: now }
}

// ------------------------------------------------------------------
// Schedules
// ------------------------------------------------------------------

export const SCHEDULE_STATUSES = ['active', 'paused', 'completed'] as const
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number]
export const MIN_SCHEDULE_CADENCE_MS = 1_000
export const MAX_SCHEDULE_CADENCE_MS = 30 * 24 * 60 * 60 * 1000

export interface ScheduleRecord {
  readonly scheduleId: ScheduleId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly name: string
  readonly task: string
  readonly cadenceMs: number
  readonly nextRunAt: string
  readonly lastRunAt?: string
  readonly status: ScheduleStatus
  readonly maxRuns?: number
  readonly runCount: number
  readonly createdAt: string
  readonly updatedAt: string
}

export function createSchedule(input: {
  readonly scheduleId: ScheduleId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly name: string
  readonly task: string
  readonly cadenceMs: number
  readonly startAt?: string
  readonly maxRuns?: number
  readonly now: string
}): ScheduleRecord {
  const name = input.name.trim()
  if (name.length === 0 || name.length > 100) throw validationError('schedule.name: must be 1..100 characters')
  assertSafeText(name, 'schedule.name')
  assertSafeText(input.task.slice(0, 4000), 'schedule.task', { rejectPoisoning: true })
  if (input.task.trim().length === 0) throw validationError('schedule.task: must be non-empty')
  if (!Number.isInteger(input.cadenceMs) || input.cadenceMs < MIN_SCHEDULE_CADENCE_MS || input.cadenceMs > MAX_SCHEDULE_CADENCE_MS) {
    throw validationError(`schedule.cadenceMs: must be an integer ${MIN_SCHEDULE_CADENCE_MS}..${MAX_SCHEDULE_CADENCE_MS}`)
  }
  if (input.maxRuns !== undefined && (!Number.isInteger(input.maxRuns) || input.maxRuns < 1)) {
    throw validationError('schedule.maxRuns: must be a positive integer')
  }
  const startAt = input.startAt ?? input.now
  if (Number.isNaN(Date.parse(startAt))) throw validationError('schedule.startAt: invalid timestamp')
  return {
    scheduleId: input.scheduleId,
    ownerId: input.ownerId,
    botId: input.botId,
    name,
    task: input.task.slice(0, 4000),
    cadenceMs: input.cadenceMs,
    nextRunAt: new Date(Date.parse(startAt)).toISOString(),
    status: 'active',
    ...(input.maxRuns !== undefined && { maxRuns: input.maxRuns }),
    runCount: 0,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

export function isScheduleDue(record: ScheduleRecord, now: string): boolean {
  return record.status === 'active' && Date.parse(record.nextRunAt) <= Date.parse(now)
}

export function recordScheduleRun(record: ScheduleRecord, ranAt: string): ScheduleRecord {
  if (record.status !== 'active') throw validationError('schedule: only active schedules can run')
  const runCount = record.runCount + 1
  const completed = record.maxRuns !== undefined && runCount >= record.maxRuns
  const nextRunAt = new Date(Math.max(Date.parse(record.nextRunAt), Date.parse(ranAt)) + record.cadenceMs).toISOString()
  return {
    ...record,
    lastRunAt: ranAt,
    runCount,
    status: completed ? 'completed' : 'active',
    nextRunAt: completed ? record.nextRunAt : nextRunAt,
    updatedAt: ranAt,
  }
}

export function setScheduleStatus(record: ScheduleRecord, status: ScheduleStatus, now: string): ScheduleRecord {
  if (record.status === 'completed') throw validationError('schedule: a completed schedule cannot change status')
  if (status === 'completed') throw validationError('schedule: use run completion to finish a schedule')
  return { ...record, status, updatedAt: now }
}

export type ScheduleRunStatus = 'started' | 'completed' | 'failed'

export interface ScheduleRunRecord {
  readonly runId: string
  readonly scheduleId: ScheduleId
  readonly ownerId: OwnerId
  readonly scheduledFor: string
  readonly executionId?: string
  readonly status: ScheduleRunStatus
  readonly errorMessage?: string
  readonly createdAt: string
}
