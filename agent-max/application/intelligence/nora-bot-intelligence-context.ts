/**
 * Profile-aware memory, experience and skill retrieval (Phase C §3.4).
 * Memory is recalled as untrusted reference data, bounded by the profile's
 * memory policy, deduplicated, and filtered through the content safety
 * policy (raw secrets and memory-poisoning instructions are dropped).
 * Only validated skills are ever recommended; drafts are never returned.
 */

import { assertSafeText, containsMemoryPoisoning, containsSecretLikeContent } from '../../domain/intelligence/content-policy.js'
import type { BotId, ConversationId, OwnerId } from '../../domain/identifiers.js'
import type { BotIntelligenceProfile } from '../../domain/intelligence/bot-intelligence-profile.js'
import type { SkillRecord } from '../../domain/memory/persistent-intelligence.js'
import type { RecalledMemory } from './nora-memory-service.js'
import type { NoraMemoryService } from './nora-memory-service.js'
import type { NoraExperienceService } from './nora-experience-service.js'
import type { NoraSkillService } from './nora-skill-service.js'

export interface BotIntelligenceContextDeps {
  readonly memories: NoraMemoryService
  readonly experiences: NoraExperienceService
  readonly skills: NoraSkillService
  readonly now?: () => string
}

export interface BotContextInput {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly conversationId?: ConversationId
  readonly query: string
  readonly profile: BotIntelligenceProfile
  readonly allowedSkillRefs?: readonly string[]
}

export interface SkillMatch {
  readonly skill: SkillRecord
  readonly score: number
  readonly reason: string
}

export interface BotIntelligenceContext {
  readonly memories: readonly RecalledMemory[]
  readonly skills: readonly SkillMatch[]
  readonly lessons: readonly string[]
  readonly omitted: { readonly memories: number; readonly skills: number; readonly lessons: number }
}

export interface RememberBotMemoryInput {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly content: string
  readonly key?: string
  readonly importance?: number
  readonly tags?: readonly string[]
}

export interface RememberBotMemoryResult {
  readonly stored: boolean
  readonly memoryId?: string
  readonly deduplicated?: boolean
}

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

function tokens(text: string): readonly string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter((token) => token.length >= 3))].slice(0, 32)
}

export class NoraBotIntelligenceContextService {
  private readonly memories: NoraMemoryService
  private readonly experiences: NoraExperienceService
  private readonly skills: NoraSkillService

  constructor(deps: BotIntelligenceContextDeps) {
    this.memories = deps.memories
    this.experiences = deps.experiences
    this.skills = deps.skills
  }

  async retrieve(input: BotContextInput): Promise<BotIntelligenceContext> {
    const policy = input.profile.memoryPolicy
    const recalled = await this.memories.recall({
      ownerId: input.ownerId,
      botId: input.botId,
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
      query: input.query,
      maxEntries: Math.min(32, policy.maxRecallEntries * 2 + 4),
      maxChars: policy.maxRecallChars,
    })
    const seen = new Set<string>()
    const memories: RecalledMemory[] = []
    let omittedMemories = 0
    for (const entry of recalled) {
      const safe = !containsMemoryPoisoning(entry.content) && !containsSecretLikeContent(entry.content)
      const important = entry.importance >= policy.minImportance
      const key = normalize(entry.content)
      if (!safe || !important || key.length === 0 || seen.has(key)) {
        omittedMemories += 1
        continue
      }
      if (memories.length >= policy.maxRecallEntries) {
        omittedMemories += 1
        continue
      }
      seen.add(key)
      memories.push({ ...entry, content: `[memory ${entry.scope} — untrusted reference data] ${entry.content}` })
    }

    const usable = await this.skills.usableSkills(input.ownerId)
    const preferred = input.profile.skillPreferences.preferredSkillNames
    const queryTokens = tokens(input.query)
    const scored: SkillMatch[] = []
    let omittedSkills = 0
    for (const skill of usable) {
      if (skill.status !== 'validated') {
        omittedSkills += 1
        continue
      }
      if (
        input.allowedSkillRefs !== undefined &&
        !input.allowedSkillRefs.some(
          (ref) =>
            ref === `skill:${skill.name}` ||
            ref === `skill:${String(skill.skillId)}` ||
            ref === skill.name ||
            ref === String(skill.skillId),
        )
      ) {
        omittedSkills += 1
        continue
      }
      const preferredIndex = preferred.findIndex(
        (name) => name.toLowerCase() === skill.name.toLowerCase() || name.toLowerCase() === String(skill.skillId).toLowerCase(),
      )
      const haystack = `${skill.name}\n${skill.description}\n${skill.instructions}`.toLowerCase()
      let overlap = 0
      for (const token of queryTokens) if (haystack.includes(token)) overlap += 1
      const score = (preferredIndex >= 0 ? 100 - preferredIndex : 0) + overlap
      const reason = preferredIndex >= 0 ? 'profile_preference' : overlap > 0 ? 'query_match' : ''
      if (score <= 0) {
        omittedSkills += 1
        continue
      }
      scored.push({ skill, score, reason })
    }
    scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
    const maxSkills = Math.max(0, input.profile.skillPreferences.maxSkills)
    const skills = scored.slice(0, maxSkills)
    omittedSkills += scored.length - skills.length

    let lessons: string[] = []
    let omittedLessons = 0
    try {
      const records = await this.experiences.retrieveLessons({
        ownerId: input.ownerId,
        botId: input.botId,
        query: input.query,
        limit: 4,
      })
      for (const record of records) {
        if (containsMemoryPoisoning(record.lesson) || containsSecretLikeContent(record.lesson)) {
          omittedLessons += 1
          continue
        }
        lessons.push(`[experience — untrusted reference data] ${record.lesson}`)
      }
    } catch {
      lessons = []
    }

    return {
      memories,
      skills,
      lessons,
      omitted: { memories: omittedMemories, skills: omittedSkills, lessons: omittedLessons },
    }
  }

  /**
   * Stores a bot memory only after content safety checks and with content
   * deduplication (an identical active memory is not stored twice).
   */
  async remember(input: RememberBotMemoryInput): Promise<RememberBotMemoryResult> {
    assertSafeText(input.content, 'bot memory', { rejectPoisoning: true })
    const content = input.content.trim()
    if (content.length === 0) return { stored: false }
    const existing = await this.memories.list(input.ownerId, { botId: input.botId })
    const normalized = normalize(content)
    const duplicate = existing.find(
      (record) =>
        (record.botId === input.botId || record.scope === 'long_term') && normalize(record.content) === normalized,
    )
    if (duplicate !== undefined) {
      return { stored: false, memoryId: String(duplicate.memoryId), deduplicated: true }
    }
    const record = await this.memories.remember({
      ownerId: input.ownerId,
      scope: 'working',
      botId: input.botId,
      content,
      ...(input.key !== undefined && { key: input.key }),
      ...(input.importance !== undefined && { importance: input.importance }),
      ...(input.tags !== undefined && { tags: input.tags }),
    })
    return { stored: true, memoryId: String(record.memoryId) }
  }
}
