/**
 * Versioned Bot Intelligence Profile service (Phase C §3.1). Every profile
 * write is owner-scoped, checks that the owner really owns the Personal Bot
 * through the existing PersonalBotService, creates a brand-new version and
 * never rewrites history (rollback is also a new version).
 */

import type { BotId, OwnerId } from '../../domain/identifiers.js'
import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { BotIntelligenceProfile, BotIntelligenceProfilePatch } from '../../domain/intelligence/bot-intelligence-profile.js'
import {
  defaultBotIntelligenceProfile,
  nextBotIntelligenceProfile,
  rollbackBotIntelligenceProfile,
  validateBotIntelligenceProfile,
} from '../../domain/intelligence/bot-intelligence-profile.js'
import type { BotIntelligenceStore } from '../../engine/contracts/bot-intelligence-store.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'

export interface BotIntelligenceProfileServiceDeps {
  readonly store: BotIntelligenceStore
  readonly personalBots: PersonalBotService
  readonly engine?: NoraEngine
  readonly now?: () => string
}

export class NoraBotIntelligenceProfileService {
  private readonly store: BotIntelligenceStore
  private readonly personalBots: PersonalBotService
  private readonly engine?: NoraEngine
  private readonly now: () => string

  constructor(deps: BotIntelligenceProfileServiceDeps) {
    this.store = deps.store
    this.personalBots = deps.personalBots
    this.engine = deps.engine
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  private publish(type: string, ownerId: OwnerId, payload: Record<string, unknown>): void {
    if (this.engine === undefined) return
    ;(this.engine.publishDomainEvent as (type: string, context: { ownerId: OwnerId }, payload: unknown) => unknown)(
      type,
      { ownerId },
      payload,
    )
  }

  private async assertOwnedBot(ownerId: OwnerId, botId: BotId): Promise<void> {
    await this.personalBots.getBot(botId, ownerId)
  }

  async getLatest(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile | null> {
    return this.store.getLatestProfile(ownerId, botId)
  }

  async getVersion(ownerId: OwnerId, botId: BotId, version: number): Promise<BotIntelligenceProfile | null> {
    return this.store.getProfileVersion(ownerId, botId, version)
  }

  async listVersions(ownerId: OwnerId, botId: BotId): Promise<readonly BotIntelligenceProfile[]> {
    return this.store.listProfileVersions(ownerId, botId)
  }

  async listLatest(ownerId: OwnerId): Promise<readonly BotIntelligenceProfile[]> {
    return this.store.listLatestProfiles(ownerId)
  }

  /** Creates version 1 with defaults (+ optional initial patch) if none exists. */
  async create(ownerId: OwnerId, botId: BotId, patch?: BotIntelligenceProfilePatch): Promise<BotIntelligenceProfile> {
    await this.assertOwnedBot(ownerId, botId)
    const existing = await this.store.getLatestProfile(ownerId, botId)
    if (existing !== null) {
      throw validationError(`bot "${botId}" already has an intelligence profile (version ${existing.version})`)
    }
    const now = this.now()
    const base = defaultBotIntelligenceProfile({ ownerId, botId, now })
    let profile = base
    if (patch !== undefined) {
      const next = nextBotIntelligenceProfile(base, patch, now)
      profile = { ...next, version: 1 }
      validateBotIntelligenceProfile(profile)
    }
    const saved = await this.store.saveProfileVersion(profile)
    if (saved.created) {
      this.publish('bot_intelligence.profile.created', ownerId, {
        botId,
        profileId: saved.profile.profileId,
        version: saved.profile.version,
      })
    }
    return saved.profile
  }

  async getOrCreateDefault(ownerId: OwnerId, botId: BotId): Promise<BotIntelligenceProfile> {
    await this.assertOwnedBot(ownerId, botId)
    const existing = await this.store.getLatestProfile(ownerId, botId)
    if (existing !== null) return existing
    return this.create(ownerId, botId)
  }

  async update(
    ownerId: OwnerId,
    botId: BotId,
    patch: BotIntelligenceProfilePatch,
    options: { readonly expectedVersion?: number } = {},
  ): Promise<BotIntelligenceProfile> {
    await this.assertOwnedBot(ownerId, botId)
    const current = await this.store.getLatestProfile(ownerId, botId)
    if (current === null) throw resourceNotFoundError(`bot "${botId}" has no intelligence profile`)
    if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) {
      throw validationError(
        `bot intelligence profile conflict: expected version ${options.expectedVersion} but latest is ${current.version}`,
      )
    }
    const next = nextBotIntelligenceProfile(current, patch, this.now())
    const saved = await this.store.saveProfileVersion(next)
    if (!saved.created) {
      throw validationError(`bot intelligence profile conflict: version ${next.version} already exists`)
    }
    this.publish('bot_intelligence.profile.updated', ownerId, {
      botId,
      profileId: saved.profile.profileId,
      version: saved.profile.version,
    })
    return saved.profile
  }

  async rollback(ownerId: OwnerId, botId: BotId, targetVersion: number): Promise<BotIntelligenceProfile> {
    await this.assertOwnedBot(ownerId, botId)
    const current = await this.store.getLatestProfile(ownerId, botId)
    if (current === null) throw resourceNotFoundError(`bot "${botId}" has no intelligence profile`)
    const target = await this.store.getProfileVersion(ownerId, botId, targetVersion)
    if (target === null) throw resourceNotFoundError(`bot intelligence profile version ${targetVersion} does not exist`)
    const restored = rollbackBotIntelligenceProfile(current, target, this.now())
    const saved = await this.store.saveProfileVersion(restored)
    if (!saved.created) {
      throw validationError(`bot intelligence profile conflict: version ${restored.version} already exists`)
    }
    this.publish('bot_intelligence.profile.updated', ownerId, {
      botId,
      profileId: saved.profile.profileId,
      version: saved.profile.version,
      detail: `rollback to version ${targetVersion}`,
    })
    return saved.profile
  }
}
