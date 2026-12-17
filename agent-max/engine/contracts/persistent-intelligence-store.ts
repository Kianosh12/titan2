/**
 * Persistent intelligence persistence contract (Phase 6): memories,
 * experiences, skills, schedules and schedule runs. Every method is
 * owner-scoped; adapters must never return another owner's records.
 */

import type {
  BotId,
  ExecutionId,
  ExperienceId,
  MemoryId,
  OwnerId,
  ScheduleId,
  SkillId,
} from '../../domain/identifiers.js'
import type {
  ExperienceRecord,
  MemoryRecord,
  MemoryScope,
  ScheduleRecord,
  ScheduleRunRecord,
  SkillRecord,
} from '../../domain/memory/persistent-intelligence.js'

export interface MemoryListFilter {
  readonly scope?: MemoryScope
  readonly botId?: BotId
  readonly conversationId?: string
}

export interface PersistentIntelligenceStore {
  saveMemory(record: MemoryRecord): Promise<void>
  getMemory(memoryId: MemoryId, ownerId: OwnerId): Promise<MemoryRecord | null>
  findMemoryByKey(ownerId: OwnerId, filter: {
    readonly scope: MemoryScope
    readonly botId?: BotId
    readonly conversationId?: string
    readonly key: string
  }): Promise<MemoryRecord | null>
  listMemories(ownerId: OwnerId, filter?: MemoryListFilter): Promise<readonly MemoryRecord[]>
  updateMemory(record: MemoryRecord, expectedUpdatedAt?: string): Promise<MemoryRecord | null>
  deleteMemory(memoryId: MemoryId, ownerId: OwnerId, now: string): Promise<MemoryRecord | null>
  purgeMemory(memoryId: MemoryId, ownerId: OwnerId): Promise<boolean>

  saveExperience(record: ExperienceRecord): Promise<void>
  getExperience(experienceId: ExperienceId, ownerId: OwnerId): Promise<ExperienceRecord | null>
  getExperienceByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<ExperienceRecord | null>
  listExperiences(ownerId: OwnerId, options?: { readonly botId?: BotId; readonly limit?: number }): Promise<readonly ExperienceRecord[]>

  saveSkill(record: SkillRecord): Promise<void>
  getSkill(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord | null>
  findSkillByName(ownerId: OwnerId, name: string): Promise<SkillRecord | null>
  listSkills(ownerId: OwnerId): Promise<readonly SkillRecord[]>
  updateSkill(record: SkillRecord, expectedVersion?: number): Promise<SkillRecord | null>

  saveSchedule(record: ScheduleRecord): Promise<void>
  getSchedule(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord | null>
  listSchedules(ownerId: OwnerId): Promise<readonly ScheduleRecord[]>
  updateSchedule(record: ScheduleRecord, expectedUpdatedAt?: string): Promise<ScheduleRecord | null>
  deleteSchedule(scheduleId: ScheduleId, ownerId: OwnerId): Promise<boolean>

  saveScheduleRun(record: ScheduleRunRecord): Promise<{ readonly run: ScheduleRunRecord; readonly appended: boolean }>
  findScheduleRun(scheduleId: ScheduleId, ownerId: OwnerId, scheduledFor: string): Promise<ScheduleRunRecord | null>
  listScheduleRuns(ownerId: OwnerId, scheduleId?: ScheduleId): Promise<readonly ScheduleRunRecord[]>
}
