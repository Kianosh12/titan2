/**
 * AgentDefinition — the foundational identity/configuration entity of the
 * Nora engine (spec 5.2). Extensible for the future Agent Factory via
 * `extensions`; Phase 1 only defines and validates it.
 */

import type { AgentId, OwnerId } from '../identifiers.js'
import { NoraError, validationError } from '../errors.js'

export type AgentType = 'personal_bot' | 'assistant' | 'worker' | 'custom'

/** Tool permissions live here — never inside `instructions` (spec 10). */
export interface ToolPermission {
  readonly toolId: string
  readonly allowed: boolean
  readonly scopes?: readonly string[]
}

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'max'

export interface ModelPreferences {
  readonly preferredModelId?: string
  readonly providerId?: string
  readonly fallbackModelIds?: readonly string[]
  /** Inference preferences below are optional and provider-dependent: a
   * provider that does not support an option simply ignores it (spec
   * AMX-P2-002 §10). */
  readonly temperature?: number
  readonly maxOutputTokens?: number
  readonly reasoningEffort?: ReasoningEffort
}

export interface ExecutionLimits {
  readonly timeoutMs?: number
  readonly maxSteps?: number
  readonly maxToolCalls?: number
}

export interface MemoryConfiguration {
  readonly enabled: boolean
  /** Private scope is the default; sharing must be explicit (spec 10). */
  readonly scope?: 'private' | 'shared'
}

export interface RuntimeConfiguration {
  readonly runtimeId?: string
  readonly limits?: ExecutionLimits
}

export interface AgentDefinition {
  readonly id: AgentId
  /** Owner is explicit and always a user identity, not an agent. */
  readonly ownerId: OwnerId
  readonly name: string
  readonly description?: string
  readonly type: AgentType
  /** Persona/instructions text — contains no permissions and no secrets. */
  readonly instructions: string
  readonly modelPreferences?: ModelPreferences
  readonly capabilityRefs?: readonly string[]
  readonly toolPermissions?: readonly ToolPermission[]
  readonly libraryRefs?: readonly string[]
  readonly memoryConfig?: MemoryConfiguration
  readonly runtimeConfig?: RuntimeConfiguration
  readonly limits?: ExecutionLimits
  /** Sub-agent ownership for a future phase; no permissions inherited. */
  readonly parentAgentId?: AgentId
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
  /** Extensibility point for Agent Factory; free-form, secret-free. */
  readonly extensions?: Readonly<Record<string, unknown>>
}

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] }

const AGENT_TYPES: readonly AgentType[] = ['personal_bot', 'assistant', 'worker', 'custom']
const FORBIDDEN_KEY_WORDS = new Set([
  'secret',
  'secrets',
  'password',
  'passwd',
  'credential',
  'credentials',
  'authorization',
])
const TOKEN_COUNT_QUALIFIERS = new Set([
  'max',
  'min',
  'prompt',
  'completion',
  'input',
  'output',
  'total',
  'limit',
  'count',
])
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function keyWords(key: string): readonly string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0)
}

/** Credential key names are matched as whole words; token counts such as
 * `maxOutputTokens` are inference limits, not secrets. */
function isForbiddenSecretKey(key: string): boolean {
  const words = keyWords(key)
  if (words.join('').includes('apikey')) return true
  let tokensIndex = -1
  for (const [index, word] of words.entries()) {
    if (FORBIDDEN_KEY_WORDS.has(word) || word === 'token') return true
    if (word === 'tokens' && tokensIndex === -1) tokensIndex = index
  }
  if (tokensIndex === -1) return false
  return !words.slice(0, tokensIndex).some((word) => TOKEN_COUNT_QUALIFIERS.has(word))
}

function validateSecretFree(value: unknown, path: string, errors: string[]): void {
  if (value === null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenSecretKey(key)) {
      errors.push(`${path}.${key}: agent definitions must not carry raw secrets (store credentials in secure infrastructure)`)
    }
    validateSecretFree(child, `${path}.${key}`, errors)
  }
}

