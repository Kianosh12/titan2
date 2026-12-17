/**
 * Agent Factory domain contracts (AMX-Nora Factory, Phase B). A factory
 * request is analyzed into a specification, designed into a team graph,
 * composed into bot blueprints and validated before any Personal Bot is
 * created. A BotBlueprint is declarative data — it is never an executable
 * AgentDefinition; only BotComposer turns a validated blueprint into an
 * AgentDefinition through the existing PersonalBotService.
 *
 * Security invariant: blueprints and plans never carry owner claims,
 * secrets or model-granted tool permissions. Tool permissions are derived
 * exclusively from server-side authorization in CapabilityAssembler.
 */

import { assertSafeRecord, assertSafeText } from '../intelligence/content-policy.js'
import {
  BlueprintIdOf,
  FactoryArtifactIdOf,
  FactoryExecutionIdOf,
  FactoryPlanIdOf,
  ProposalIdOf,
  TeamIdOf,
  type BotId,
  type BlueprintId,
  type FactoryArtifactId,
  type FactoryExecutionId,
  type FactoryPlanId,
  type OwnerId,
  type ProposalId,
  type TeamId,
} from '../identifiers.js'
import { validationError } from '../errors.js'

export const FACTORY_EXECUTION_STATUSES = [
  'planning',
  'planned',
  'applying',
  'applied',
  'partially_applied',
  'failed',
] as const
export type FactoryExecutionStatus = (typeof FACTORY_EXECUTION_STATUSES)[number]

export const BLUEPRINT_STATUSES = ['proposed', 'validated'] as const
export type BlueprintStatus = (typeof BLUEPRINT_STATUSES)[number]

export type FactoryMode = 'auto' | 'single_bot' | 'team'
export const FACTORY_MODES: readonly FactoryMode[] = ['auto', 'single_bot', 'team']

export interface FactoryConstraints {
  readonly maxBots: number
  readonly maxSteps?: number
  readonly maxBudgetTokens?: number
  readonly maxDurationMs?: number
}

export const DEFAULT_FACTORY_CONSTRAINTS: FactoryConstraints = { maxBots: 8 }
export const FACTORY_MAX_BOTS_LIMIT = 16

export interface FactoryRoleHint {
  readonly roleKey: string
  readonly name: string
  readonly responsibility: string
  readonly required?: boolean
  readonly dependsOn?: readonly string[]
}

export interface FactoryRequest {
  readonly ownerId: OwnerId
  readonly idempotencyKey: string
  readonly prompt: string
  readonly mode: FactoryMode
  readonly explicitRoles?: readonly FactoryRoleHint[]
  readonly deliverables?: readonly string[]
  readonly constraints?: Partial<FactoryConstraints>
  /** Optional existing bots (owned by the same owner) to update in place. */
  readonly targetBotIds?: Readonly<Record<string, BotId>>
}

export interface CapabilityRequirement {
  readonly kind: 'tool' | 'skill'
  readonly ref: string
  readonly required: boolean
}

export interface FactoryRoleSpec {
  readonly roleKey: string
  readonly name: string
  readonly responsibility: string
  readonly required: boolean
  readonly dependsOn: readonly string[]
  readonly deliverables: readonly string[]
}

export interface FactorySpecification {
  readonly ownerId: OwnerId
  readonly objective: string
  readonly responsibilities: readonly string[]
  readonly roles: readonly FactoryRoleSpec[]
  readonly deliverables: readonly string[]
  readonly requiredCapabilities: readonly CapabilityRequirement[]
  readonly constraints: FactoryConstraints
  readonly source: 'explicit' | 'model' | 'deterministic'
  readonly modelId?: string
  readonly analysisNotes?: string
}

export interface TeamRoleSpec {
  readonly roleKey: string
  readonly name: string
  readonly responsibility: string
  readonly required: boolean
  readonly dependsOn: readonly string[]
  readonly capabilities: readonly CapabilityRequirement[]
  readonly deliverables: readonly string[]
}

export interface TeamSpecification {
  readonly teamId: TeamId
  readonly ownerId: OwnerId
  readonly name: string
  readonly roles: readonly TeamRoleSpec[]
  readonly sharedCapabilities: readonly CapabilityRequirement[]
  readonly constraints: FactoryConstraints
}

export interface BotCapabilityAssignment {
  readonly roleKey: string
  readonly toolIds: readonly string[]
  readonly skillRefs: readonly string[]
  readonly libraryRefs: readonly string[]
  readonly instructions: string
}

