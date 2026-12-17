/**
 * Server-side Nora backend composition: one SQLite database shared by the
 * agent, personal-bot, conversation, message, execution and event stores;
 * the NoraRuntime driving model and tool providers; and the application
 * services + API on top (AMX-P3-001 §2, §8, §9).
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { EngineConfiguration } from '../../engine/contracts/engine-configuration.js'
import type { ModelProvider } from '../../engine/contracts/model-provider.js'
import type { ToolProvider } from '../../engine/contracts/tool-provider.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import type { OwnerId } from '../../domain/identifiers.js'
import { composeEngine } from '../../application/composition/compose-engine.js'
import type { PersonalBotService } from '../../application/bots/personal-bot-service.js'
import {
  composeExecutionServices,
  type ComposedExecutionServices,
} from '../../application/composition/compose-execution-services.js'
import { NoraRuntime, type NoraRuntimeOptions } from '../../engine/runtime/nora-runtime.js'
import { NoraEngine } from '../../engine/core/engine-core.js'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { SqliteAgentStore } from '../persistence/sqlite-agent-store.js'
import { SqlitePersonalBotStore } from '../persistence/sqlite-personal-bot-store.js'
import { SqliteConversationStore } from '../persistence/sqlite-conversation-store.js'
import { SqliteExecutionStore, SqliteEventRecordStore } from '../persistence/sqlite-execution-store.js'
import { SqlitePlanStore } from '../persistence/sqlite-plan-store.js'
import { SqliteCollaborationStore } from '../persistence/sqlite-collaboration-store.js'
import { SqliteIntelligenceStore } from '../persistence/sqlite-intelligence-store.js'
import { SqliteToolInvocationStore } from '../persistence/sqlite-tool-invocation-store.js'
import { EventRetentionService } from '../../application/execution/event-retention-service.js'
import { NoraCollaborationService } from '../../application/collaboration/nora-collaboration-service.js'
import { NoraMemoryService } from '../../application/intelligence/nora-memory-service.js'
import { NoraExperienceService } from '../../application/intelligence/nora-experience-service.js'
import { NoraSkillService } from '../../application/intelligence/nora-skill-service.js'
import { NoraIntelligenceService } from '../../application/intelligence/nora-intelligence-service.js'
import { NoraScheduleService } from '../../application/intelligence/nora-schedule-service.js'
import { NoraRecoveryService } from '../../application/intelligence/nora-recovery-service.js'
import { SqliteFactoryStore } from '../persistence/sqlite-factory-store.js'
import { SqliteBotIntelligenceStore } from '../persistence/sqlite-bot-intelligence-store.js'
import { ModelProviderStructuredReasoner } from '../../engine/intelligence/model-provider-reasoner.js'
import type {
  RuntimeBotContextInput,
  RuntimeBotContextSnapshot,
  RuntimeBotIntelligencePort,
} from '../../engine/contracts/bot-intelligence-runtime.js'
import { NoraFactoryService } from '../../application/factory/factory-service.js'
import type { FactoryToolPolicy } from '../../application/factory/factory-capability-assembler.js'
import type { FactoryCapabilityPolicy } from '../../application/factory/factory-capability-policy.js'
import { NoraFactoryApi } from '../../application/api/nora-factory-api.js'
import { NoraBotIntelligenceProfileService } from '../../application/intelligence/nora-bot-intelligence-profile-service.js'
import { NoraModelPlanner } from '../../application/intelligence/nora-model-planner.js'
import { NoraEvaluationService } from '../../application/intelligence/nora-evaluation-service.js'
import { NoraBotImprovementService } from '../../application/intelligence/nora-bot-improvement-service.js'
import { NoraBotIntelligenceContextService } from '../../application/intelligence/nora-bot-intelligence-context.js'
import { NoraBotIntelligenceService } from '../../application/intelligence/nora-bot-intelligence-service.js'
import type { ModelConstraint } from '../../application/intelligence/nora-model-selector.js'

class LateBotIntelligencePort implements RuntimeBotIntelligencePort {
  private delegate?: RuntimeBotIntelligencePort

  bind(delegate: RuntimeBotIntelligencePort): void {
    this.delegate = delegate
  }

  async plan(input: Parameters<RuntimeBotIntelligencePort['plan']>[0]) {
    if (this.delegate === undefined) {
      return { analysis: input.deterministic, source: 'deterministic' as const }
    }
    return this.delegate.plan(input)
  }

  async selectModel(input: Parameters<RuntimeBotIntelligencePort['selectModel']>[0]) {
    if (this.delegate === undefined) return null
    return this.delegate.selectModel(input)
  }

  async observeOutcome(input: Parameters<RuntimeBotIntelligencePort['observeOutcome']>[0]): Promise<void> {
    if (this.delegate === undefined) return
    await this.delegate.observeOutcome(input)
  }

  async retrieveBotContext(input: RuntimeBotContextInput): Promise<RuntimeBotContextSnapshot> {
    if (this.delegate?.retrieveBotContext === undefined) {
      return { memories: [], skills: [], lessons: [] }
    }
    return this.delegate.retrieveBotContext(input)
  }
}

export interface SqliteBackendRequest {
  /** File path or `:memory:` for an ephemeral database. */
  readonly filePath: string
  readonly migrationsDir: string
  readonly modelProvider?: ModelProvider
  readonly toolProvider?: ToolProvider
  readonly runtimeOptions?: Omit<NoraRuntimeOptions, 'conversationStore' | 'messageStore'>
  readonly configuration?: EngineConfiguration
  readonly now?: () => string
  readonly factoryToolPolicy?: FactoryToolPolicy
  readonly factoryCapabilityPolicy?: FactoryCapabilityPolicy
  readonly factoryStaleClaimMs?: number
  readonly modelSelection?: {
    readonly availableModels?: readonly string[]
    readonly constraints?: Readonly<Record<string, ModelConstraint>>
  }
}

