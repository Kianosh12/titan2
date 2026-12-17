/**
 * Durable PersistentIntelligenceStore on SQLite (node:sqlite).
 * Schema: migrations/0006_persistent_intelligence.sql. Every query is
 * owner-scoped; schedule runs are unique per (owner, schedule, slot).
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { NoraError } from '../../domain/errors.js'
import type {
  BotId,
  ConversationId,
  ExecutionId,
  ExperienceId,
  MemoryId,
  OwnerId,
  ScheduleId,
  SkillId,
} from '../../domain/identifiers.js'
import type {
  ExperienceOutcome,
  ExperienceRecord,
  MemoryRecord,
  MemoryScope,
  ScheduleRecord,
  ScheduleRunRecord,
  ScheduleRunStatus,
  ScheduleStatus,
  SkillRecord,
  SkillStatus,
} from '../../domain/memory/persistent-intelligence.js'
import type {
  MemoryListFilter,
  PersistentIntelligenceStore,
} from '../../engine/contracts/persistent-intelligence-store.js'

function persistenceError(message: string): NoraError {
  return new NoraError({ category: 'persistence_error', message })
}

function text(row: Record<string, unknown>, key: string): string {
  return String(row[key] ?? '')
}

function optionalText(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key]
  return value === null || value === undefined ? undefined : String(value)
}

function mapMemory(row: Record<string, unknown>): MemoryRecord {
  const scope = text(row, 'scope') as MemoryScope
  const botId = optionalText(row, 'bot_id')
  const conversationId = optionalText(row, 'conversation_id')
  const key = optionalText(row, 'memory_key')
  const sourceExecutionId = optionalText(row, 'source_execution_id')
  const expiresAt = optionalText(row, 'expires_at')
  const deletedAt = optionalText(row, 'deleted_at')
  return {
    memoryId: text(row, 'memory_id') as MemoryId,
    ownerId: text(row, 'owner_id') as OwnerId,
    scope,
    ...(botId !== undefined && { botId: botId as BotId }),
    ...(conversationId !== undefined && { conversationId }),
    ...(key !== undefined && { key }),
    content: text(row, 'content'),
    importance: Number(row['importance'] ?? 0),
    tags: JSON.parse(text(row, 'tags_json') || '[]') as string[],
    ...(sourceExecutionId !== undefined && { sourceExecutionId: sourceExecutionId as ExecutionId }),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
    ...(expiresAt !== undefined && { expiresAt }),
    ...(deletedAt !== undefined && { deletedAt }),
  }
}

function mapExperience(row: Record<string, unknown>): ExperienceRecord {
  const executionId = optionalText(row, 'execution_id')
  return {
    experienceId: text(row, 'experience_id') as ExperienceId,
    ownerId: text(row, 'owner_id') as OwnerId,
    botId: text(row, 'bot_id') as BotId,
    ...(executionId !== undefined && { executionId: executionId as ExecutionId }),
    taskSummary: text(row, 'task_summary'),
    outcome: text(row, 'outcome') as ExperienceOutcome,
    lesson: text(row, 'lesson'),
    createdAt: text(row, 'created_at'),
  }
}

function mapSkill(row: Record<string, unknown>): SkillRecord {
  const sourceExperienceId = optionalText(row, 'source_experience_id')
  const validatedAt = optionalText(row, 'validated_at')
  return {
    skillId: text(row, 'skill_id') as SkillId,
    ownerId: text(row, 'owner_id') as OwnerId,
    name: text(row, 'name'),
    description: text(row, 'description'),
    instructions: text(row, 'instructions'),
    status: text(row, 'status') as SkillStatus,
    version: Number(row['version'] ?? 1),
    ...(sourceExperienceId !== undefined && { sourceExperienceId: sourceExperienceId as ExperienceId }),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
    ...(validatedAt !== undefined && { validatedAt }),
  }
}

function mapSchedule(row: Record<string, unknown>): ScheduleRecord {
  const lastRunAt = optionalText(row, 'last_run_at')
  const maxRunsRaw = row['max_runs']
  return {
    scheduleId: text(row, 'schedule_id') as ScheduleId,
    ownerId: text(row, 'owner_id') as OwnerId,
    botId: text(row, 'bot_id') as BotId,
    name: text(row, 'name'),
    task: text(row, 'task'),
    cadenceMs: Number(row['cadence_ms'] ?? 0),
    nextRunAt: text(row, 'next_run_at'),
    ...(lastRunAt !== undefined && { lastRunAt }),
    status: text(row, 'status') as ScheduleStatus,
    ...(maxRunsRaw !== null && maxRunsRaw !== undefined && { maxRuns: Number(maxRunsRaw) }),
    runCount: Number(row['run_count'] ?? 0),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  }
}

function mapScheduleRun(row: Record<string, unknown>): ScheduleRunRecord {
  const executionId = optionalText(row, 'execution_id')
  const errorMessage = optionalText(row, 'error_message')
  return {
    runId: text(row, 'run_id'),
    scheduleId: text(row, 'schedule_id') as ScheduleId,
    ownerId: text(row, 'owner_id') as OwnerId,
    scheduledFor: text(row, 'scheduled_for'),
    ...(executionId !== undefined && { executionId }),
    status: text(row, 'status') as ScheduleRunStatus,
    ...(errorMessage !== undefined && { errorMessage }),
    createdAt: text(row, 'created_at'),
  }
}

function wrap<T>(operation: () => T, label: string): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof NoraError) throw error
    throw persistenceError(`intelligence store ${label} failed: ${error instanceof Error ? error.message : 'unknown'}`)
  }
}

export class SqliteIntelligenceStore implements PersistentIntelligenceStore {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  static ensureSchema(db: DatabaseSync, migrationsDir: string): void {
    db.exec(readFileSync(join(migrationsDir, '0006_persistent_intelligence.sql'), 'utf8'))
    db.exec(readFileSync(join(migrationsDir, '0009_experience_uniqueness.sql'), 'utf8'))
  }

  // ------------------------------------------------------------------
  // Memories
  // ------------------------------------------------------------------

  async saveMemory(record: MemoryRecord): Promise<void> {
    wrap(() => {
      this.db
        .prepare(
          `INSERT INTO nora_memories (
             memory_id, owner_id, scope, bot_id, conversation_id, memory_key, content,
             importance, tags_json, source_execution_id, created_at, updated_at, expires_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(memory_id) DO UPDATE SET
             content = excluded.content,
             importance = excluded.importance,
             tags_json = excluded.tags_json,
             updated_at = excluded.updated_at,
             expires_at = excluded.expires_at,
             deleted_at = excluded.deleted_at
           WHERE nora_memories.owner_id = excluded.owner_id`,
        )
        .run(
          record.memoryId,
          record.ownerId,
          record.scope,
          record.botId ?? null,
          record.conversationId ?? null,
          record.key ?? null,
          record.content,
          record.importance,
          JSON.stringify(record.tags),
          record.sourceExecutionId ?? null,
          record.createdAt,
          record.updatedAt,
          record.expiresAt ?? null,
          record.deletedAt ?? null,
        )
    }, 'saveMemory')
  }

  async getMemory(memoryId: MemoryId, ownerId: OwnerId): Promise<MemoryRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_memories WHERE memory_id = ? AND owner_id = ?')
        .get(memoryId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapMemory(row)
    }, 'getMemory')
  }

  async findMemoryByKey(
    ownerId: OwnerId,
    filter: {
      readonly scope: MemoryScope
      readonly botId?: BotId
      readonly conversationId?: string
      readonly key: string
    },
  ): Promise<MemoryRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM nora_memories
           WHERE owner_id = ? AND scope = ? AND memory_key = ? AND deleted_at IS NULL
             AND bot_id IS ? AND conversation_id IS ?`,
        )
        .get(ownerId, filter.scope, filter.key, filter.botId ?? null, filter.conversationId ?? null) as
        | Record<string, unknown>
        | undefined
      return row === undefined ? null : mapMemory(row)
    }, 'findMemoryByKey')
  }

  async listMemories(ownerId: OwnerId, filter?: MemoryListFilter): Promise<readonly MemoryRecord[]> {
    return wrap(() => {
      const clauses = ['owner_id = ?']
      const params: (string | null)[] = [ownerId]
      if (filter?.scope !== undefined) {
        clauses.push('scope = ?')
        params.push(filter.scope)
      }
      if (filter?.botId !== undefined) {
        clauses.push('bot_id = ?')
        params.push(filter.botId)
      }
      if (filter?.conversationId !== undefined) {
        clauses.push('conversation_id = ?')
        params.push(filter.conversationId)
      }
      const rows = this.db
        .prepare(`SELECT * FROM nora_memories WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, memory_id ASC`)
        .all(...params) as Record<string, unknown>[]
      return rows.map(mapMemory)
    }, 'listMemories')
  }

  async updateMemory(record: MemoryRecord, expectedUpdatedAt?: string): Promise<MemoryRecord | null> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE nora_memories SET
             content = ?, importance = ?, tags_json = ?, updated_at = ?, expires_at = ?, deleted_at = ?
           WHERE memory_id = ? AND owner_id = ? AND (? IS NULL OR updated_at = ?)`,
        )
        .run(
          record.content,
          record.importance,
          JSON.stringify(record.tags),
          record.updatedAt,
          record.expiresAt ?? null,
          record.deletedAt ?? null,
          record.memoryId,
          record.ownerId,
          expectedUpdatedAt ?? null,
          expectedUpdatedAt ?? null,
        )
      return Number(result.changes) > 0 ? record : null
    }, 'updateMemory')
  }

  async deleteMemory(memoryId: MemoryId, ownerId: OwnerId, now: string): Promise<MemoryRecord | null> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE nora_memories SET deleted_at = ?, updated_at = ?
           WHERE memory_id = ? AND owner_id = ? AND deleted_at IS NULL`,
        )
        .run(now, now, memoryId, ownerId)
      if (Number(result.changes) === 0) return null
      const row = this.db
        .prepare('SELECT * FROM nora_memories WHERE memory_id = ? AND owner_id = ?')
        .get(memoryId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapMemory(row)
    }, 'deleteMemory')
  }

  async purgeMemory(memoryId: MemoryId, ownerId: OwnerId): Promise<boolean> {
    return wrap(() => {
      const result = this.db
        .prepare('DELETE FROM nora_memories WHERE memory_id = ? AND owner_id = ?')
        .run(memoryId, ownerId)
      return Number(result.changes) > 0
    }, 'purgeMemory')
  }

  // ------------------------------------------------------------------
  // Experiences
  // ------------------------------------------------------------------

  async saveExperience(record: ExperienceRecord): Promise<void> {
    wrap(() => {
      if (record.executionId !== undefined) {
        const existing = this.db
          .prepare('SELECT experience_id FROM nora_experiences WHERE owner_id = ? AND execution_id = ?')
          .get(record.ownerId, record.executionId) as Record<string, unknown> | undefined
        if (existing !== undefined && String(existing['experience_id']) !== record.experienceId) return
      }
      try {
        this.db
          .prepare(
            `INSERT INTO nora_experiences (
               experience_id, owner_id, bot_id, execution_id, task_summary, outcome, lesson, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(experience_id) DO UPDATE SET
               task_summary = excluded.task_summary,
               outcome = excluded.outcome,
               lesson = excluded.lesson
             WHERE nora_experiences.owner_id = excluded.owner_id`,
          )
          .run(
            record.experienceId,
            record.ownerId,
            record.botId,
            record.executionId ?? null,
            record.taskSummary,
            record.outcome,
            record.lesson,
            record.createdAt,
          )
      } catch (error) {
        // A concurrent writer won the (owner_id, execution_id) race; the
        // first valid experience for an execution is kept.
        if (record.executionId !== undefined && error instanceof Error && /UNIQUE/i.test(error.message)) return
        throw error
      }
    }, 'saveExperience')
  }

  async getExperienceByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<ExperienceRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_experiences WHERE owner_id = ? AND execution_id = ? ORDER BY created_at ASC, experience_id ASC LIMIT 1')
        .get(ownerId, executionId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapExperience(row)
    }, 'getExperienceByExecution')
  }

  async getExperience(experienceId: ExperienceId, ownerId: OwnerId): Promise<ExperienceRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_experiences WHERE experience_id = ? AND owner_id = ?')
        .get(experienceId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapExperience(row)
    }, 'getExperience')
  }

  async listExperiences(
    ownerId: OwnerId,
    filter?: { readonly botId?: BotId; readonly limit?: number },
  ): Promise<readonly ExperienceRecord[]> {
    return wrap(() => {
      const clauses = ['owner_id = ?']
      const params: string[] = [ownerId]
      if (filter?.botId !== undefined) {
        clauses.push('bot_id = ?')
        params.push(filter.botId)
      }
      const limit = filter?.limit !== undefined && filter.limit > 0 ? ` LIMIT ${Math.floor(filter.limit)}` : ''
      const rows = this.db
        .prepare(`SELECT * FROM nora_experiences WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, experience_id DESC${limit}`)
        .all(...params) as Record<string, unknown>[]
      return rows.map(mapExperience)
    }, 'listExperiences')
  }

  // ------------------------------------------------------------------
  // Skills
  // ------------------------------------------------------------------

  async saveSkill(record: SkillRecord): Promise<void> {
    wrap(() => {
      this.db
        .prepare(
          `INSERT INTO nora_skills (
             skill_id, owner_id, name, description, instructions, status, version,
             source_experience_id, created_at, updated_at, validated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(skill_id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             instructions = excluded.instructions,
             status = excluded.status,
             version = excluded.version,
             updated_at = excluded.updated_at,
             validated_at = excluded.validated_at
           WHERE nora_skills.owner_id = excluded.owner_id`,
        )
        .run(
          record.skillId,
          record.ownerId,
          record.name,
          record.description,
          record.instructions,
          record.status,
          record.version,
          record.sourceExperienceId ?? null,
          record.createdAt,
          record.updatedAt,
          record.validatedAt ?? null,
        )
    }, 'saveSkill')
  }

  async getSkill(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_skills WHERE skill_id = ? AND owner_id = ?')
        .get(skillId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapSkill(row)
    }, 'getSkill')
  }

  async findSkillByName(ownerId: OwnerId, name: string): Promise<SkillRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_skills WHERE owner_id = ? AND name = ?')
        .get(ownerId, name) as Record<string, unknown> | undefined
      return row === undefined ? null : mapSkill(row)
    }, 'findSkillByName')
  }

  async listSkills(ownerId: OwnerId): Promise<readonly SkillRecord[]> {
    return wrap(() => {
      const rows = this.db
        .prepare('SELECT * FROM nora_skills WHERE owner_id = ? ORDER BY name ASC, skill_id ASC')
        .all(ownerId) as Record<string, unknown>[]
      return rows.map(mapSkill)
    }, 'listSkills')
  }

  async updateSkill(record: SkillRecord, expectedVersion?: number): Promise<SkillRecord | null> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE nora_skills SET
             description = ?, instructions = ?, status = ?, version = ?,
             updated_at = ?, validated_at = ?
           WHERE skill_id = ? AND owner_id = ? AND (? IS NULL OR version = ?)`,
        )
        .run(
          record.description,
          record.instructions,
          record.status,
          record.version,
          record.updatedAt,
          record.validatedAt ?? null,
          record.skillId,
          record.ownerId,
          expectedVersion ?? null,
          expectedVersion ?? null,
        )
      return Number(result.changes) > 0 ? record : null
    }, 'updateSkill')
  }

  // ------------------------------------------------------------------
  // Schedules
  // ------------------------------------------------------------------

  async saveSchedule(record: ScheduleRecord): Promise<void> {
    wrap(() => {
      this.db
        .prepare(
          `INSERT INTO nora_schedules (
             schedule_id, owner_id, bot_id, name, task, cadence_ms, next_run_at, last_run_at,
             status, max_runs, run_count, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(schedule_id) DO UPDATE SET
             name = excluded.name,
             task = excluded.task,
             cadence_ms = excluded.cadence_ms,
             next_run_at = excluded.next_run_at,
             last_run_at = excluded.last_run_at,
             status = excluded.status,
             max_runs = excluded.max_runs,
             run_count = excluded.run_count,
             updated_at = excluded.updated_at
           WHERE nora_schedules.owner_id = excluded.owner_id`,
        )
        .run(
          record.scheduleId,
          record.ownerId,
          record.botId,
          record.name,
          record.task,
          record.cadenceMs,
          record.nextRunAt,
          record.lastRunAt ?? null,
          record.status,
          record.maxRuns ?? null,
          record.runCount,
          record.createdAt,
          record.updatedAt,
        )
    }, 'saveSchedule')
  }

  async getSchedule(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare('SELECT * FROM nora_schedules WHERE schedule_id = ? AND owner_id = ?')
        .get(scheduleId, ownerId) as Record<string, unknown> | undefined
      return row === undefined ? null : mapSchedule(row)
    }, 'getSchedule')
  }

  async listSchedules(ownerId: OwnerId): Promise<readonly ScheduleRecord[]> {
    return wrap(() => {
      const rows = this.db
        .prepare('SELECT * FROM nora_schedules WHERE owner_id = ? ORDER BY created_at ASC, schedule_id ASC')
        .all(ownerId) as Record<string, unknown>[]
      return rows.map(mapSchedule)
    }, 'listSchedules')
  }

  async updateSchedule(record: ScheduleRecord, expectedUpdatedAt?: string): Promise<ScheduleRecord | null> {
    return wrap(() => {
      const result = this.db
        .prepare(
          `UPDATE nora_schedules SET
             next_run_at = ?, last_run_at = ?, status = ?, run_count = ?, updated_at = ?
           WHERE schedule_id = ? AND owner_id = ? AND (? IS NULL OR updated_at = ?)`,
        )
        .run(
          record.nextRunAt,
          record.lastRunAt ?? null,
          record.status,
          record.runCount,
          record.updatedAt,
          record.scheduleId,
          record.ownerId,
          expectedUpdatedAt ?? null,
          expectedUpdatedAt ?? null,
        )
      return Number(result.changes) > 0 ? record : null
    }, 'updateSchedule')
  }

  async deleteSchedule(scheduleId: ScheduleId, ownerId: OwnerId): Promise<boolean> {
    return wrap(() => {
      const result = this.db
        .prepare('DELETE FROM nora_schedules WHERE schedule_id = ? AND owner_id = ?')
        .run(scheduleId, ownerId)
      return Number(result.changes) > 0
    }, 'deleteSchedule')
  }

  async saveScheduleRun(record: ScheduleRunRecord): Promise<{ readonly run: ScheduleRunRecord; readonly appended: boolean }> {
    return wrap(() => {
      const existingRow = this.db
        .prepare(
          `SELECT * FROM nora_schedule_runs
           WHERE owner_id = ? AND schedule_id = ? AND scheduled_for = ?`,
        )
        .get(record.ownerId, record.scheduleId, record.scheduledFor) as Record<string, unknown> | undefined
      if (existingRow !== undefined) {
        const existing = mapScheduleRun(existingRow)
        if (existing.runId !== record.runId) {
          return { run: existing, appended: false }
        }
        this.db
          .prepare(
            `UPDATE nora_schedule_runs SET execution_id = ?, status = ?, error_message = ?
             WHERE run_id = ? AND owner_id = ?`,
          )
          .run(record.executionId ?? null, record.status, record.errorMessage ?? null, record.runId, record.ownerId)
        return { run: record, appended: false }
      }
      this.db
        .prepare(
          `INSERT INTO nora_schedule_runs (
             run_id, owner_id, schedule_id, scheduled_for, execution_id, status, error_message, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.runId,
          record.ownerId,
          record.scheduleId,
          record.scheduledFor,
          record.executionId ?? null,
          record.status,
          record.errorMessage ?? null,
          record.createdAt,
        )
      return { run: record, appended: true }
    }, 'saveScheduleRun')
  }

  async findScheduleRun(
    scheduleId: ScheduleId,
    ownerId: OwnerId,
    scheduledFor: string,
  ): Promise<ScheduleRunRecord | null> {
    return wrap(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM nora_schedule_runs WHERE owner_id = ? AND schedule_id = ? AND scheduled_for = ?`,
        )
        .get(ownerId, scheduleId, scheduledFor) as Record<string, unknown> | undefined
      return row === undefined ? null : mapScheduleRun(row)
    }, 'findScheduleRun')
  }

  async listScheduleRuns(ownerId: OwnerId, scheduleId?: ScheduleId): Promise<readonly ScheduleRunRecord[]> {
    return wrap(() => {
      const rows = (
        scheduleId === undefined
          ? this.db
              .prepare('SELECT * FROM nora_schedule_runs WHERE owner_id = ? ORDER BY scheduled_for DESC, run_id DESC')
              .all(ownerId)
          : this.db
              .prepare(
                `SELECT * FROM nora_schedule_runs WHERE owner_id = ? AND schedule_id = ?
                 ORDER BY scheduled_for DESC, run_id DESC`,
              )
              .all(ownerId, scheduleId)
      ) as Record<string, unknown>[]
      return rows.map(mapScheduleRun)
    }, 'listScheduleRuns')
  }
}

/** Compile-time guard that the adapter satisfies the full contract. */
export const SQLITE_INTELLIGENCE_STORE_CONTRACT: new (db: DatabaseSync) => PersistentIntelligenceStore = SqliteIntelligenceStore
