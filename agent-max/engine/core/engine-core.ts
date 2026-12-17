/**
 * NoraEngine — the Agent Max engine core (spec 5.1). It composes the
 * validated configuration with injected infrastructure adapters, owns the
 * execution state machine, persistence and event publication, and drives
 * the runtime contract. The engine is deliberately dependency-free:
 * every store/provider/runtime arrives through its contracts.
 */

import type { AgentId, CorrelationId, ConversationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import { EventIdOf } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import { assertValidAgentDefinition } from '../../domain/agents/agent-definition.js'
import type { ExecutionInput, ExecutionRecord } from '../../domain/executions/execution.js'
import { isTerminalExecution } from '../../domain/executions/execution.js'
import type { ExecutionStatus } from '../../domain/executions/execution-status.js'
import { NoraError } from '../../domain/errors.js'
import type { EventEnvelope, NoraEventType } from '../../domain/events/domain-events.js'
import type { NoraEventOf } from '../../domain/events/domain-events.js'
import type { EventBus, EventMatcher, Subscription, SubscriptionOptions } from '../events/event-bus.js'
import { assertTransition } from '../lifecycle/execution-lifecycle.js'
import type { AgentStore, EventRecordStore, ExecutionStore } from '../contracts/stores.js'
import type { AgentRuntime, RuntimeInvocationHooks } from '../contracts/runtime.js'
import type { ModelProvider } from '../contracts/model-provider.js'
import type { ToolProvider } from '../contracts/tool-provider.js'
import type { EngineConfiguration } from '../contracts/engine-configuration.js'
import { validateEngineConfiguration } from '../contracts/engine-configuration.js'

export interface NoraEngineDependencies {
  readonly eventBus: EventBus
  readonly agentStore: AgentStore
  readonly executionStore: ExecutionStore
  readonly eventRecordStore?: EventRecordStore
  readonly runtime?: AgentRuntime
  readonly modelProvider?: ModelProvider
  readonly toolProvider?: ToolProvider
}

export interface CreateExecutionRequest {
  readonly agentId: AgentId
  readonly ownerId: OwnerId
  readonly input: ExecutionInput
  readonly conversationId?: ConversationId
  readonly correlationId?: CorrelationId
  readonly requestId?: string
  readonly parentExecutionId?: ExecutionId
  readonly resumedFromExecutionId?: ExecutionId
  readonly resumeGeneration?: number
  readonly lineageRootId?: ExecutionId
}

export interface NoraEventContext {
  readonly ownerId: OwnerId
  readonly agentId?: AgentId
  readonly executionId?: ExecutionId
  readonly correlationId?: CorrelationId
}

type EnvelopeFor = <P>(type: NoraEventType, context: NoraEventContext, payload: P) => EventEnvelope

export class NoraEngine {
  private readonly config: EngineConfiguration
  private readonly deps: NoraEngineDependencies
  private readonly activeExecutions = new Set<ExecutionId>()
  private readonly activeOwners = new Map<ExecutionId, OwnerId>()
  private readonly disposedExecutions = new Set<ExecutionId>()
  private shutDown = false

  private constructor(config: EngineConfiguration, deps: NoraEngineDependencies) {
    this.config = config
    this.deps = deps
  }

  static create(config: EngineConfiguration, deps: NoraEngineDependencies): NoraEngine {
    validateEngineConfiguration(config)
    return new NoraEngine(config, deps)
  }

  configuration(): EngineConfiguration {
    return this.config
  }

  // ------------------------------------------------------------------
  // Agent identity services
  // ------------------------------------------------------------------

  async registerAgent(definition: AgentDefinition): Promise<AgentDefinition> {
    this.assertNotShutdown()
    const registered = this.registryRegister(definition)
    await this.deps.agentStore.save(registered)
    this.emit('agent.registered', { ownerId: registered.ownerId, agentId: registered.id }, {
      agentId: registered.id,
      version: registered.version,
    })
    return registered
  }

  getAgent(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition> {
    return this.deps.agentStore.get(agentId, ownerId).then((found) => {
      if (found === null) throw new NoraError({ category: 'agent_not_found', message: `agent "${agentId}" is not registered` })
      return found
    })
  }

  listAgents(ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    return this.deps.agentStore.list(ownerId)
  }

  // ------------------------------------------------------------------
  // Execution services
  // ------------------------------------------------------------------

  async createExecution(request: CreateExecutionRequest): Promise<ExecutionRecord> {
    this.assertNotShutdown()
    const agent = await this.deps.agentStore.get(request.agentId, request.ownerId)
    if (agent === null) {
      throw new NoraError({ category: 'agent_not_found', message: `agent "${request.agentId}" is not registered` })
    }
    const now = new Date().toISOString()
    const executionId = this.newExecutionId()
    const resumeGeneration = request.resumeGeneration ?? 0
    if (!Number.isInteger(resumeGeneration) || resumeGeneration < 0) {
      throw new NoraError({ category: 'validation', message: 'resumeGeneration: must be a non-negative integer' })
    }
    const record: ExecutionRecord = {
      executionId,
      agentId: request.agentId,
      ownerId: request.ownerId,
      status: 'created',
      input: request.input,
      createdAt: now,
      updatedAt: now,
      ...(request.conversationId !== undefined && { conversationId: request.conversationId }),
      ...(request.correlationId !== undefined && { correlationId: request.correlationId }),
      ...(request.requestId !== undefined && { requestId: request.requestId }),
      ...(request.parentExecutionId !== undefined && { parentExecutionId: request.parentExecutionId }),
      ...(request.resumedFromExecutionId !== undefined && { resumedFromExecutionId: request.resumedFromExecutionId }),
      resumeGeneration,
      lineageRootId: request.lineageRootId ?? executionId,
    }
    await this.deps.executionStore.save(record)
    return record
  }

  queueExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    return this.transition(executionId, ownerId, 'queued')
  }

  /**
   * Drives one execution to a terminal state through the runtime
   * contract: queued → initializing → running → completed | failed, with
   * cancellation, timeout and concurrency-limit enforcement. The slot is
   * reserved synchronously so the limit is deterministic.
   */
  async execute(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    this.assertNotShutdown()
    if (this.activeExecutions.size >= this.config.maxConcurrentExecutions) {
      throw new NoraError({
        category: 'resource_limit',
        message: `concurrency limit reached (${this.config.maxConcurrentExecutions}); execution "${executionId}" not started`,
        executionId,
      })
    }
    this.activeExecutions.add(executionId)
    this.activeOwners.set(executionId, ownerId)
    try {
      const current = await this.requireExecution(executionId, ownerId)
      if (current.status !== 'queued') {
        throw notQueuedError(current.status, executionId)
      }
      return await this.driveExecution(executionId, ownerId)
    } finally {
      this.activeExecutions.delete(executionId)
      this.activeOwners.delete(executionId)
    }
  }

  private async driveExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.requireExecution(executionId, ownerId)
    const correlationId = record.correlationId
    const runtime = this.deps.runtime
    try {
      if (runtime === undefined) {
        throw new NoraError({
          category: 'configuration',
          message: 'no runtime is configured; the engine cannot execute without one',
          executionId,
        })
      }
      await this.transition(executionId, ownerId, 'initializing')
      await runtime.initialize({ runtimeId: runtime.runtimeId, engineId: this.config.engineId })
      const context = await runtime.prepareContext({
        executionId,
        agent: await this.requireAgent(record.agentId, ownerId),
        input: record.input,
        ...(record.conversationId !== undefined && { conversationId: record.conversationId }),
        ...(correlationId !== undefined && { correlationId }),
      })
      await this.transition(executionId, ownerId, 'running')

      // A cancel may have landed while the runtime was initializing; a
      // terminal state must not be overwritten by a late run.
      const beforeRun = await this.requireExecution(executionId, ownerId)
      if (isTerminalExecution(beforeRun.status)) {
        return beforeRun
      }

      const outcome = await this.runWithTimeout(
        runtime.run(
          {
            executionId,
            agent: await this.requireAgent(record.agentId, ownerId),
            ownerId,
            lineageRootId: record.lineageRootId ?? executionId,
            ...(record.conversationId !== undefined && { conversationId: record.conversationId }),
            ...(correlationId !== undefined && { correlationId }),
            ...(record.input.groupId !== undefined && { groupId: record.input.groupId }),
          },
          context,
          this.invocationHooks(record),
        ),
        executionId,
      )

      const latest = await this.requireExecution(executionId, ownerId)
      if (isTerminalExecution(latest.status)) {
        // Cancelled while running: the persisted terminal state stands.
        return latest
      }
      if (outcome.status === 'completed') {
        return await this.complete(executionId, ownerId, outcome.outputSummary ?? '')
      }
      throw NoraError.normalize(outcome.error, { executionId, ...(correlationId !== undefined && { correlationId }) })
    } catch (error) {
      const normalized = NoraError.normalize(error, {
        executionId,
        ...(correlationId !== undefined && { correlationId }),
      })
      return await this.fail(executionId, ownerId, normalized)
    } finally {
      await this.disposeSafely(runtime, executionId)
    }
  }

  async cancel(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.requireExecution(executionId, ownerId)
    if (isTerminalExecution(record.status)) {
      throw new NoraError({
        category: 'invalid_state_transition',
        message: `execution "${executionId}" is already terminal (${record.status})`,
        executionId,
      })
    }
    if (this.deps.runtime !== undefined) {
      try {
        await this.deps.runtime.cancel(executionId)
      } catch (error) {
        // Cancellation proceeds even if the runtime cancel hook misbehaves.
        NoraError.normalize(error, { executionId })
      }
    }
    const cancelled = await this.transition(executionId, ownerId, 'cancelled')
    this.emit('execution.cancelled', { ownerId, executionId, correlationId: record.correlationId }, { executionId })
    return cancelled
  }

  getExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord | null> {
    return this.deps.executionStore.get(executionId, ownerId)
  }

  listExecutions(ownerId: OwnerId): Promise<readonly ExecutionRecord[]> {
    return this.deps.executionStore.listByOwner(ownerId)
  }

  // ------------------------------------------------------------------
  // Events
  // ------------------------------------------------------------------

  subscribe(matcher: EventMatcher, handler: (event: EventEnvelope) => void, options?: SubscriptionOptions): Subscription {
    return this.deps.eventBus.subscribe(matcher, handler, options)
  }

  /**
   * Publishes a typed domain event through the engine's own envelope
   * construction and event-record path (spec AMX-P2-002 §12). Application
   * services use this instead of building envelopes by hand.
   */
  publishDomainEvent<T extends NoraEventType>(type: T, context: NoraEventContext, payload: NoraEventOf<T>['payload']): EventEnvelope {
    this.assertNotShutdown()
    return (this.emit as (t: NoraEventType, c: NoraEventContext, p: unknown) => EventEnvelope)(type, context, payload)
  }

  eventHistory(ownerId: OwnerId): Promise<readonly EventEnvelope[]> {
    if (this.deps.eventRecordStore === undefined) return Promise.resolve([])
    return this.deps.eventRecordStore.listByOwner(ownerId)
  }

  // ------------------------------------------------------------------
  // Shutdown
  // ------------------------------------------------------------------

  async shutdown(): Promise<void> {
    this.shutDown = true
    for (const executionId of [...this.activeExecutions]) {
      const ownerId = this.activeOwners.get(executionId)
      if (ownerId === undefined) continue
      const record = await this.deps.executionStore.get(executionId, ownerId)
      if (record !== null && !isTerminalExecution(record.status)) {
        await this.cancel(executionId, ownerId).catch(() => undefined)
      }
    }
    this.activeExecutions.clear()
    this.activeOwners.clear()
  }

  // ------------------------------------------------------------------
  // Internal helpers
  // ------------------------------------------------------------------

  private registryRegister(definition: AgentDefinition): AgentDefinition {
    assertValidAgentDefinition(definition)
    return definition
  }

  private assertNotShutdown(): void {
    if (this.shutDown) {
      throw new NoraError({ category: 'internal_engine_error', message: 'engine is shut down; no further work is accepted' })
    }
  }

  private newExecutionId(): ExecutionId {
    return `exc_${crypto.randomUUID()}` as ExecutionId
  }

  private async requireExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.deps.executionStore.get(executionId, ownerId)
    if (record === null) {
      throw new NoraError({ category: 'execution_not_found', message: `execution "${executionId}" does not exist`, executionId })
    }
    return record
  }

  private async requireAgent(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition> {
    const agent = await this.deps.agentStore.get(agentId, ownerId)
    if (agent === null) {
      throw new NoraError({ category: 'agent_not_found', message: `agent "${agentId}" is not registered` })
    }
    return agent
  }

  private async transition(
    executionId: ExecutionId,
    ownerId: OwnerId,
    to: ExecutionStatus,
    patch?: Partial<Pick<ExecutionRecord, 'outputSummary' | 'failure'>>,
  ): Promise<ExecutionRecord> {
    const record = await this.requireExecution(executionId, ownerId)
    const next = assertTransition(record.status, to, executionId)
    const now = new Date().toISOString()
    const updated: ExecutionRecord = {
      ...record,
      ...patch,
      status: next,
      updatedAt: now,
      ...(next === 'running' && record.startedAt === undefined && { startedAt: now }),
      ...(isTerminalExecution(next) && { finishedAt: now }),
    }
    const persisted = await this.deps.executionStore.updateStatus(updated)
    this.emit(
      'execution.state_changed',
      { ownerId, agentId: record.agentId, executionId, correlationId: record.correlationId },
      { executionId, from: record.status, to: next },
    )
    return persisted
  }

  private async complete(executionId: ExecutionId, ownerId: OwnerId, outputSummary: string): Promise<ExecutionRecord> {
    const record = await this.transition(executionId, ownerId, 'completed', { outputSummary })
    this.emit('execution.completed', { ownerId, executionId, correlationId: record.correlationId }, { executionId, outputSummary })
    return record
  }

  private async fail(executionId: ExecutionId, ownerId: OwnerId, error: NoraError): Promise<ExecutionRecord> {
    const latest = await this.requireExecution(executionId, ownerId)
    if (isTerminalExecution(latest.status)) return latest
    const record = await this.transition(executionId, ownerId, 'failed')
    const failed: ExecutionRecord = {
      ...record,
      failure: { category: error.category, code: error.code, message: error.message },
    }
    const persisted = await this.deps.executionStore.updateStatus(failed)
    this.emit(
      'execution.failed',
      { ownerId, executionId, correlationId: record.correlationId },
      { executionId, category: error.category, code: error.code, message: error.message },
    )
    return persisted
  }

  private invocationHooks(record: ExecutionRecord): RuntimeInvocationHooks {
    const context: NoraEventContext = {
      ownerId: record.ownerId,
      agentId: record.agentId,
      executionId: record.executionId,
      ...(record.correlationId !== undefined && { correlationId: record.correlationId }),
    }
    return {
      ...(this.deps.modelProvider !== undefined && { modelProvider: this.deps.modelProvider }),
      ...(this.deps.toolProvider !== undefined && { toolProvider: this.deps.toolProvider }),
      ...(this.deps.modelProvider !== undefined && {
        onModelInvoked: (payload) => {
          this.emit('model.invoked', context, { executionId: record.executionId, ...payload })
        },
      }),
      ...(this.deps.toolProvider !== undefined && {
        onToolInvoked: (payload) => {
          this.emit('tool.invoked', context, { executionId: record.executionId, ...payload })
        },
      }),
      onEvent: (type, data) => {
        this.emit(type, context, {
          timestamp: new Date().toISOString(),
          ownerId: record.ownerId,
          executionId: record.executionId,
          agentId: record.agentId,
          ...(record.correlationId !== undefined && { correlationId: record.correlationId }),
          ...data,
        })
      },
      onPlanEvent: (payload) => {
        this.emit(payload.type, context, { executionId: record.executionId, ...payload.data })
      },
    }
  }

  private runWithTimeout(promise: Promise<RuntimeOutcomeLike>, executionId: ExecutionId): Promise<RuntimeOutcomeLike> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new NoraError({
          category: 'timeout',
          message: `execution "${executionId}" exceeded the ${this.config.defaultExecutionTimeoutMs}ms engine budget`,
          executionId,
        }))
      }, this.config.defaultExecutionTimeoutMs)
    })
    return Promise.race([promise, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    }) as Promise<RuntimeOutcomeLike>
  }

  private async disposeSafely(runtime: AgentRuntime | undefined, executionId: ExecutionId): Promise<void> {
    if (runtime === undefined) return
    try {
      await runtime.dispose(executionId)
      this.disposedExecutions.add(executionId)
    } catch (error) {
      NoraError.normalize(error, { executionId })
    }
  }

  private readonly emit: EnvelopeFor = (type, context, payload) => {
    const envelope: EventEnvelope = {
      eventId: EventIdOf.create(),
      type,
      occurredAt: new Date().toISOString(),
      schemaVersion: this.config.eventSchemaVersion,
      ownerId: context.ownerId,
      ...(context.agentId !== undefined && { agentId: context.agentId }),
      ...(context.executionId !== undefined && { executionId: context.executionId }),
      ...(context.correlationId !== undefined && { correlationId: context.correlationId }),
      payload,
    }
    this.deps.eventBus.publish(envelope)
    if (this.deps.eventRecordStore !== undefined) {
      void this.deps.eventRecordStore.append(envelope).catch(() => undefined)
    }
    return envelope
  }
}

interface RuntimeOutcomeLike {
  readonly status: 'completed' | 'failed'
  readonly outputSummary?: string
  readonly error?: unknown
}

function notQueuedError(status: ExecutionStatus, executionId: ExecutionId): NoraError {
  return new NoraError({
    category: 'invalid_state_transition',
    message: `execution "${executionId}" is in state "${status}"; only queued executions can be executed`,
    executionId,
  })
}
