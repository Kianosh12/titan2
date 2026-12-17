/**
 * Bot Intelligence Profile (AMX-Nora Bot Intelligence, Phase C). A
 * versioned, owner-scoped description of how a Personal Bot prefers to
 * plan, remember, select models and be evaluated.
 *
 * Security boundary: a profile contains execution *preferences* only. It
 * can never grant tool permissions, change owner identity, reference
 * secrets or weaken safeguards. Any patch containing permission/owner/
 * secret-like keys is rejected by validation.
 */

import { assertSafeRecord, assertSafeText } from './content-policy.js'
import { ProfileIdOf, type BotId, type OwnerId, type ProfileId } from '../identifiers.js'
import { validationError } from '../errors.js'

export const PROFILE_PLANNING_MODES = ['deterministic', 'model_driven', 'auto'] as const
export type ProfilePlanningMode = (typeof PROFILE_PLANNING_MODES)[number]
export const PROFILE_REASONING_STRATEGIES = ['deterministic', 'model_driven', 'adaptive'] as const
export type ProfileReasoningStrategy = (typeof PROFILE_REASONING_STRATEGIES)[number]

export interface BotIntelligenceProfile {
  readonly profileId: ProfileId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly version: number
  readonly specialization: string
  readonly reasoningStrategy: ProfileReasoningStrategy
  readonly modelPreferences: {
    readonly preferredModelId?: string
    readonly fallbackModelIds?: readonly string[]
  }
  readonly planningPolicy: {
    readonly mode: ProfilePlanningMode
    readonly maxSteps: number
  }
  readonly memoryPolicy: {
    readonly maxRecallEntries: number
    readonly maxRecallChars: number
    readonly minImportance: number
  }
  readonly skillPreferences: {
    readonly preferredSkillNames: readonly string[]
    readonly maxSkills: number
  }
  readonly toolUsePolicy: {
    readonly preferIdempotentTools: boolean
    readonly maxToolCalls: number
  }
  readonly contextLimits: {
    readonly maxMessages: number
  }
  readonly executionBudget: {
    readonly maxSteps: number
    readonly maxToolCalls: number
    readonly maxBudgetTokens?: number
    readonly maxDurationMs?: number
  }
  readonly evaluationCriteria: {
    readonly minSuccessRate: number
    readonly maxAvgTokens?: number
  }
  readonly improvementSettings: {
    readonly enabled: boolean
    readonly minEvidenceRuns: number
    readonly requireApproval: boolean
  }
  readonly createdAt: string
  readonly updatedAt: string
}

export type BotIntelligenceProfilePatch = {
  readonly specialization?: string
  readonly reasoningStrategy?: ProfileReasoningStrategy
  readonly modelPreferences?: Partial<BotIntelligenceProfile['modelPreferences']>
  readonly planningPolicy?: Partial<BotIntelligenceProfile['planningPolicy']>
  readonly memoryPolicy?: Partial<BotIntelligenceProfile['memoryPolicy']>
  readonly skillPreferences?: Partial<BotIntelligenceProfile['skillPreferences']>
  readonly toolUsePolicy?: Partial<BotIntelligenceProfile['toolUsePolicy']>
  readonly contextLimits?: Partial<BotIntelligenceProfile['contextLimits']>
  readonly executionBudget?: Partial<BotIntelligenceProfile['executionBudget']>
  readonly evaluationCriteria?: Partial<BotIntelligenceProfile['evaluationCriteria']>
  readonly improvementSettings?: Partial<BotIntelligenceProfile['improvementSettings']>
}

const ALLOWED_SECTIONS = new Set([
  'specialization',
  'reasoningStrategy',
  'modelPreferences',
  'planningPolicy',
  'memoryPolicy',
  'skillPreferences',
  'toolUsePolicy',
  'contextLimits',
  'executionBudget',
  'evaluationCriteria',
  'improvementSettings',
])

const FORBIDDEN_KEY_PATTERN = /(permission|owner|secret|api[_-]?key|credential|password|auth|tokenpermission|allowedtools)/i

