/**
 * NoraIntelligenceService (Phase 6): application facade implementing the
 * runtime intelligence port. It assembles bounded, owner-scoped recall
 * entries from memories, recent lessons and validated skills, and records
 * execution outcomes as experiences. Recalled content is reference data,
 * never an override of bot or system instructions.
 */

import type { OwnerId } from '../../domain/identifiers.js'
import { redactSecrets } from '../../domain/intelligence/content-policy.js'
import type {
  RecalledIntelligenceEntry,
  RuntimeIntelligenceOutcomeInput,
  RuntimeIntelligencePort,
  RuntimeIntelligencePrepareInput,
} from '../../engine/contracts/intelligence-runtime.js'
import type { NoraExperienceService } from './nora-experience-service.js'
import type { NoraMemoryService } from './nora-memory-service.js'
import type { NoraSkillService } from './nora-skill-service.js'

export interface NoraIntelligenceServiceDeps {
  readonly memories: NoraMemoryService
  readonly experiences: NoraExperienceService
  readonly skills: NoraSkillService
  readonly maxEntries?: number
  readonly maxChars?: number
}

const DEFAULT_MAX_ENTRIES = 8
const DEFAULT_MAX_CHARS = 4000

export class NoraIntelligenceService implements RuntimeIntelligencePort {
  private readonly memories: NoraMemoryService
  private readonly experiences: NoraExperienceService
  private readonly skills: NoraSkillService
  private readonly maxEntries: number
  private readonly maxChars: number

  constructor(deps: NoraIntelligenceServiceDeps) {
    this.memories = deps.memories
    this.experiences = deps.experiences
    this.skills = deps.skills
    this.maxEntries = deps.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxChars = deps.maxChars ?? DEFAULT_MAX_CHARS
  }

  async prepareContext(input: RuntimeIntelligencePrepareInput): Promise<readonly RecalledIntelligenceEntry[]> {
    const entries: RecalledIntelligenceEntry[] = []
    let used = 0
    const push = (entry: RecalledIntelligenceEntry): boolean => {
      if (entries.length >= this.maxEntries) return false
      const remaining = this.maxChars - used
      if (remaining <= 0) return false
      const content = entry.content.slice(0, remaining)
      used += content.length
      entries.push({ ...entry, content })
      return true
    }

    const skills = await this.skills.usableSkills(input.ownerId)
    const allowedRefs = input.allowedCapabilityRefs
    for (const skill of skills) {
      if (skill.status !== 'validated') continue
      if (
        allowedRefs !== undefined &&
        !allowedRefs.some(
          (ref) =>
            ref === `skill:${skill.name}` ||
            ref === `skill:${String(skill.skillId)}` ||
            ref === skill.name ||
            ref === String(skill.skillId),
        )
      ) {
        continue
      }
      if (!push({ kind: 'skill', label: skill.name, content: skill.instructions })) break
    }

    const recalled = await this.memories.recall({
      ownerId: input.ownerId,
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
      query: input.query,
      maxEntries: Math.max(1, this.maxEntries - entries.length),
      maxChars: Math.max(1, this.maxChars - used),
    })
    for (const memory of recalled) {
      if (!push({ kind: 'memory', label: `${memory.scope}`, content: memory.content })) break
    }

    if (input.botId !== undefined) {
      const lessons = await this.experiences.retrieveLessons({
        ownerId: input.ownerId,
        botId: input.botId,
        query: input.query,
        limit: 3,
      })
      for (const experience of lessons) {
        if (!push({ kind: 'experience', label: experience.outcome, content: experience.lesson })) break
      }
    }
    return entries
  }

  async recordOutcome(input: RuntimeIntelligenceOutcomeInput): Promise<void> {
    if (input.botId === undefined) return
    await this.experiences.record({
      ownerId: input.ownerId,
      botId: input.botId,
      executionId: input.executionId,
      taskSummary: input.taskSummary.slice(0, 1000),
      outcome: input.outcome,
      lesson: redactSecrets(input.lesson).slice(0, 2000),
    })
  }
}


