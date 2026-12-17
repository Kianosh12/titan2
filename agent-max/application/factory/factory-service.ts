/**
 * Nora Agent Factory service (Phase B §2.7). Orchestrates analyze ->
 * design -> assemble -> compose -> validate -> persist plan -> apply bots
 * -> persist artifacts -> publish typed events.
 *
 * Durability and idempotency:
 * - Executions are uniquely keyed by (ownerId, idempotencyKey).
 * - Apply claims the execution with an atomic compare-and-set; a concurrent
 *   or duplicate submit never creates a second set of bots.
 * - Every created bot carries `factoryExecutionId` / `factoryBlueprintId`
 *   metadata markers and a durable artifact, so restart recovery finds an
 *   already-created bot instead of creating a duplicate.
 * - Updating an existing bot records a "pending" artifact before change
 *   and relies on the PersonalBotService's atomic version increment to
 *   detect mid-flight crashes on recovery.
 * - No second execution lifecycle is introduced; factory state is durable
 *   operation state only, and bots are created through PersonalBotService.
 */

import { redactSecrets } from '../../domain/intelligence/content-policy.js'
import { NoraError, resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { BotId, FactoryExecutionId, OwnerId, ProposalId } from '../../domain/identifiers.js'
import type {
  BotBlueprint,
  FactoryArtifact,
  FactoryExecution,
  FactoryImprovementProposal,
  FactoryPlan,
  FactoryRequest,
  FactoryValidationResult,
} from '../../domain/factory/factory.js'
import {
  createFactoryArtifact,
  createFactoryExecution,
  createFactoryImprovementProposal,
  createFactoryPlan,
  validateFactoryRequest,
} from '../../domain/factory/factory.js'
import type { FactoryStore } from '../../engine/contracts/factory-store.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { StructuredReasoner } from '../../engine/contracts/structured-reasoner.js'
import type { ToolProvider } from '../../engine/contracts/tool-provider.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import type { NoraCollaborationService } from '../collaboration/nora-collaboration-service.js'
import type { NoraSkillService } from '../intelligence/nora-skill-service.js'
import type { PersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import { validatePersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import { FactoryRequirementAnalyzer } from './factory-requirement-analyzer.js'
import { FactoryTeamDesigner } from './factory-team-designer.js'
import { FactoryCapabilityAssembler, type FactoryToolPolicy } from './factory-capability-assembler.js'
import type { FactoryCapabilityPolicy } from './factory-capability-policy.js'
import { FactoryBotComposer } from './factory-bot-composer.js'
import { FactoryValidator } from './factory-validator.js'
import {
  createFactoryCapabilityAuditRecord,
  type FactoryCapabilityAuditRecord,
} from '../../domain/factory/factory-capability-audit.js'

export interface FactoryServiceDeps {
  readonly store: FactoryStore
  readonly personalBots: PersonalBotService
  readonly skills: NoraSkillService
  readonly toolProvider?: ToolProvider
  readonly toolPolicy?: FactoryToolPolicy
  readonly capabilityPolicy?: FactoryCapabilityPolicy
  readonly reasoner?: StructuredReasoner
  readonly collaboration?: NoraCollaborationService
  readonly engine?: NoraEngine
  readonly now?: () => string
  /** A claim left in `applying` longer than this may be reclaimed (crash recovery). */
  readonly staleClaimMs?: number
}

export interface FactoryFailure {
  readonly roleKey: string
  readonly error: string
}

export interface FactorySnapshot {
  readonly execution: FactoryExecution
  readonly plan: FactoryPlan | null
  readonly artifacts: readonly FactoryArtifact[]
  readonly failures: readonly FactoryFailure[]
  readonly replayed: boolean
}

export interface FactoryApplyResult extends FactorySnapshot {
  readonly status: FactoryExecution['status']
}

const FACTORY_CONFIG_KEYS = new Set([
  'providerId',
  'modelId',
  'fallbackModelIds',
  'temperature',
  'maxOutputTokens',
  'reasoningEffort',
  'description',
  'instructions',
  'toolPermissions',
  'capabilityRefs',
  'libraryRefs',
  'memoryConfig',
  'runtimeConfig',
  'limits',
  'changeNote',
])

const IMPROVEMENT_CONFIG_KEYS = new Set([
  'providerId',
  'modelId',
  'fallbackModelIds',
  'temperature',
  'maxOutputTokens',
  'reasoningEffort',
  'description',
  'instructions',
  'memoryConfig',
  'runtimeConfig',
  'limits',
])

function blueprintConfiguration(blueprint: BotBlueprint, changeNote?: string): PersonalBotConfiguration {
  const config: PersonalBotConfiguration = {
    description: blueprint.description.slice(0, 280),
    instructions: blueprint.instructions.slice(0, 4000),
    toolPermissions: blueprint.toolPermissions.map((permission) => ({ ...permission })),
    capabilityRefs: [...blueprint.capabilityRefs],
    libraryRefs: [...blueprint.libraryRefs],
    ...(blueprint.modelPreferences?.preferredModelId !== undefined && { modelId: blueprint.modelPreferences.preferredModelId }),
    ...(blueprint.modelPreferences?.fallbackModelIds !== undefined && {
      fallbackModelIds: [...blueprint.modelPreferences.fallbackModelIds],
    }),
    ...(blueprint.modelPreferences?.temperature !== undefined && { temperature: blueprint.modelPreferences.temperature }),
    ...(blueprint.modelPreferences?.maxOutputTokens !== undefined && {
      maxOutputTokens: blueprint.modelPreferences.maxOutputTokens,
    }),
    ...(blueprint.limits !== undefined && { limits: { ...blueprint.limits } }),
    ...(changeNote !== undefined && { changeNote }),
  }
  const validation = validatePersonalBotConfiguration(config)
  if (!validation.ok) {
    throw validationError(`blueprint "${blueprint.roleKey}" configuration is invalid: ${validation.errors.join('; ')}`)
  }
  return config
}

export class NoraFactoryService {
  private readonly store: FactoryStore
  private readonly personalBots: PersonalBotService
  private readonly skills: NoraSkillService
  private readonly engine?: NoraEngine
  private readonly collaboration?: NoraCollaborationService
  private readonly now: () => string
  private readonly staleClaimMs: number
  private readonly analyzer: FactoryRequirementAnalyzer
  private readonly designer = new FactoryTeamDesigner()
  private readonly assembler: FactoryCapabilityAssembler
  private readonly composer = new FactoryBotComposer()
  private readonly validator: FactoryValidator

  constructor(deps: FactoryServiceDeps) {
    this.store = deps.store
    this.personalBots = deps.personalBots
    this.skills = deps.skills
    this.engine = deps.engine
    this.collaboration = deps.collaboration
    this.now = deps.now ?? (() => new Date().toISOString())
    this.staleClaimMs = deps.staleClaimMs ?? 30_000
    this.analyzer = new FactoryRequirementAnalyzer({ ...(deps.reasoner !== undefined && { reasoner: deps.reasoner }) })
    this.assembler = new FactoryCapabilityAssembler({
      skills: deps.skills,
      ...(deps.toolProvider !== undefined && { toolProvider: deps.toolProvider }),
      ...(deps.toolPolicy !== undefined && { toolPolicy: deps.toolPolicy }),
      ...(deps.capabilityPolicy !== undefined && { capabilityPolicy: deps.capabilityPolicy }),
    })
    this.validator = new FactoryValidator({
      personalBots: deps.personalBots,
      skills: deps.skills,
      ...(deps.toolProvider !== undefined && { toolProvider: deps.toolProvider }),
      ...(deps.toolPolicy !== undefined && { toolPolicy: deps.toolPolicy }),
      ...(deps.capabilityPolicy !== undefined && { capabilityPolicy: deps.capabilityPolicy }),
    })
  }

  private publish(
    type:
      | 'factory.request.analyzed'
      | 'factory.plan.created'
      | 'factory.plan.validated'
      | 'factory.apply.started'
      | 'factory.apply.completed'
      | 'factory.apply.partially_failed'
      | 'factory.apply.failed'
      | 'factory.artifact.persisted'
      | 'factory.improvement.proposed'
      | 'factory.improvement.applied',
    ownerId: OwnerId,
    payload: Record<string, unknown>,
  ): void {
    if (this.engine === undefined) return
    ;(this.engine.publishDomainEvent as (type: string, context: { ownerId: OwnerId }, payload: unknown) => unknown)(
      type,
      { ownerId },
      payload,
    )
  }

  private async snapshot(
    execution: FactoryExecution,
    replayed: boolean,
    failures: readonly FactoryFailure[] = [],
  ): Promise<FactorySnapshot> {
    const plan = await this.store.getLatestPlanForExecution(execution.factoryExecutionId, execution.ownerId)
    const artifacts = await this.store.listArtifacts(execution.factoryExecutionId, execution.ownerId)
    return { execution, plan, artifacts, failures, replayed }
  }

  /** Analyze/design/validate and persist a plan for the idempotency key. */
  async plan(request: FactoryRequest): Promise<FactorySnapshot> {
    validateFactoryRequest(request)
    const now = this.now()
    const execution = createFactoryExecution({ request, now })
    const inserted = await this.store.insertExecution(execution)
    if (!inserted.created) return this.snapshot(inserted.execution, true)
    const ownerId = request.ownerId
    const executionId = inserted.execution.factoryExecutionId
    try {
      const specification = await this.analyzer.analyze(request)
      this.publish('factory.request.analyzed', ownerId, {
        factoryExecutionId: executionId,
        status: 'analyzed',
        detail: specification.source,
      })
      const team = this.designer.design(specification)
      const assembly = await this.assembler.assemble(team, { assignmentSource: specification.source })
      const blueprints = this.composer.compose({
        ownerId,
        team,
        assignments: assembly.assignments,
        specification,
        ...(request.targetBotIds !== undefined && { options: { targetBotIds: request.targetBotIds } }),
      })
      const plan = createFactoryPlan({
        factoryExecutionId: executionId,
        ownerId,
        specification,
        team,
        blueprints,
        now,
      })
      const validation = await this.validator.validate(plan)
      if (!validation.ok) {
        const detail = validation.errors.join('; ')
        await this.store.saveArtifact(
          createFactoryArtifact({
            factoryExecutionId: executionId,
            ownerId,
            kind: 'validation',
            version: 1,
            payload: { ok: false, errors: validation.errors, warnings: validation.warnings },
            now,
          }),
          'execution',
        )
        this.publish('factory.plan.validated', ownerId, {
          factoryExecutionId: executionId,
          status: 'invalid',
          detail: detail.slice(0, 500),
        })
        await this.store.updateExecutionStatus(executionId, ownerId, 'failed', {
          now,
          error: redactSecrets(detail, 500),
        })
        throw validationError(`factory plan validation failed: ${detail}`)
      }
      await this.store.savePlan(plan)
      await this.store.saveCapabilityAudit(
        assembly.audit.map((draft) =>
          createFactoryCapabilityAuditRecord({
            executionId,
            ownerId,
            draft,
            createdAt: now,
          }),
        ),
      )
      await this.store.updateExecutionStatus(executionId, ownerId, 'planned', { planId: plan.planId, now })
      this.publish('factory.plan.created', ownerId, {
        factoryExecutionId: executionId,
        status: 'planned',
        detail: `version ${plan.version}`,
      })
      this.publish('factory.plan.validated', ownerId, {
        factoryExecutionId: executionId,
        status: 'valid',
        detail: `${plan.blueprints.length} blueprint(s)`,
      })
      const updated = await this.store.getExecution(executionId, ownerId)
      return this.snapshot(updated ?? insertionFallback(inserted.execution, plan.planId), false)
    } catch (error) {
      const current = await this.store.getExecution(executionId, ownerId)
      if (current?.status === 'planning') {
        await this.store.updateExecutionStatus(executionId, ownerId, 'failed', {
          now: this.now(),
          error: redactSecrets(error instanceof Error ? error.message : String(error), 500),
        })
      }
      throw error
    }
  }

  /** Idempotent plan + apply. Retries resume missing blueprints only. */
  async submit(request: FactoryRequest): Promise<FactoryApplyResult> {
    const planned = await this.plan(request)
    if (!planned.replayed && planned.plan === null) {
      return { ...planned, status: planned.execution.status }
    }
    if (planned.execution.status === 'applied' || planned.execution.status === 'applying') {
      return { ...planned, status: planned.execution.status }
    }
    if (planned.execution.status === 'failed' && planned.plan === null) {
      return { ...planned, status: planned.execution.status }
    }
    const applied = await this.apply(planned.execution.ownerId, planned.execution.factoryExecutionId)
    return { ...applied, status: applied.execution.status }
  }

  private async requireExecution(ownerId: OwnerId, executionId: FactoryExecutionId): Promise<FactoryExecution> {
    const execution = await this.store.getExecution(executionId, ownerId)
    if (execution === null) {
      throw new NoraError({
        category: 'execution_not_found',
        message: `factory execution "${executionId}" does not exist for this owner`,
      })
    }
    return execution
  }

  /** Owner-scoped snapshot of one factory execution (specification, artifacts, status). */
  async get(ownerId: OwnerId, executionId: FactoryExecutionId): Promise<FactorySnapshot> {
    const execution = await this.requireExecution(ownerId, executionId)
    return this.snapshot(execution, false)
  }

  async list(ownerId: OwnerId, limit?: number): Promise<readonly FactoryExecution[]> {
    return this.store.listExecutions(ownerId, limit)
  }

  /** Re-validate the latest persisted plan without mutating execution state. */
  async validateExecution(
    ownerId: OwnerId,
    executionId: FactoryExecutionId,
  ): Promise<FactoryValidationResult & { readonly factoryExecutionId: FactoryExecutionId }> {
    await this.requireExecution(ownerId, executionId)
    const plan = await this.store.getLatestPlanForExecution(executionId, ownerId)
    if (plan === null) throw validationError('factory plan is missing; nothing to validate')
    const result = await this.validator.validate(plan)
    return { ...result, factoryExecutionId: executionId }
  }

  /** Owner-scoped audit trail of capability assignments and permission grants. */
  async listCapabilityAudit(
    ownerId: OwnerId,
    executionId: FactoryExecutionId,
  ): Promise<readonly FactoryCapabilityAuditRecord[]> {
    await this.requireExecution(ownerId, executionId)
    return this.store.listCapabilityAudit(executionId, ownerId)
  }

  /** Resume or recover an execution after a crash; applied executions return their snapshot. */
  async recover(ownerId: OwnerId, executionId: FactoryExecutionId): Promise<FactoryApplyResult> {
    const execution = await this.requireExecution(ownerId, executionId)
    if (execution.status === 'applied') {
      return { ...(await this.snapshot(execution, true)), status: execution.status }
    }
    return this.apply(ownerId, executionId)
  }

  async apply(ownerId: OwnerId, executionId: FactoryExecutionId): Promise<FactoryApplyResult> {
    let execution = await this.store.getExecution(executionId, ownerId)
    if (execution === null) {
      throw new NoraError({ category: 'execution_not_found', message: `factory execution "${executionId}" does not exist for this owner` })
    }
    if (execution.status === 'applied') {
      return { ...(await this.snapshot(execution, true)), status: execution.status }
    }
    if (execution.status === 'planning') {
      throw validationError('factory execution is still planning and cannot be applied')
    }
    const now = this.now()
    const staleBefore = new Date(Date.parse(now) - this.staleClaimMs).toISOString()
    const claimed = await this.store.claimApplication(executionId, ownerId, now, staleBefore)
    if (!claimed) {
      const current = (await this.store.getExecution(executionId, ownerId)) ?? execution
      return { ...(await this.snapshot(current, true)), status: current.status }
    }
    this.publish('factory.apply.started', ownerId, { factoryExecutionId: executionId, status: 'applying' })
    const plan = await this.store.getLatestPlanForExecution(executionId, ownerId)
    if (plan === null) {
      const now2 = this.now()
      await this.store.updateExecutionStatus(executionId, ownerId, 'failed', {
        now: now2,
        error: 'factory plan is missing; cannot apply',
      })
      this.publish('factory.apply.failed', ownerId, { factoryExecutionId: executionId, status: 'failed' })
      execution = (await this.store.getExecution(executionId, ownerId)) ?? execution
      return { ...(await this.snapshot(execution, false)), status: execution.status }
    }

    const failures: FactoryFailure[] = []
    let successCount = 0
    for (const blueprint of plan.blueprints) {
      try {
        await this.applyBlueprint(plan, blueprint)
        successCount += 1
      } catch (error) {
        failures.push({
          roleKey: blueprint.roleKey,
          error: redactSecrets(error instanceof Error ? error.message : String(error), 300),
        })
      }
    }
    const requiredRoles = plan.team.roles.filter((role) => role.required).length
    if (failures.length === 0 && requiredRoles > 1) {
      try {
        await this.ensureCollaborationGroup(plan)
      } catch (error) {
        failures.push({
          roleKey: '__collaboration__',
          error: redactSecrets(error instanceof Error ? error.message : String(error), 300),
        })
      }
    }

    const finishNow = this.now()
    let status: 'applied' | 'partially_applied' | 'failed'
    let planStatus: FactoryPlan['status']
    if (failures.length === 0) {
      status = 'applied'
      planStatus = 'applied'
    } else if (successCount > 0) {
      status = 'partially_applied'
      planStatus = 'partially_applied'
    } else {
      status = 'failed'
      planStatus = 'failed'
    }
    const errorSummary =
      failures.length === 0 ? undefined : failures.map((failure) => `${failure.roleKey}: ${failure.error}`).join('; ')
    await this.store.updatePlanStatus(plan.planId, ownerId, planStatus, finishNow)
    await this.store.updateExecutionStatus(executionId, ownerId, status, {
      now: finishNow,
      ...(errorSummary !== undefined && { error: redactSecrets(errorSummary, 500) }),
    })
    this.publish(
      status === 'applied'
        ? 'factory.apply.completed'
        : status === 'partially_applied'
          ? 'factory.apply.partially_failed'
          : 'factory.apply.failed',
      ownerId,
      {
        factoryExecutionId: executionId,
        status,
        ...(errorSummary !== undefined && { detail: redactSecrets(errorSummary, 500) }),
      },
    )
    execution = (await this.store.getExecution(executionId, ownerId)) ?? execution
    return { ...(await this.snapshot(execution, false, failures)), status: execution.status }
  }

  private async applyBlueprint(plan: FactoryPlan, blueprint: BotBlueprint): Promise<void> {
    const ownerId = plan.ownerId
    const executionId = plan.factoryExecutionId
    if (blueprint.targetBotId !== undefined) {
      await this.applyConfigurationUpdate(plan, blueprint, blueprint.targetBotId)
      return
    }
    const existingArtifact = await this.store.getArtifact(executionId, ownerId, 'personal_bot', blueprint.blueprintId)
    if (existingArtifact !== null && existingArtifact.payload['status'] === 'applied') return

    const existingBots = await this.personalBots.listBots(ownerId, { includeArchived: true })
    const recovered = existingBots.find(
      (entry) =>
        entry.bot.metadata?.['factoryExecutionId'] === executionId &&
        entry.bot.metadata?.['factoryBlueprintId'] === blueprint.blueprintId,
    )
    if (recovered !== undefined) {
      const artifact = createFactoryArtifact({
        factoryExecutionId: executionId,
        ownerId,
        kind: 'personal_bot',
        blueprintId: blueprint.blueprintId,
        personalBotId: recovered.bot.id,
        agentId: recovered.bot.agentId,
        version: 1,
        payload: { status: 'applied', recovered: true, roleKey: blueprint.roleKey },
        now: this.now(),
      })
      const saved = await this.store.saveArtifact(artifact, blueprint.blueprintId)
      this.publish('factory.artifact.persisted', ownerId, {
        factoryExecutionId: executionId,
        artifactId: saved.artifact.artifactId,
        kind: saved.artifact.kind,
        personalBotId: recovered.bot.id,
      })
      return
    }

    const created = await this.personalBots.createBot({
      ownerId,
      displayName: blueprint.displayName,
      description: blueprint.description.slice(0, 280),
      instructions: blueprint.instructions,
      configuration: blueprintConfiguration(blueprint),
      metadata: {
        factoryExecutionId: executionId,
        factoryBlueprintId: blueprint.blueprintId,
        factoryRoleKey: blueprint.roleKey,
      },
    })
    const artifact = createFactoryArtifact({
      factoryExecutionId: executionId,
      ownerId,
      kind: 'personal_bot',
      blueprintId: blueprint.blueprintId,
      personalBotId: created.bot.id,
      agentId: created.bot.agentId,
      version: 1,
      payload: {
        status: 'applied',
        roleKey: blueprint.roleKey,
        displayName: created.bot.displayName,
        version: created.bot.activeVersion,
      },
      now: this.now(),
    })
    const saved = await this.store.saveArtifact(artifact, blueprint.blueprintId)
    this.publish('factory.artifact.persisted', ownerId, {
      factoryExecutionId: executionId,
      artifactId: saved.artifact.artifactId,
      kind: saved.artifact.kind,
      personalBotId: created.bot.id,
    })
  }

  private async applyConfigurationUpdate(plan: FactoryPlan, blueprint: BotBlueprint, targetBotId: BotId): Promise<void> {
    const ownerId = plan.ownerId
    const executionId = plan.factoryExecutionId
    const existing = await this.store.getArtifact(executionId, ownerId, 'personal_bot_configuration', blueprint.blueprintId)
    if (existing?.payload['phase'] === 'applied') return

    const current = await this.personalBots.getBot(targetBotId, ownerId)
    let appliedVersion: number | undefined
    if (existing?.payload['phase'] === 'pending') {
      const baseVersion = Number(existing.payload['baseVersion'])
      if (current.bot.activeVersion > baseVersion) {
        appliedVersion = current.bot.activeVersion
      }
    }
    if (appliedVersion === undefined) {
      const baseVersion = existing !== null ? Number(existing.payload['baseVersion']) : current.bot.activeVersion
      if (existing === null) {
        await this.store.saveArtifact(
          createFactoryArtifact({
            factoryExecutionId: executionId,
            ownerId,
            kind: 'personal_bot_configuration',
            blueprintId: blueprint.blueprintId,
            personalBotId: targetBotId,
            version: 1,
            payload: { phase: 'pending', baseVersion, botId: targetBotId },
            now: this.now(),
          }),
          blueprint.blueprintId,
        )
      }
      const updated = await this.personalBots.updateConfiguration(
        targetBotId,
        ownerId,
        blueprintConfiguration(blueprint, `factory:${blueprint.blueprintId}`),
      )
      appliedVersion = updated.definition?.version ?? updated.bot.activeVersion
    }
    const artifact = createFactoryArtifact({
      factoryExecutionId: executionId,
      ownerId,
      kind: 'personal_bot_configuration',
      blueprintId: blueprint.blueprintId,
      personalBotId: targetBotId,
      agentId: current.bot.agentId,
      version: 2,
      payload: { phase: 'applied', version: appliedVersion, roleKey: blueprint.roleKey },
      now: this.now(),
    })
    const saved = await this.store.saveArtifact(artifact, blueprint.blueprintId)
    this.publish('factory.artifact.persisted', ownerId, {
      factoryExecutionId: executionId,
      artifactId: saved.artifact.artifactId,
      kind: saved.artifact.kind,
      personalBotId: targetBotId,
    })
  }

  private async ensureCollaborationGroup(plan: FactoryPlan): Promise<void> {
    const ownerId = plan.ownerId
    const executionId = plan.factoryExecutionId
    const existing = await this.store.getArtifact(executionId, ownerId, 'collaboration_group', 'execution')
    if (existing !== null) return
    if (this.collaboration === undefined) {
      throw validationError('collaboration service is not available to connect team bots')
    }
    const artifacts = await this.store.listArtifacts(executionId, ownerId)
    const botByBlueprint = new Map<string, BotId>()
    for (const artifact of artifacts) {
      if (artifact.kind === 'personal_bot' && artifact.blueprintId !== undefined && artifact.personalBotId !== undefined) {
        botByBlueprint.set(artifact.blueprintId, artifact.personalBotId)
      }
    }
    const memberBotIds: BotId[] = []
    let coordinatorBotId: BotId | undefined
    for (const blueprint of plan.blueprints) {
      const botId = botByBlueprint.get(blueprint.blueprintId)
      if (botId === undefined) throw validationError(`team bot for role "${blueprint.roleKey}" was not created`)
      memberBotIds.push(botId)
      const role = plan.team.roles.find((entry) => entry.roleKey === blueprint.roleKey)
      if (coordinatorBotId === undefined && (role === undefined || role.dependsOn.length === 0)) {
        coordinatorBotId = botId
      }
    }
    if (memberBotIds.length === 0 || coordinatorBotId === undefined) {
      throw validationError('team has no coordinator bot to connect')
    }
    const created = await this.collaboration.createGroup({
      ownerId,
      name: plan.team.name,
      memberBotIds,
      coordinatorBotId,
    })
    const artifact = createFactoryArtifact({
      factoryExecutionId: executionId,
      ownerId,
      kind: 'collaboration_group',
      groupId: created.group.groupId,
      version: 1,
      payload: {
        groupId: created.group.groupId,
        memberBotIds: memberBotIds.map(String),
        coordinatorBotId,
      },
      now: this.now(),
    })
    const saved = await this.store.saveArtifact(artifact, 'execution')
    this.publish('factory.artifact.persisted', ownerId, {
      factoryExecutionId: executionId,
      artifactId: saved.artifact.artifactId,
      kind: saved.artifact.kind,
    })
  }

  async getExecution(ownerId: OwnerId, executionId: FactoryExecutionId): Promise<FactorySnapshot | null> {
    const execution = await this.store.getExecution(executionId, ownerId)
    return execution === null ? null : this.snapshot(execution, true)
  }

  async listExecutions(ownerId: OwnerId, limit?: number): Promise<readonly FactoryExecution[]> {
    return this.store.listExecutions(ownerId, limit)
  }

  // ------------------------------------------------------------------
  // Factory improvement proposals for existing Personal Bots
  // ------------------------------------------------------------------

  async proposeBotImprovement(input: {
    readonly ownerId: OwnerId
    readonly botId: BotId
    readonly change: Readonly<Record<string, unknown>>
    readonly rationale: string
    readonly evidence?: readonly string[]
  }): Promise<FactoryImprovementProposal> {
    const current = await this.personalBots.getBot(input.botId, input.ownerId)
    for (const key of Object.keys(input.change)) {
      if (!FACTORY_CONFIG_KEYS.has(key) || !IMPROVEMENT_CONFIG_KEYS.has(key)) {
        throw validationError(`factory improvement: field "${key}" cannot be changed through a bot improvement proposal`)
      }
    }
    const configValidation = validatePersonalBotConfiguration(input.change)
    if (!configValidation.ok) {
      throw validationError(`factory improvement: invalid configuration change: ${configValidation.errors.join('; ')}`)
    }
    const proposal = createFactoryImprovementProposal({
      ownerId: input.ownerId,
      botId: input.botId,
      baseVersion: current.bot.activeVersion,
      change: input.change,
      rationale: input.rationale,
      evidence: input.evidence ?? [],
      now: this.now(),
    })
    await this.store.saveImprovementProposal(proposal)
    this.publish('factory.improvement.proposed', input.ownerId, {
      botId: input.botId,
      proposalId: proposal.proposalId,
      detail: `base version ${proposal.baseVersion}`,
    })
    return proposal
  }

  async applyBotImprovement(
    ownerId: OwnerId,
    proposalId: ProposalId,
  ): Promise<{ readonly proposal: FactoryImprovementProposal; readonly botVersion: number }> {
    const proposal = await this.store.getImprovementProposal(proposalId, ownerId)
    if (proposal === null) throw resourceNotFoundError(`factory improvement proposal "${proposalId}" does not exist for this owner`)
    if (proposal.status === 'applied') {
      return { proposal, botVersion: proposal.appliedVersion ?? 0 }
    }
    if (proposal.status === 'rejected') throw validationError('factory improvement proposal was rejected')
    const current = await this.personalBots.getBot(proposal.botId, ownerId)
    if (current.bot.activeVersion !== proposal.baseVersion) {
      throw validationError(
        `factory improvement proposal is stale: bot version is ${current.bot.activeVersion}, proposal was based on ${proposal.baseVersion}`,
      )
    }
    const configValidation = validatePersonalBotConfiguration(proposal.change)
    if (!configValidation.ok) {
      throw validationError(`factory improvement: invalid configuration change: ${configValidation.errors.join('; ')}`)
    }
    const updated = await this.personalBots.updateConfiguration(proposal.botId, ownerId, {
      ...(proposal.change as PersonalBotConfiguration),
      changeNote: `factory improvement ${proposal.proposalId}`,
    })
    const appliedVersion = updated.definition?.version ?? updated.bot.activeVersion
    const applied: FactoryImprovementProposal = {
      ...proposal,
      status: 'applied',
      appliedVersion,
      updatedAt: this.now(),
    }
    await this.store.updateImprovementProposal(applied)
    this.publish('factory.improvement.applied', ownerId, {
      botId: proposal.botId,
      proposalId: proposal.proposalId,
      version: appliedVersion,
      detail: `applied version ${appliedVersion}`,
    })
    return { proposal: applied, botVersion: appliedVersion }
  }

  async listImprovementProposals(ownerId: OwnerId, botId?: string): Promise<readonly FactoryImprovementProposal[]> {
    return this.store.listImprovementProposals(ownerId, botId)
  }
}

function insertionFallback(execution: FactoryExecution, planId: FactoryPlan['planId']): FactoryExecution {
  return { ...execution, status: 'planned', planId, updatedAt: execution.updatedAt }
}
