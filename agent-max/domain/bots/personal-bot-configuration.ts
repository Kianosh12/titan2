/**
 * PersonalBotConfiguration — the validated configuration payload an owner
 * edits on a personal bot (spec AMX-P2-002 §5.3, §10). Every field maps
 * onto a field of Nora's existing AgentDefinition; this contract defines
 * only the bot-facing edit surface and how it is applied as the next
 * definition version. No credential-shaped value may appear anywhere in
 * the payload (secrets belong in secure infrastructure).
 */

import type {
  AgentDefinition,
  ExecutionLimits,
  MemoryConfiguration,
  ModelPreferences,
  ReasoningEffort,
  RuntimeConfiguration,
  ToolPermission,
  ValidationResult,
} from '../agents/agent-definition.js'
import { validateAgentDefinition } from '../agents/agent-definition.js'
import { NoraError } from '../errors.js'

export interface PersonalBotConfiguration {
  readonly providerId?: string
  readonly modelId?: string
  readonly fallbackModelIds?: readonly string[]
  readonly temperature?: number
  readonly maxOutputTokens?: number
  readonly reasoningEffort?: ReasoningEffort
  readonly description?: string
  readonly instructions?: string
  readonly toolPermissions?: readonly ToolPermission[]
  readonly capabilityRefs?: readonly string[]
  readonly libraryRefs?: readonly string[]
  readonly memoryConfig?: MemoryConfiguration
  readonly runtimeConfig?: RuntimeConfiguration
  readonly limits?: ExecutionLimits
  /** Recorded on the created definition version. */
  readonly changeNote?: string
}

export const INSTRUCTIONS_MAX_LENGTH = 20000
export const CHANGE_NOTE_MAX_LENGTH = 500

function validateModelId(value: unknown, field: string, errors: string[]): void {
  if (value === undefined) return
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 128) {
    errors.push(`${field}: must be a non-empty string of at most 128 characters`)
  }
}

const SECRET_PATTERN = /\b(api[_-]?key|secret|password|passwd|token|bearer|private[_-]?key|access[_-]?key)\b\s*[:=]\s*\S+/i

function scanForSecrets(config: Record<string, unknown>, errors: string[]): void {
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'string' && SECRET_PATTERN.test(value)) {
      errors.push(`${key}: credentials are never accepted inside bot configuration`)
    } else if (Array.isArray(value)) {
      for (const [i, entry] of value.entries()) {
        if (typeof entry === 'string' && SECRET_PATTERN.test(entry)) {
          errors.push(`${key}[${i}]: credentials are never accepted inside bot configuration`)
        }
      }
    }
  }
}