/** Declarative bot proposal. Never executable on its own. */
export interface BotBlueprint {
  readonly blueprintId: BlueprintId
  readonly ownerId: OwnerId
  readonly roleKey: string
  readonly displayName: string
  readonly description: string
  readonly instructions: string
  readonly toolPermissions: readonly { readonly toolId: string; readonly allowed: boolean }[]
  readonly skillRefs: readonly string[]
  readonly capabilityRefs: readonly string[]
  readonly libraryRefs: readonly string[]
  readonly modelPreferences?: {
    readonly preferredModelId?: string
    readonly fallbackModelIds?: readonly string[]
    readonly temperature?: number
    readonly maxOutputTokens?: number
  }
  readonly limits?: {
    readonly timeoutMs?: number
    readonly maxSteps?: number
    readonly maxToolCalls?: number
  }
  readonly status: BlueprintStatus
  readonly targetBotId?: BotId
}

export interface FactoryPlan {
  readonly planId: FactoryPlanId
  readonly factoryExecutionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly version: number
  readonly specification: FactorySpecification
  readonly team: TeamSpecification
  readonly blueprints: readonly BotBlueprint[]
  readonly status: 'planned' | 'applied' | 'partially_applied' | 'failed'
  readonly createdAt: string
  readonly updatedAt: string
}

export interface FactoryValidationResult {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
}

export interface FactoryExecution {
  readonly factoryExecutionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly idempotencyKey: string
  readonly status: FactoryExecutionStatus
  readonly request: FactoryRequest
  readonly planId?: FactoryPlanId
  readonly error?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface FactoryArtifact {
  readonly artifactId: FactoryArtifactId
  readonly factoryExecutionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly kind: 'personal_bot' | 'personal_bot_configuration' | 'collaboration_group' | 'plan' | 'validation'
  readonly blueprintId?: BlueprintId
  readonly personalBotId?: BotId
  readonly agentId?: string
  readonly groupId?: string
  readonly version: number
  readonly payload: Readonly<Record<string, unknown>>
  readonly createdAt: string
}

export interface FactoryImprovementProposal {
  readonly proposalId: ProposalId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly baseVersion: number
  readonly status: 'proposed' | 'applied' | 'rejected'
  readonly change: Readonly<Record<string, unknown>>
  readonly rationale: string
  readonly evidence: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly appliedVersion?: number
}

const ROLE_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function normalizeFactoryConstraints(input?: Partial<FactoryConstraints>): FactoryConstraints {
  const maxBots = input?.maxBots ?? DEFAULT_FACTORY_CONSTRAINTS.maxBots
  if (!Number.isInteger(maxBots) || maxBots < 1 || maxBots > FACTORY_MAX_BOTS_LIMIT) {
    throw validationError(`factory constraints: maxBots must be an integer between 1 and ${FACTORY_MAX_BOTS_LIMIT}`)
  }
  const result: {
    maxBots: number
    maxSteps?: number
    maxBudgetTokens?: number
    maxDurationMs?: number
  } = { maxBots }
  for (const key of ['maxSteps', 'maxBudgetTokens', 'maxDurationMs'] as const) {
    const value = input?.[key]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value < 1) {
      throw validationError(`factory constraints: ${key} must be a positive integer`)
    }
    result[key] = value
  }
  return result
}

export function validateFactoryRequest(request: FactoryRequest): void {
  assertSafeRecord(request, 'factoryRequest')
  if (!isNonEmptyString(request.idempotencyKey) || request.idempotencyKey.length > 200) {
    throw validationError('factory request: idempotencyKey must be a non-empty string (max 200 chars)')
  }
  if (!isNonEmptyString(request.prompt) || request.prompt.length > 8000) {
    throw validationError('factory request: prompt must be a non-empty string (max 8000 chars)')
  }
  assertSafeText(request.prompt, 'factory request prompt')
  if (!FACTORY_MODES.includes(request.mode)) {
    throw validationError(`factory request: mode must be one of ${FACTORY_MODES.join(', ')}`)
  }
  normalizeFactoryConstraints(request.constraints)
  for (const [roleKey, botId] of Object.entries(request.targetBotIds ?? {})) {
    if (!ROLE_KEY_PATTERN.test(roleKey)) throw validationError(`factory request: invalid targetBotIds roleKey "${roleKey}"`)
    if (typeof botId !== 'string' || !botId.startsWith('bot_')) {
      throw validationError(`factory request: targetBotIds["${roleKey}"] must be a bot id`)
    }
  }
  for (const role of request.explicitRoles ?? []) {
    if (!ROLE_KEY_PATTERN.test(role.roleKey)) throw validationError(`factory request: invalid roleKey "${role.roleKey}"`)
    if (!isNonEmptyString(role.name) || !isNonEmptyString(role.responsibility)) {
      throw validationError(`factory request: role "${role.roleKey}" requires name and responsibility`)
    }
    assertSafeText(role.name, 'role name')
    assertSafeText(role.responsibility, 'role responsibility')
  }
}