export const IMPROVABLE_PROFILE_FIELDS = [
  'planningPolicy',
  'memoryPolicy',
  'skillPreferences',
  'toolUsePolicy',
  'contextLimits',
  'executionBudget',
  'evaluationCriteria',
] as const

function assertNoForbiddenKeys(value: unknown, path: string): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`))
    return
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) {
      throw validationError(`bot intelligence profile: "${path}.${key}" is a security/identity field and cannot be set through a profile`)
    }
    assertNoForbiddenKeys(nested, `${path}.${key}`)
  }
}

export function validateProfilePatch(patch: unknown, options: { readonly allowedSections?: readonly string[] } = {}): void {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw validationError('bot intelligence profile: patch must be an object')
  }
  assertNoForbiddenKeys(patch, 'profile')
  const allowed = options.allowedSections === undefined ? ALLOWED_SECTIONS : new Set(options.allowedSections)
  for (const key of Object.keys(patch as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      throw validationError(`bot intelligence profile: field "${key}" is not a permitted profile preference`)
    }
  }
  assertSafeRecord(patch, 'profile patch')
}

function assertPositiveInt(value: unknown, field: string, max: number): void {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw validationError(`${field} must be an integer between 1 and ${max}`)
  }
}

function assertUnitNumber(value: unknown, field: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw validationError(`${field} must be a number between 0 and 1`)
  }
}

export function validateBotIntelligenceProfile(profile: BotIntelligenceProfile): void {
  if (!Number.isInteger(profile.version) || profile.version < 1) {
    throw validationError('bot intelligence profile: version must be a positive integer')
  }
  if (typeof profile.specialization !== 'string' || profile.specialization.length > 200) {
    throw validationError('bot intelligence profile: specialization must be a string (max 200 chars)')
  }
  assertSafeText(profile.specialization, 'profile specialization')
  if (!PROFILE_REASONING_STRATEGIES.includes(profile.reasoningStrategy)) {
    throw validationError('bot intelligence profile: invalid reasoningStrategy')
  }
  if (!PROFILE_PLANNING_MODES.includes(profile.planningPolicy.mode)) {
    throw validationError('bot intelligence profile: invalid planningPolicy.mode')
  }
  assertPositiveInt(profile.planningPolicy.maxSteps, 'planningPolicy.maxSteps', 32)
  assertPositiveInt(profile.memoryPolicy.maxRecallEntries, 'memoryPolicy.maxRecallEntries', 32)
  assertPositiveInt(profile.memoryPolicy.maxRecallChars, 'memoryPolicy.maxRecallChars', 32000)
  if (!Number.isInteger(profile.memoryPolicy.minImportance) || profile.memoryPolicy.minImportance < 0 || profile.memoryPolicy.minImportance > 5) {
    throw validationError('memoryPolicy.minImportance must be an integer between 0 and 5')
  }
  assertPositiveInt(profile.skillPreferences.maxSkills, 'skillPreferences.maxSkills', 16)
  assertPositiveInt(profile.toolUsePolicy.maxToolCalls, 'toolUsePolicy.maxToolCalls', 100)
  assertPositiveInt(profile.contextLimits.maxMessages, 'contextLimits.maxMessages', 200)
  assertPositiveInt(profile.executionBudget.maxSteps, 'executionBudget.maxSteps', 64)
  assertPositiveInt(profile.executionBudget.maxToolCalls, 'executionBudget.maxToolCalls', 200)
  if (profile.executionBudget.maxBudgetTokens !== undefined) {
    assertPositiveInt(profile.executionBudget.maxBudgetTokens, 'executionBudget.maxBudgetTokens', 10_000_000)
  }
  if (profile.executionBudget.maxDurationMs !== undefined) {
    assertPositiveInt(profile.executionBudget.maxDurationMs, 'executionBudget.maxDurationMs', 3_600_000)
  }
  assertUnitNumber(profile.evaluationCriteria.minSuccessRate, 'evaluationCriteria.minSuccessRate')
  if (profile.evaluationCriteria.maxAvgTokens !== undefined) {
    assertPositiveInt(profile.evaluationCriteria.maxAvgTokens, 'evaluationCriteria.maxAvgTokens', 10_000_000)
  }
  assertPositiveInt(profile.improvementSettings.minEvidenceRuns, 'improvementSettings.minEvidenceRuns', 100)
  assertSafeRecord(profile, 'bot intelligence profile')
  for (const section of ALLOWED_SECTIONS) {
    assertNoForbiddenKeys((profile as unknown as Record<string, unknown>)[section], `profile.${section}`)
  }
}

export function defaultBotIntelligenceProfile(input: {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly profileId?: ProfileId
  readonly now: string
}): BotIntelligenceProfile {
  const profile: BotIntelligenceProfile = {
    profileId: input.profileId ?? ProfileIdOf.create(),
    ownerId: input.ownerId,
    botId: input.botId,
    version: 1,
    specialization: '',
    reasoningStrategy: 'deterministic',
    modelPreferences: {},
    planningPolicy: { mode: 'deterministic', maxSteps: 8 },
    memoryPolicy: { maxRecallEntries: 8, maxRecallChars: 4000, minImportance: 0 },
    skillPreferences: { preferredSkillNames: [], maxSkills: 4 },
    toolUsePolicy: { preferIdempotentTools: false, maxToolCalls: 8 },
    contextLimits: { maxMessages: 40 },
    executionBudget: { maxSteps: 8, maxToolCalls: 8 },
    evaluationCriteria: { minSuccessRate: 0.7 },
    improvementSettings: { enabled: true, minEvidenceRuns: 3, requireApproval: true },
    createdAt: input.now,
    updatedAt: input.now,
  }
  validateBotIntelligenceProfile(profile)
  return profile
}

export function nextBotIntelligenceProfile(
  current: BotIntelligenceProfile,
  patch: BotIntelligenceProfilePatch,
  now: string,
): BotIntelligenceProfile {
  validateProfilePatch(patch)
  const merged: BotIntelligenceProfile = {
    ...current,
    ...(patch.specialization !== undefined && { specialization: patch.specialization }),
    ...(patch.reasoningStrategy !== undefined && { reasoningStrategy: patch.reasoningStrategy }),
    modelPreferences: { ...current.modelPreferences, ...(patch.modelPreferences ?? {}) },
    planningPolicy: { ...current.planningPolicy, ...(patch.planningPolicy ?? {}) },
    memoryPolicy: { ...current.memoryPolicy, ...(patch.memoryPolicy ?? {}) },
    skillPreferences: { ...current.skillPreferences, ...(patch.skillPreferences ?? {}) },
    toolUsePolicy: { ...current.toolUsePolicy, ...(patch.toolUsePolicy ?? {}) },
    contextLimits: { ...current.contextLimits, ...(patch.contextLimits ?? {}) },
    executionBudget: { ...current.executionBudget, ...(patch.executionBudget ?? {}) },
    evaluationCriteria: { ...current.evaluationCriteria, ...(patch.evaluationCriteria ?? {}) },
    improvementSettings: { ...current.improvementSettings, ...(patch.improvementSettings ?? {}) },
    version: current.version + 1,
    updatedAt: now,
  }
  validateBotIntelligenceProfile(merged)
  if (JSON.stringify(merged) === JSON.stringify({ ...current, version: merged.version, updatedAt: now })) {
    throw validationError('bot intelligence profile: patch does not change the profile')
  }
  return merged
}

/** Restores an older version as a brand-new version; history is never rewritten. */
export function rollbackBotIntelligenceProfile(
  current: BotIntelligenceProfile,
  target: BotIntelligenceProfile,
  now: string,
): BotIntelligenceProfile {
  if (current.ownerId !== target.ownerId || current.botId !== target.botId) {
    throw validationError('bot intelligence profile: rollback target belongs to a different owner or bot')
  }
  const restored: BotIntelligenceProfile = {
    ...target,
    profileId: target.profileId,
    version: current.version + 1,
    createdAt: target.createdAt,
    updatedAt: now,
  }
  validateBotIntelligenceProfile(restored)
  return restored
}