export function validateAgentDefinition(definition: unknown): ValidationResult {
  const errors: string[] = []
  if (definition === null || typeof definition !== 'object') {
    return { ok: false, errors: ['definition must be an object'] }
  }
  const def = definition as Record<string, unknown>

  if (typeof def.id !== 'string' || !def.id.startsWith('agt_')) errors.push('id: must be an agent id with the "agt_" prefix')
  if (typeof def.ownerId !== 'string' || !def.ownerId.startsWith('own_')) errors.push('ownerId: must be an owner id with the "own_" prefix')
  if (typeof def.name !== 'string' || def.name.trim().length === 0) errors.push('name: must be a non-empty string')
  else if (def.name.length > 200) errors.push('name: must be at most 200 characters')
  if (!AGENT_TYPES.includes(def.type as AgentType)) errors.push(`type: must be one of ${AGENT_TYPES.join(', ')}`)
  if (typeof def.instructions !== 'string') errors.push('instructions: must be a string persona/instructions text')
  if (!Number.isInteger(def.version) || (def.version as number) < 1) errors.push('version: must be a positive integer')

  for (const field of ['createdAt', 'updatedAt'] as const) {
    const value = def[field]
    if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
      errors.push(`${field}: must be an ISO-8601 timestamp`)
    }
  }

  if (def.limits !== undefined) validateLimits(def.limits, 'limits', errors)
  if (def.runtimeConfig !== undefined && typeof def.runtimeConfig === 'object' && def.runtimeConfig !== null) {
    const rc = def.runtimeConfig as Record<string, unknown>
    if (rc.limits !== undefined) validateLimits(rc.limits, 'runtimeConfig.limits', errors)
  }

  if (def.toolPermissions !== undefined) {
    if (!Array.isArray(def.toolPermissions)) errors.push('toolPermissions: must be an array')
    else {
      for (const [i, permission] of def.toolPermissions.entries()) {
        const p = permission as Record<string, unknown>
        if (typeof p.toolId !== 'string' || p.toolId.length === 0) errors.push(`toolPermissions[${i}].toolId: must be a non-empty string`)
        if (typeof p.allowed !== 'boolean') errors.push(`toolPermissions[${i}].allowed: must be a boolean`)
      }
    }
  }

  if (def.modelPreferences !== undefined) validateModelPreferences(def.modelPreferences, 'modelPreferences', errors)

  validateSecretFree(def, 'definition', errors)
  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'max']

function validateModelPreferences(value: unknown, path: string, errors: string[]): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path}: must be an object`)
    return
  }
  const prefs = value as Record<string, unknown>
  if (prefs.preferredModelId !== undefined && (typeof prefs.preferredModelId !== 'string' || prefs.preferredModelId.length === 0 || prefs.preferredModelId.length > 128)) {
    errors.push(`${path}.preferredModelId: must be a non-empty string of at most 128 characters`)
  }
  if (prefs.providerId !== undefined && (typeof prefs.providerId !== 'string' || prefs.providerId.length === 0 || prefs.providerId.length > 128)) {
    errors.push(`${path}.providerId: must be a non-empty string of at most 128 characters`)
  }
  if (prefs.fallbackModelIds !== undefined) {
    if (!Array.isArray(prefs.fallbackModelIds)) errors.push(`${path}.fallbackModelIds: must be an array`)
    else if (prefs.fallbackModelIds.some((id) => typeof id !== 'string' || id.length === 0)) errors.push(`${path}.fallbackModelIds: every entry must be a non-empty string`)
  }
  if (prefs.temperature !== undefined && (typeof prefs.temperature !== 'number' || !Number.isFinite(prefs.temperature) || prefs.temperature < 0 || prefs.temperature > 2)) {
    errors.push(`${path}.temperature: must be a finite number between 0 and 2`)
  }
  if (prefs.maxOutputTokens !== undefined && (!Number.isInteger(prefs.maxOutputTokens) || (prefs.maxOutputTokens as number) < 1)) {
    errors.push(`${path}.maxOutputTokens: must be a positive integer`)
  }
  if (prefs.reasoningEffort !== undefined && !REASONING_EFFORTS.includes(prefs.reasoningEffort as ReasoningEffort)) {
    errors.push(`${path}.reasoningEffort: must be one of ${REASONING_EFFORTS.join(', ')}`)
  }
}

function validateLimits(value: unknown, path: string, errors: string[]): void {
  if (value === null || typeof value !== 'object') {
    errors.push(`${path}: must be an object`)
    return
  }
  const limits = value as Record<string, unknown>
  for (const field of ['timeoutMs', 'maxSteps', 'maxToolCalls'] as const) {
    const limit = limits[field]
    if (limit !== undefined && (!Number.isInteger(limit) || (limit as number) < 1)) {
      errors.push(`${path}.${field}: must be a positive integer`)
    }
  }
}

/** Validates and throws a normalized validation error when invalid. */
export function assertValidAgentDefinition(definition: unknown): asserts definition is AgentDefinition {
  const result = validateAgentDefinition(definition)
  if (!result.ok) {
    throw new NoraError({
      category: 'validation',
      message: `invalid agent definition: ${result.errors.join('; ')}`,
    })
  }
}

export { validationError }
