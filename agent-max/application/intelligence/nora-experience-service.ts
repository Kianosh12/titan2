/**
 * NoraExperienceService (Phase 6): persists owner-scoped execution
 * experiences and retrieves bounded, relevant lessons. Learning never
 * mutates bot instructions; lessons are reference data only.
 */

import type { BotId, ExecutionId, ExperienceId, OwnerId } from '../../domain/identifiers.js'
import { ExperienceIdOf } from '../../domain/identifiers.js'
import { resourceNotFoundError } from '../../domain/errors.js'
import {
  createExperience,
  type ExperienceOutcome,
  type ExperienceRecord,
} from '../../domain/memory/persistent-intelligence.js'
import type { PersistentIntelligenceStore } from '../../engine/contracts/persistent-intelligence-store.js'

export interface NoraExperienceServiceDeps {
  readonly store: PersistentIntelligenceStore
  readonly now?: () => string
  readonly newExperienceId?: () => ExperienceId
}

export interface RecordExperienceInput {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly executionId?: ExecutionId
  readonly taskSummary: string
  readonly outcome: ExperienceOutcome
  readonly lesson: string
}

export interface LessonRecallInput {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly query: string
  readonly limit?: number
}

const MAX_LESSON_CHARS = 800

export class NoraExperienceService {
  private readonly store: PersistentIntelligenceStore
  private readonly now: () => string
  private readonly newExperienceId: () => ExperienceId

  constructor(deps: NoraExperienceServiceDeps) {
    this.store = deps.store
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newExperienceId = deps.newExperienceId ?? (() => ExperienceIdOf.create())
  }

  async record(input: RecordExperienceInput): Promise<ExperienceRecord> {
    if (input.executionId !== undefined) {
      const existing = await this.store.getExperienceByExecution(input.ownerId, input.executionId)
      if (existing !== null) return existing
    }
    const experience = createExperience({
      experienceId: this.newExperienceId(),
      ownerId: input.ownerId,
      botId: input.botId,
      ...(input.executionId !== undefined && { executionId: input.executionId }),
      taskSummary: input.taskSummary,
      outcome: input.outcome,
      lesson: input.lesson,
      now: this.now(),
    })
    await this.store.saveExperience(experience)
    return experience
  }

  async get(experienceId: ExperienceId, ownerId: OwnerId): Promise<ExperienceRecord | null> {
    return this.store.getExperience(experienceId, ownerId)
  }

  async list(ownerId: OwnerId, filter?: { readonly botId?: BotId; readonly limit?: number }): Promise<readonly ExperienceRecord[]> {
    return this.store.listExperiences(ownerId, filter)
  }

  /**
   * Retrieves bounded lessons for the owner's bot, preferring completed
   * experiences that match the current task, then most recent.
   */
  async retrieveLessons(input: LessonRecallInput): Promise<readonly ExperienceRecord[]> {
    const limit = Math.max(1, Math.min(input.limit ?? 5, 20))
    const records = await this.store.listExperiences(input.ownerId, { botId: input.botId, limit: 100 })
    const tokens = input.query
      .toLowerCase()
      .split(/[^\p{L}\p{N}_-]+/u)
      .filter((token) => token.length >= 3)
    const score = (record: ExperienceRecord): number => {
      const haystack = record.taskSummary.toLowerCase()
      let matches = 0
      for (const token of tokens) if (haystack.includes(token)) matches += 1
      return matches * 2 + (record.outcome === 'completed' ? 1 : 0)
    }
    return [...records]
      .sort((a, b) => {
        const diff = score(b) - score(a)
        if (diff !== 0) return diff
        return b.createdAt.localeCompare(a.createdAt)
      })
      .slice(0, limit)
      .map((record) => ({ ...record, lesson: record.lesson.slice(0, MAX_LESSON_CHARS) }))
  }

  async requireOwned(experienceId: ExperienceId, ownerId: OwnerId): Promise<ExperienceRecord> {
    const experience = await this.store.getExperience(experienceId, ownerId)
    if (experience === null) throw resourceNotFoundError(`experience "${experienceId}" does not exist for this owner`)
    return experience
  }
}