export function validateCapabilityRequirement(capability: CapabilityRequirement): void {
  if (capability.kind !== 'tool' && capability.kind !== 'skill') {
    throw validationError('capability: kind must be "tool" or "skill"')
  }
  if (!isNonEmptyString(capability.ref) || capability.ref.length > 120) {
    throw validationError('capability: ref must be a non-empty string (max 120 chars)')
  }
  assertSafeText(capability.ref, 'capability ref')
}

export function validateRoleDependencyGraph(
  roles: readonly { readonly roleKey: string; readonly dependsOn: readonly string[] }[],
): void {
  if (roles.length === 0) throw validationError('team: at least one role is required')
  const keys = new Set<string>()
  for (const role of roles) {
    if (!ROLE_KEY_PATTERN.test(role.roleKey)) throw validationError(`team: invalid roleKey "${role.roleKey}"`)
    if (keys.has(role.roleKey)) throw validationError(`team: duplicate roleKey "${role.roleKey}"`)
    keys.add(role.roleKey)
  }
  for (const role of roles) {
    for (const dep of role.dependsOn) {
      if (dep === role.roleKey) throw validationError(`team: role "${role.roleKey}" cannot depend on itself`)
      if (!keys.has(dep)) throw validationError(`team: role "${role.roleKey}" depends on unknown role "${dep}"`)
    }
  }
  // DFS cycle detection with three-color marking.
  const state = new Map<string, 'visiting' | 'done'>()
  const byKey = new Map(roles.map((role) => [role.roleKey, role]))
  const visit = (key: string, trail: readonly string[]): void => {
    const current = state.get(key)
    if (current === 'done') return
    if (current === 'visiting') {
      throw validationError(`team: cyclic role dependency detected (${[...trail, key].join(' -> ')})`)
    }
    state.set(key, 'visiting')
    const role = byKey.get(key)
    for (const dep of role?.dependsOn ?? []) visit(dep, [...trail, key])
    state.set(key, 'done')
  }
  for (const role of roles) visit(role.roleKey, [])
}

export function validateFactorySpecification(spec: FactorySpecification): void {
  if (!isNonEmptyString(spec.objective) || spec.objective.length > 4000) {
    throw validationError('factory specification: objective is required (max 4000 chars)')
  }
  assertSafeText(spec.objective, 'factory specification objective')
  if (spec.roles.length === 0) throw validationError('factory specification: at least one role is required')
  if (!Number.isInteger(spec.constraints.maxBots) || spec.constraints.maxBots < 1 || spec.constraints.maxBots > FACTORY_MAX_BOTS_LIMIT) {
    throw validationError('factory specification: invalid maxBots constraint')
  }
  if (spec.roles.length > spec.constraints.maxBots) {
    throw validationError(`factory specification: ${spec.roles.length} roles exceed maxBots ${spec.constraints.maxBots}`)
  }
  validateRoleDependencyGraph(spec.roles)
  for (const role of spec.roles) {
    assertSafeText(role.name, 'role name')
    assertSafeText(role.responsibility, 'role responsibility')
    for (const deliverable of role.deliverables) assertSafeText(deliverable, 'role deliverable')
  }
  for (const deliverable of spec.deliverables) assertSafeText(deliverable, 'deliverable')
  for (const capability of spec.requiredCapabilities) validateCapabilityRequirement(capability)
}

export function validateTeamSpecification(team: TeamSpecification): void {
  if (!isNonEmptyString(team.name) || team.name.length > 200) {
    throw validationError('team: name must be a non-empty string (max 200 chars)')
  }
  assertSafeText(team.name, 'team name')
  validateRoleDependencyGraph(team.roles)
  if (team.roles.length > team.constraints.maxBots) {
    throw validationError(`team: ${team.roles.length} roles exceed maxBots ${team.constraints.maxBots}`)
  }
  for (const role of team.roles) {
    assertSafeText(role.name, 'team role name')
    assertSafeText(role.responsibility, 'team role responsibility')
    for (const capability of role.capabilities) validateCapabilityRequirement(capability)
  }
  for (const capability of team.sharedCapabilities) validateCapabilityRequirement(capability)
}