export interface ComposedSqliteBackend extends ComposedExecutionServices {
  readonly db: DatabaseSync
  readonly engine: NoraEngine
  readonly runtime: NoraRuntime
  /** Model ids this backend can actually execute (empty = provider default only). */
  readonly modelSelection: { readonly availableModels: readonly string[] }
  readonly toolProvider?: ToolProvider
  readonly personalBots: PersonalBotService
  readonly agentStore: SqliteAgentStore
  readonly personalBotStore: SqlitePersonalBotStore
  readonly conversationStore: SqliteConversationStore
  readonly executionStore: SqliteExecutionStore
  readonly eventRecordStore: SqliteEventRecordStore
  readonly planStore: SqlitePlanStore
  readonly collaborationStore: SqliteCollaborationStore
  readonly intelligenceStore: SqliteIntelligenceStore
  readonly toolInvocationStore: SqliteToolInvocationStore
  readonly eventRetention: EventRetentionService
  readonly collaboration: NoraCollaborationService
  readonly memories: NoraMemoryService
  readonly experiences: NoraExperienceService
  readonly skills: NoraSkillService
  readonly intelligence: NoraIntelligenceService
  readonly schedules: NoraScheduleService
  readonly recovery: NoraRecoveryService
  readonly factoryStore: SqliteFactoryStore
  readonly factory: NoraFactoryService
  readonly factoryApi: NoraFactoryApi
  readonly botIntelligenceStore: SqliteBotIntelligenceStore
  readonly botIntelligenceProfiles: NoraBotIntelligenceProfileService
  readonly evaluations: NoraEvaluationService
  readonly improvements: NoraBotImprovementService
  readonly botContext: NoraBotIntelligenceContextService
  readonly botIntelligence: NoraBotIntelligenceService
  recoverInterruptedExecutions(ownerId: OwnerId): Promise<readonly ExecutionRecord[]>
  close(): void
}

