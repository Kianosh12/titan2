/**
 * NoraSkillService (Phase 6): owner-scoped skill registry with explicit
 * draft → validated → deprecated lifecycle. Only validated skills are
 * ever usable at execution time; drafts and deprecated skills never are.
 */

import type { BotId, ExperienceId, OwnerId, SkillId } from '../../domain/identifiers.js'
import { SkillIdOf } from '../../domain/identifiers.js'
import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import {
  assertSkillUsable,
  createSkill,
  deprecateSkill,
  reviseSkill,
  validateSkillRecord,
  type SkillRecord,
} from '../../domain/memory/persistent-intelligence.js'
import type { PersistentIntelligenceStore } from '../../engine/contracts/persistent-intelligence-store.js'
import type { NoraExperienceService } from './nora-experience-service.js'

export interface NoraSkillServiceDeps {
  readonly store: PersistentIntelligenceStore
  readonly experiences: NoraExperienceService
  readonly now?: () => string
  readonly newSkillId?: () => SkillId
}

export interface CreateSkillRequest {
  readonly ownerId: OwnerId
  readonly name: string
  readonly description: string
  readonly instructions: string
  readonly sourceExperienceId?: ExperienceId
}

export interface CreateSkillFromExperienceRequest {
  readonly ownerId: OwnerId
  readonly experienceId: ExperienceId
  readonly name: string
  readonly description: string
  readonly instructions: string
}

export class NoraSkillService {
  private readonly store: PersistentIntelligenceStore
  private readonly experiences: NoraExperienceService
  private readonly now: () => string
  private readonly newSkillId: () => SkillId

  constructor(deps: NoraSkillServiceDeps) {
    this.store = deps.store
    this.experiences = deps.experiences
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newSkillId = deps.newSkillId ?? (() => SkillIdOf.create())
  }

  async create(request: CreateSkillRequest): Promise<SkillRecord> {
    const now = this.now()
    const skill = createSkill({
      skillId: this.newSkillId(),
      ownerId: request.ownerId,
      name: request.name,
      description: request.description,
      instructions: request.instructions,
      ...(request.sourceExperienceId !== undefined && { sourceExperienceId: request.sourceExperienceId }),
      now,
    })
    if (request.sourceExperienceId !== undefined) {
      await this.experiences.requireOwned(request.sourceExperienceId, request.ownerId)
    }
    const existing = await this.store.findSkillByName(request.ownerId, skill.name)
    if (existing !== null) throw validationError(`skill "${skill.name}" already exists for this owner`)
    await this.store.saveSkill(skill)
    return skill
  }

  async createFromExperience(request: CreateSkillFromExperienceRequest): Promise<SkillRecord> {
    const experience = await this.experiences.requireOwned(request.experienceId, request.ownerId)
    return this.create({
      ownerId: request.ownerId,
      name: request.name,
      description: request.description,
      instructions: request.instructions,
      sourceExperienceId: experience.experienceId,
    })
  }

  async get(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord | null> {
    return this.store.getSkill(skillId, ownerId)
  }

  async list(ownerId: OwnerId, filter?: { readonly status?: SkillRecord['status'] }): Promise<readonly SkillRecord[]> {
    const skills = await this.store.listSkills(ownerId)
    if (filter?.status === undefined) return skills
    return skills.filter((skill) => skill.status === filter.status)
  }

  async validate(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord> {
    const record = await this.requireOwned(skillId, ownerId)
    const validated = validateSkillRecord(record, this.now())
    const saved = await this.store.updateSkill(validated, record.version)
    if (saved === null) throw validationError(`skill "${skillId}" was modified concurrently`)
    return saved
  }

  async revise(
    skillId: SkillId,
    ownerId: OwnerId,
    patch: { readonly description?: string; readonly instructions?: string },
  ): Promise<SkillRecord> {
    const record = await this.requireOwned(skillId, ownerId)
    const revised = reviseSkill(record, { ...patch, now: this.now() })
    const saved = await this.store.updateSkill(revised, record.version)
    if (saved === null) throw validationError(`skill "${skillId}" was modified concurrently`)
    return saved
  }

  async deprecate(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord> {
    const record = await this.requireOwned(skillId, ownerId)
    const deprecated = deprecateSkill(record, this.now())
    const saved = await this.store.updateSkill(deprecated, record.version)
    if (saved === null) throw validationError(`skill "${skillId}" was modified concurrently`)
    return saved
  }

  /** Validated skills usable for execution context (never drafts). */
  async usableSkills(ownerId: OwnerId, filter?: { readonly botId?: BotId }): Promise<readonly SkillRecord[]> {
    void filter
    const skills = await this.store.listSkills(ownerId)
    return skills.filter((skill) => {
      if (skill.status !== 'validated') return false
      assertSkillUsable(skill)
      return true
    })
  }

  private async requireOwned(skillId: SkillId, ownerId: OwnerId): Promise<SkillRecord> {
    const record = await this.store.getSkill(skillId, ownerId)
    if (record === null) throw resourceNotFoundError(`skill "${skillId}" does not exist for this owner`)
    return record
  }
}