export function validateBotBlueprint(blueprint: BotBlueprint): void {
  if (!ROLE_KEY_PATTERN.test(blueprint.roleKey)) throw validationError(`blueprint: invalid roleKey "${blueprint.roleKey}"`)
  if (!isNonEmptyString(blueprint.displayName) || blueprint.displayName.length > 200) {
    throw validationError('blueprint: displayName must be a non-empty string (max 200 chars)')
  }
  if (!isNonEmptyString(blueprint.instructions) || blueprint.instructions.length > 8000) {
    throw validationError('blueprint: instructions must be a non-empty string (max 8000 chars)')
  }
  assertSafeText(blueprint.displayName, 'blueprint displayName')
  assertSafeText(blueprint.description, 'blueprint description')
  assertSafeText(blueprint.instructions, 'blueprint instructions')
  if (!BLUEPRINT_STATUSES.includes(blueprint.status)) throw validationError('blueprint: invalid status')
  for (const permission of blueprint.toolPermissions) {
    if (!isNonEmptyString(permission.toolId)) throw validationError('blueprint: tool permission requires toolId')
    if (typeof permission.allowed !== 'boolean') throw validationError('blueprint: tool permission allowed must be boolean')
  }
  for (const skill of blueprint.skillRefs) assertSafeText(skill, 'blueprint skill ref')
  if (blueprint.modelPreferences !== undefined) {
    assertSafeRecord(blueprint.modelPreferences, 'blueprint modelPreferences')
    const allowedKeys = new Set(['preferredModelId', 'fallbackModelIds', 'temperature', 'maxOutputTokens'])
    for (const key of Object.keys(blueprint.modelPreferences)) {
      if (!allowedKeys.has(key)) throw validationError(`blueprint: unsupported model preference "${key}"`)
    }
  }
  if (blueprint.limits !== undefined) {
    for (const [key, value] of Object.entries(blueprint.limits)) {
      if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
        throw validationError(`blueprint: limit "${key}" must be a positive integer`)
      }
    }
  }
}