export function composeSqliteBackend(request: SqliteBackendRequest): ComposedSqliteBackend {
  const inMemory = request.filePath === ':memory:'
  if (!inMemory) mkdirSync(dirname(request.filePath), { recursive: true })
  const db = new DatabaseSync(request.filePath)
  if (!inMemory) db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')

  SqlitePersonalBotStore.ensureSchema(db, request.migrationsDir)
  SqliteConversationStore.ensureSchema(db, request.migrationsDir)
  SqliteExecutionStore.ensureSchema(db, request.migrationsDir)
  SqlitePlanStore.ensureSchema(db, request.migrationsDir)
  SqliteCollaborationStore.ensureSchema(db, request.migrationsDir)
  SqliteIntelligenceStore.ensureSchema(db, request.migrationsDir)
  SqliteToolInvocationStore.ensureSchema(db, request.migrationsDir)
  SqliteFactoryStore.ensureSchema(db, request.migrationsDir)
  SqliteBotIntelligenceStore.ensureSchema(db, request.migrationsDir)

  const agentStore = new SqliteAgentStore(db)
  const personalBotStore = new SqlitePersonalBotStore(db)
  const conversationStore = new SqliteConversationStore(db)
  const executionStore = new SqliteExecutionStore(db)
  const eventRecordStore = new SqliteEventRecordStore(db)
  const planStore = new SqlitePlanStore(db)
  const collaborationStore = new SqliteCollaborationStore(db)
  const intelligenceStore = new SqliteIntelligenceStore(db)
  const toolInvocationStore = new SqliteToolInvocationStore(db)
  const factoryStore = new SqliteFactoryStore(db)
  const botIntelligenceStore = new SqliteBotIntelligenceStore(db)

  const memories = new NoraMemoryService({
    store: intelligenceStore,
    ...(request.now !== undefined && { now: request.now }),
  })
  const experiences = new NoraExperienceService({
    store: intelligenceStore,
    ...(request.now !== undefined && { now: request.now }),
  })
  const skills = new NoraSkillService({
    store: intelligenceStore,
    experiences,
    ...(request.now !== undefined && { now: request.now }),
  })
  const intelligence = new NoraIntelligenceService({ memories, experiences, skills })
  const lateBotIntelligence = new LateBotIntelligencePort()

  const runtime = new NoraRuntime({
    ...(request.runtimeOptions ?? {}),
    toolInvocationStore: request.runtimeOptions?.toolInvocationStore ?? toolInvocationStore,
    planStore: request.runtimeOptions?.planStore ?? planStore,
    checkpointStore: request.runtimeOptions?.checkpointStore ?? planStore,
    intelligence: request.runtimeOptions?.intelligence ?? intelligence,
    botIntelligence: request.runtimeOptions?.botIntelligence ?? lateBotIntelligence,
    conversationStore,
    messageStore: conversationStore,
  })

  const composed = composeEngine({
    ...(request.configuration !== undefined && { configuration: request.configuration }),
    eventBus: new InProcessEventBus(),
    agentStore,
    executionStore,
    eventRecordStore,
    personalBotStore,
    runtime,
    ...(request.modelProvider !== undefined && { modelProvider: request.modelProvider }),
    ...(request.toolProvider !== undefined && { toolProvider: request.toolProvider }),
  })
  const personalBots = composed.personalBots
  if (personalBots === undefined) throw new Error('PersonalBotService was not composed')

  const services = composeExecutionServices({
    engine: composed.engine,
    personalBots,
    conversationStore,
    messageStore: conversationStore,
    executionStore,
    planStore,
    checkpointStore: planStore,
    ...(request.now !== undefined && { now: request.now }),
  })

  const collaboration = new NoraCollaborationService({
    engine: composed.engine,
    personalBots,
    store: collaborationStore,
    ...(request.now !== undefined && { now: request.now }),
  })

  const reasoner =
    request.modelProvider !== undefined ? new ModelProviderStructuredReasoner(request.modelProvider) : undefined
  const botIntelligenceProfiles = new NoraBotIntelligenceProfileService({
    store: botIntelligenceStore,
    personalBots,
    engine: composed.engine,
    ...(request.now !== undefined && { now: request.now }),
  })
  const planner = new NoraModelPlanner({ ...(reasoner !== undefined && { reasoner }) })
  const evaluations = new NoraEvaluationService({
    store: botIntelligenceStore,
    engine: composed.engine,
    ...(request.now !== undefined && { now: request.now }),
  })
  const improvements = new NoraBotImprovementService({
    store: botIntelligenceStore,
    profiles: botIntelligenceProfiles,
    engine: composed.engine,
    ...(request.now !== undefined && { now: request.now }),
  })
  const botContext = new NoraBotIntelligenceContextService({ memories, experiences, skills })
  const botIntelligence = new NoraBotIntelligenceService({
    store: botIntelligenceStore,
    profiles: botIntelligenceProfiles,
    planner,
    evaluation: evaluations,
    improvements,
    context: botContext,
    engine: composed.engine,
    ...(request.modelSelection?.availableModels !== undefined && {
      availableModels: request.modelSelection.availableModels,
    }),
    ...(request.modelSelection?.constraints !== undefined && { modelConstraints: request.modelSelection.constraints }),
    ...(request.now !== undefined && { now: request.now }),
  })
  lateBotIntelligence.bind(botIntelligence)
  const factory = new NoraFactoryService({
    store: factoryStore,
    personalBots,
    skills,
    collaboration,
    engine: composed.engine,
    ...(request.toolProvider !== undefined && { toolProvider: request.toolProvider }),
    ...(request.factoryToolPolicy !== undefined && { toolPolicy: request.factoryToolPolicy }),
    ...(request.factoryCapabilityPolicy !== undefined && { capabilityPolicy: request.factoryCapabilityPolicy }),
    ...(reasoner !== undefined && { reasoner }),
    ...(request.now !== undefined && { now: request.now }),
    ...(request.factoryStaleClaimMs !== undefined && { staleClaimMs: request.factoryStaleClaimMs }),
  })
  const factoryApi = new NoraFactoryApi({ factory })

  const schedules = new NoraScheduleService({
    store: intelligenceStore,
    executions: services.executions,
    personalBots,
    ...(request.now !== undefined && { now: request.now }),
  })
  const eventRetention = new EventRetentionService({
    eventStore: eventRecordStore,
    executionStore,
    ...(request.now !== undefined && { now: request.now }),
  })
  const recovery = new NoraRecoveryService({
    executions: services.executions,
    executionStore,
    conversations: services.conversations,
    planStore,
    checkpointStore: planStore,
  })

  return {
    db,
    engine: composed.engine,
    runtime,
    personalBots,
    modelSelection: { availableModels: request.modelSelection?.availableModels ?? [] },
    agentStore,
    personalBotStore,
    conversationStore,
    executionStore,
    eventRecordStore,
    planStore,
    collaborationStore,
    intelligenceStore,
    toolInvocationStore,
    toolProvider: request.toolProvider,
    eventRetention,
    collaboration,
    memories,
    experiences,
    skills,
    intelligence,
    schedules,
    recovery,
    factoryStore,
    factory,
    factoryApi,
    botIntelligenceStore,
    botIntelligenceProfiles,
    evaluations,
    improvements,
    botContext,
    botIntelligence,
    conversations: services.conversations,
    executions: services.executions,
    api: services.api,
    recoverInterruptedExecutions: (ownerId) => services.executions.recoverInterruptedExecutions(ownerId),
    close: () => {
      db.close()
    },
  }
}
