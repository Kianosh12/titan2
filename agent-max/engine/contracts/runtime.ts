/**
 * Agent runtime contract (spec 5.5). A runtime prepares agent context and
 * coordinates model/tool invocations for one execution; the engine core
 * owns state transitions and persistence around it.
 */

import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { AgentId, ConversationId, CorrelationId, ExecutionId, GroupId, OwnerId } from '../../domain/identifiers.js'
import type { ExecutionInput } from '../../domain/executions/execution.js'
import type { ModelProvider } from './model-provider.js'
import type { ToolProvider } from './tool-provider.js'

export interface RuntimeInitializationContext {
  readonly runtimeId: string
  readonly engineId: string
}

export interface ContextPreparationRequest {
  readonly executionId: ExecutionId
  readonly agent: AgentDefinition
  readonly input: ExecutionInput
  readonly conversationId?: ConversationId
  readonly correlationId?: CorrelationId
}

/** Everything a runtime may hand the model/tool layer for one execution. */
export interface AgentContext {
  readonly executionId: ExecutionId
  readonly agentId: AgentId
  readonly ownerId: OwnerId
  readonly messages: readonly { readonly role: 'system' | 'user' | 'assistant' | 'tool'; readonly content: string }[]
}

export interface RuntimeInvocationHooks {
  readonly modelProvider?: ModelProvider
  readonly toolProvider?: ToolProvider
  /** The runtime reports observable steps so the engine can trace them. */
  readonly onModelInvoked?: (payload: { readonly modelId: string; readonly providerId: string; readonly inputTokens: number; readonly outputTokens: number; readonly durationMs: number }) => void
  readonly onToolInvoked?: (payload: { readonly toolId: string; readonly ok: boolean; readonly durationMs: number }) => void
  /** Granular activity events reported by the runtime and tool boundary. */
  readonly onEvent?: (type: import('../../domain/events/domain-events.js').NoraEventType, data: Readonly<Record<string, unknown>>) => void
  /** Structured planning/budget events reported by the runtime. */
  readonly onPlanEvent?: (payload: {
    readonly type: 'plan.created' | 'plan.updated' | 'plan.step_completed' | 'plan.step_failed' | 'plan.decision_made' | 'budget.exceeded'
    readonly data: Readonly<Record<string, unknown>>
  }) => void
}

export interface ActiveExecution {
  readonly executionId: ExecutionId
  readonly agent: AgentDefinition
  readonly ownerId: OwnerId
  readonly conversationId?: ConversationId
  readonly correlationId?: CorrelationId
  /** Root of the resume lineage; tool invocation identity survives resumes on it. */
  readonly lineageRootId?: ExecutionId
  /** Group context carried into tool invocations for audit attribution. */
  readonly groupId?: GroupId
}

export type RuntimeOutcome =
  | { readonly status: 'completed'; readonly outputSummary: string }
  | { readonly status: 'failed'; readonly error: unknown }

/**
 * The runtime is invoked by the engine, never the other way around:
 * it cannot persist executions, transition engine state, or reach the
 * stores — those are engine-core responsibilities.
 */
export interface AgentRuntime {
  readonly runtimeId: string
  initialize(context: RuntimeInitializationContext): Promise<void>
  prepareContext(request: ContextPreparationRequest): Promise<AgentContext>
  run(execution: ActiveExecution, context: AgentContext, hooks: RuntimeInvocationHooks): Promise<RuntimeOutcome>
  cancel(executionId: ExecutionId): Promise<void>
  /** Releases all per-execution resources; must be idempotent. */
  dispose(executionId: ExecutionId): Promise<void>
}