export function validatePersonalBotConfiguration(config: unknown): ValidationResult {
  const errors: string[] = []
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    return { ok: false, errors: ['personal bot configuration must be an object'] }
  }
  const c = config as Record<string, unknown>

  scanForSecrets(c, errors)

  validateModelId(c.providerId, 'providerId', errors)
  validateModelId(c.modelId, 'modelId', errors)

  if (c.fallbackModelIds !== undefined) {
    if (!Array.isArray(c.fallbackModelIds)) errors.push('fallbackModelIds: must be an array')
    else if (c.fallbackModelIds.some((id) => typeof id !== 'string' || id.length === 0)) {
      errors.push('fallbackModelIds: every entry must be a non-empty string')
    }
  }
  if (c.temperature !== undefined && (typeof c.temperature !== 'number' || !Number.isFinite(c.temperature) || c.temperature < 0 || c.temperature > 2)) {
    errors.push('temperature: must be a finite number between 0 and 2')
  }
  if (c.maxOutputTokens !== undefined && (!Number.isInteger(c.maxOutputTokens) || (c.maxOutputTokens as number) < 1)) {
    errors.push('maxOutputTokens: must be a positive integer')
  }
  if (c.reasoningEffort !== undefined && !['low', 'medium', 'high', 'max'].includes(c.reasoningEffort as string)) {
    errors.push('reasoningEffort: must be one of low, medium, high, max')
  }
  if (c.description !== undefined && (typeof c.description !== 'string' || c.description.length > 280)) {
    errors.push('description: must be a string of at most 280 characters')
  }
  if (c.instructions !== undefined && (typeof c.instructions !== 'string' || c.instructions.length > INSTRUCTIONS_MAX_LENGTH)) {
    errors.push(`instructions: must be a string of at most ${INSTRUCTIONS_MAX_LENGTH} characters`)
  }
  if (c.toolPermissions !== undefined) {
    if (!Array.isArray(c.toolPermissions)) {
      errors.push('toolPermissions: must be an array')
    } else {
      const seen = new Set<string>()
      for (const [index, entry] of c.toolPermissions.entries()) {
        const record = entry !== null && typeof entry === 'object' && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : null
        if (
          record === null ||
          typeof record['toolId'] !== 'string' ||
          record['toolId'].trim().length === 0 ||
          record['toolId'].length > 128 ||
          typeof record['allowed'] !== 'boolean'
        ) {
          errors.push(`toolPermissions[${index}]: must be an object with a non-empty toolId and boolean allowed`)
          continue
        }
        if (seen.has(record['toolId'])) errors.push(`toolPermissions: duplicate toolId "${record['toolId']}"`)
        seen.add(record['toolId'])
      }
    }
  }
  if (c.capabilityRefs !== undefined && !Array.isArray(c.capabilityRefs)) errors.push('capabilityRefs: must be an array')
  if (c.libraryRefs !== undefined && !Array.isArray(c.libraryRefs)) errors.push('libraryRefs: must be an array')
  if (c.changeNote !== undefined && (typeof c.changeNote !== 'string' || c.changeNote.length > CHANGE_NOTE_MAX_LENGTH)) {
    errors.push(`changeNote: must be a string of at most ${CHANGE_NOTE_MAX_LENGTH} characters`)
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

/**
 * Applies a validated configuration to a definition as the next version.
 * Only the fields the payload actually carries change; everything else is
 * carried over from the current definition unchanged.
 */
export function applyConfiguration(current: AgentDefinition, config: PersonalBotConfiguration, version: number, now: string): AgentDefinition {
  const modelPreferences: ModelPreferences = {
    ...current.modelPreferences,
    ...(config.providerId !== undefined && { providerId: config.providerId }),
    ...(config.modelId !== undefined && { preferredModelId: config.modelId }),
    ...(config.fallbackModelIds !== undefined && { fallbackModelIds: config.fallbackModelIds }),
    ...(config.temperature !== undefined && { temperature: config.temperature }),
    ...(config.maxOutputTokens !== undefined && { maxOutputTokens: config.maxOutputTokens }),
    ...(config.reasoningEffort !== undefined && { reasoningEffort: config.reasoningEffort }),
  }

  const next: AgentDefinition = {
    ...current,
    ...(config.description !== undefined && { description: config.description }),
    ...(config.instructions !== undefined && { instructions: config.instructions }),
    ...(config.toolPermissions !== undefined && { toolPermissions: config.toolPermissions }),
    ...(config.capabilityRefs !== undefined && { capabilityRefs: config.capabilityRefs }),
    ...(config.libraryRefs !== undefined && { libraryRefs: config.libraryRefs }),
    ...(config.memoryConfig !== undefined && { memoryConfig: config.memoryConfig }),
    ...(config.runtimeConfig !== undefined && { runtimeConfig: config.runtimeConfig }),
    ...(config.limits !== undefined && { limits: config.limits }),
    modelPreferences,
    version,
    updatedAt: now,
  }

  // Defence in depth: the composed definition must satisfy the full
  // definition contract before it can reach the registry.
  const validation = validateAgentDefinition(next)
  if (!validation.ok) {
    throw new NoraError({
      category: 'validation',
      message: `applied configuration produced an invalid agent definition: ${validation.errors.join('; ')}`,
    })
  }
  return next
}
