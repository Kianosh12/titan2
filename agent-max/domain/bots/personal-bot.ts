/**
 * PersonalBot — a persistent, independently configurable agent identity
 * belonging to exactly one owner (spec AMX-P2-002 §5). The bot is a
 * product-level identity over Nora's AgentDefinition: it references the
 * definition by stable `agentId` and never duplicates its configuration.
 *
 * Bot lifecycle (active/archived) is deliberately separate from execution
 * lifecycle: an active bot is selectable as a chat target, an archived one
 * is not — archiving never implies that executions or conversations were
 * deleted.
 */

import type { AgentId, BotId, OwnerId } from '../identifiers.js'
import { isIdOfKind } from '../identifiers.js'
import type { ValidationResult } from '../agents/agent-definition.js'
import { NoraError, validationError } from '../errors.js'

export const PERSONAL_BOT_STATUSES = ['active', 'archived'] as const
export type PersonalBotStatus = (typeof PERSONAL_BOT_STATUSES)[number]

/** Free-form but scalar-only product metadata; secrets are rejected. */
export type PersonalBotMetadata = Readonly<Record<string, string | number | boolean>>

export interface PersonalBot {
  readonly id: BotId
  readonly ownerId: OwnerId
  /** Stable reference into the AgentRegistry — the definition lives there. */
  readonly agentId: AgentId
  readonly displayName: string
  readonly description?: string
  /** Avatar descriptor for the product UI (icon id / skin reference). */
  readonly avatar?: string
  readonly status: PersonalBotStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
  /** Version of the AgentDefinition the bot currently exposes. */
  readonly activeVersion: number
  /** Marks the system-provided default bot of an owner. */
  readonly isDefault: boolean
  readonly metadata?: PersonalBotMetadata
}

export interface PersonalBotInput {
  readonly id: BotId
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly displayName: string
  readonly description?: string
  readonly avatar?: string
  readonly status?: PersonalBotStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
  readonly activeVersion: number
  readonly isDefault?: boolean
  readonly metadata?: PersonalBotMetadata
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

export const DISPLAY_NAME_MAX_LENGTH = 64
export const DESCRIPTION_MAX_LENGTH = 280
export const AVATAR_MAX_LENGTH = 128

export function validatePersonalBot(input: unknown): ValidationResult {
  const errors: string[] = []
  if (input === null || typeof input !== 'object') {
    return { ok: false, errors: ['personal bot must be an object'] }
  }
  const bot = input as Record<string, unknown>

  if (!isIdOfKind(bot.id, 'bot')) errors.push('id: must be a bot id with the "bot_" prefix')
  if (!isIdOfKind(bot.ownerId, 'owner')) errors.push('ownerId: must be an owner id with the "own_" prefix')
  if (!isIdOfKind(bot.agentId, 'agent')) errors.push('agentId: must be an agent id with the "agt_" prefix')

  if (typeof bot.displayName !== 'string' || bot.displayName.trim().length === 0) {
    errors.push('displayName: must be a non-empty string')
  } else if (bot.displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    errors.push(`displayName: must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`)
  }

  if (bot.description !== undefined && (typeof bot.description !== 'string' || bot.description.length > DESCRIPTION_MAX_LENGTH)) {
    errors.push(`description: must be a string of at most ${DESCRIPTION_MAX_LENGTH} characters`)
  }
  if (bot.avatar !== undefined && (typeof bot.avatar !== 'string' || bot.avatar.length === 0 || bot.avatar.length > AVATAR_MAX_LENGTH)) {
    errors.push(`avatar: must be a non-empty string of at most ${AVATAR_MAX_LENGTH} characters`)
  }

  if (bot.status !== undefined && !PERSONAL_BOT_STATUSES.includes(bot.status as PersonalBotStatus)) {
    errors.push(`status: must be one of ${PERSONAL_BOT_STATUSES.join(', ')}`)
  }

  for (const field of ['createdAt', 'updatedAt'] as const) {
    const value = bot[field]
    if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
      errors.push(`${field}: must be an ISO-8601 timestamp`)
    }
  }
  if (bot.archivedAt !== undefined) {
    const value = bot.archivedAt
    if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
      errors.push('archivedAt: must be an ISO-8601 timestamp')
    }
  }

  if (!Number.isInteger(bot.activeVersion) || (bot.activeVersion as number) < 1) {
    errors.push('activeVersion: must be a positive integer')
  }

  if (bot.isDefault !== undefined && typeof bot.isDefault !== 'boolean') {
    errors.push('isDefault: must be a boolean')
  }

  if (bot.metadata !== undefined) {
    if (bot.metadata === null || typeof bot.metadata !== 'object' || Array.isArray(bot.metadata)) {
      errors.push('metadata: must be an object')
    } else {
      for (const [key, value] of Object.entries(bot.metadata as Record<string, unknown>)) {
        if (!['string', 'number', 'boolean'].includes(typeof value)) {
          errors.push(`metadata.${key}: must be a string, number or boolean`)
        }
      }
    }
  }

  if (bot.status === 'archived' && bot.archivedAt === undefined) {
    errors.push('archivedAt: an archived bot carries the timestamp of when it was archived')
  }
  if (bot.status !== 'archived' && bot.archivedAt !== undefined) {
    errors.push('archivedAt: only an archived bot carries an archivedAt timestamp')
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

export function assertValidPersonalBot(input: unknown): asserts input is PersonalBot {
  const result = validatePersonalBot(input)
  if (!result.ok) {
    throw validationError(`invalid personal bot: ${result.errors.join('; ')}`)
  }
}

/**
 * Lifecycle guard: only an active bot may be selected as an active chat
 * target. The failure is a validation error, never an execution error —
 * archiving is a product state, not an engine crash.
 */
export function assertBotSelectable(bot: PersonalBot): void {
  if (bot.status !== 'active') {
    throw new NoraError({
      category: 'validation',
      message: `personal bot "${bot.id}" is archived and cannot be used as an active chat target`,
    })
  }
}