export function validateFactoryPlan(plan: FactoryPlan): FactoryValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const check = (action: () => void): void => {
    try {
      action()
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  check(() => validateTeamSpecification(plan.team))
  check(() => validateFactorySpecification(plan.specification))
  if (!Number.isInteger(plan.version) || plan.version < 1) errors.push('plan: version must be a positive integer')
  if (plan.ownerId !== plan.team.ownerId || plan.ownerId !== plan.specification.ownerId) {
    errors.push('plan: ownerId mismatch between spec, team and plan')
  }
  const roleKeys = new Set(plan.team.roles.map((role) => role.roleKey))
  const seenBlueprints = new Set<string>()
  const seenTargets = new Set<string>()
  for (const blueprint of plan.blueprints) {
    check(() => validateBotBlueprint(blueprint))
    if (blueprint.ownerId !== plan.ownerId) errors.push(`blueprint "${blueprint.roleKey}": ownerId mismatch`)
    if (!roleKeys.has(blueprint.roleKey)) errors.push(`blueprint "${blueprint.roleKey}": unknown team role`)
    if (seenBlueprints.has(blueprint.roleKey)) errors.push(`blueprint "${blueprint.roleKey}": duplicate blueprint for role`)
    seenBlueprints.add(blueprint.roleKey)
    if (blueprint.targetBotId !== undefined) {
      if (seenTargets.has(blueprint.targetBotId)) errors.push(`blueprint "${blueprint.roleKey}": target bot modified more than once`)
      seenTargets.add(blueprint.targetBotId)
    }
  }
  for (const key of roleKeys) {
    if (!seenBlueprints.has(key)) errors.push(`plan: team role "${key}" has no blueprint`)
  }
  if (plan.blueprints.length > plan.team.constraints.maxBots) {
    errors.push(`plan: ${plan.blueprints.length} blueprints exceed maxBots ${plan.team.constraints.maxBots}`)
  }
  return { ok: errors.length === 0, errors, warnings }
}

const EXECUTION_TRANSITIONS: Readonly<Record<FactoryExecutionStatus, readonly FactoryExecutionStatus[]>> = {
  planning: ['planned', 'failed'],
  planned: ['applying', 'failed'],
  applying: ['applied', 'partially_applied', 'failed'],
  partially_applied: ['applying', 'failed'],
  failed: ['applying', 'planned'],
  applied: [],
}

export function assertFactoryExecutionTransition(from: FactoryExecutionStatus, to: FactoryExecutionStatus): void {
  if (!EXECUTION_TRANSITIONS[from].includes(to)) {
    throw validationError(`factory execution: illegal status transition ${from} -> ${to}`)
  }
}

export function createFactoryExecution(input: {
  readonly factoryExecutionId?: FactoryExecutionId
  readonly request: FactoryRequest
  readonly now: string
}): FactoryExecution {
  validateFactoryRequest(input.request)
  return {
    factoryExecutionId: input.factoryExecutionId ?? FactoryExecutionIdOf.create(),
    ownerId: input.request.ownerId,
    idempotencyKey: input.request.idempotencyKey,
    status: 'planning',
    request: input.request,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

export function createFactoryPlan(input: {
  readonly planId?: FactoryPlanId
  readonly factoryExecutionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly version?: number
  readonly specification: FactorySpecification
  readonly team: TeamSpecification
  readonly blueprints: readonly BotBlueprint[]
  readonly now: string
}): FactoryPlan {
  const plan: FactoryPlan = {
    planId: input.planId ?? FactoryPlanIdOf.create(),
    factoryExecutionId: input.factoryExecutionId,
    ownerId: input.ownerId,
    version: input.version ?? 1,
    specification: input.specification,
    team: input.team,
    blueprints: input.blueprints,
    status: 'planned',
    createdAt: input.now,
    updatedAt: input.now,
  }
  const validation = validateFactoryPlan(plan)
  if (!validation.ok) throw validationError(`invalid factory plan: ${validation.errors.join('; ')}`)
  return plan
}

export function createTeamSpecification(input: {
  readonly teamId?: TeamId
  readonly ownerId: OwnerId
  readonly name: string
  readonly roles: readonly TeamRoleSpec[]
  readonly sharedCapabilities: readonly CapabilityRequirement[]
  readonly constraints: FactoryConstraints
}): TeamSpecification {
  const team: TeamSpecification = {
    teamId: input.teamId ?? TeamIdOf.create(),
    ownerId: input.ownerId,
    name: input.name,
    roles: input.roles,
    sharedCapabilities: input.sharedCapabilities,
    constraints: input.constraints,
  }
  validateTeamSpecification(team)
  return team
}

export function createBlueprintId(): BlueprintId {
  return BlueprintIdOf.create()
}

export function createFactoryArtifact(input: {
  readonly artifactId?: FactoryArtifactId
  readonly factoryExecutionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly kind: FactoryArtifact['kind']
  readonly blueprintId?: BlueprintId
  readonly personalBotId?: BotId
  readonly agentId?: string
  readonly groupId?: string
  readonly version?: number
  readonly payload?: Readonly<Record<string, unknown>>
  readonly now: string
}): FactoryArtifact {
  assertSafeRecord(input.payload ?? {}, 'factory artifact payload')
  return {
    artifactId: input.artifactId ?? FactoryArtifactIdOf.create(),
    factoryExecutionId: input.factoryExecutionId,
    ownerId: input.ownerId,
    kind: input.kind,
    ...(input.blueprintId !== undefined && { blueprintId: input.blueprintId }),
    ...(input.personalBotId !== undefined && { personalBotId: input.personalBotId }),
    ...(input.agentId !== undefined && { agentId: input.agentId }),
    ...(input.groupId !== undefined && { groupId: input.groupId }),
    version: input.version ?? 1,
    payload: input.payload ?? {},
    createdAt: input.now,
  }
}

export function createFactoryImprovementProposal(input: {
  readonly proposalId?: ProposalId
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly baseVersion: number
  readonly change: Readonly<Record<string, unknown>>
  readonly rationale: string
  readonly evidence: readonly string[]
  readonly now: string
}): FactoryImprovementProposal {
  assertSafeRecord(input.change, 'factory improvement change')
  assertSafeText(input.rationale, 'factory improvement rationale')
  return {
    proposalId: input.proposalId ?? ProposalIdOf.create(),
    ownerId: input.ownerId,
    botId: input.botId,
    baseVersion: input.baseVersion,
    status: 'proposed',
    change: input.change,
    rationale: input.rationale,
    evidence: input.evidence,
    createdAt: input.now,
    updatedAt: input.now,
  }
}
