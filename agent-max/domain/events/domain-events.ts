/**
 * Typed domain events of the Nora engine (spec 5.8). Every event travels
 * in a uniform envelope with identity, schema version and scoping
 * (owner, agent, execution, correlation). Agent Max events are always
 * owner-scoped and never bridged from another engine's event system.
 */

import type { AgentId, BotId, CorrelationId, ConversationId, EventId, ExecutionId, OwnerId, TaskId } from '../identifiers.js'

export const NORA_EVENT_SCHEMA_VERSION = 1

export const NORA_EVENT_TYPES = [
  'agent.registered',
  'agent.definition_updated',
  'execution.state_changed',
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
  'task.started',
  'task.completed',
  'task.failed',
  'plan.created',
  'plan.updated',
  'plan.step_completed',
  'plan.step_failed',
  'plan.decision_made',
  'budget.exceeded',
  'tool.invoked',
  'tool.call.received',
  'tool.call.validated',
  'tool.permission.granted',
  'tool.permission.denied',
  'tool.invocation.started',
  'tool.invocation.completed',
  'tool.invocation.failed',
  'tool.result.returned',
  'model.invoked',
  'model.requested',
  'model.responded',
  'model.continuation.started',
  'model.continuation.completed',
  'execution.recovered',
  'personal_bot.created',
  'personal_bot.updated',
  'personal_bot.archived',
  'personal_bot.restored',
  'personal_bot.configuration_updated',
  'personal_bot.version_created',
  'personal_bot.conversation_bound',
  'conversation.created',
  'conversation.message_appended',
  'factory.request.analyzed',
  'factory.plan.created',
  'factory.plan.validated',
  'factory.apply.started',
  'factory.apply.completed',
  'factory.apply.partially_failed',
  'factory.apply.failed',
  'factory.artifact.persisted',
  'factory.improvement.proposed',
  'factory.improvement.applied',
  'bot_intelligence.profile.created',
  'bot_intelligence.profile.updated',
  'bot_intelligence.evaluation.recorded',
  'bot_intelligence.improvement.proposed',
  'bot_intelligence.improvement.applied',
  'bot_intelligence.improvement.rolled_back',
  'model.selected',
] as const

export type NoraEventType = (typeof NORA_EVENT_TYPES)[number]

export interface EventEnvelope<P = unknown> {
  readonly eventId: EventId
  readonly type: NoraEventType
  readonly occurredAt: string
  readonly schemaVersion: number
  readonly ownerId: OwnerId
  readonly agentId?: AgentId
  readonly executionId?: ExecutionId
  readonly correlationId?: CorrelationId
  readonly payload: P
}

export interface AgentRegisteredPayload {
  readonly agentId: AgentId
  readonly version: number
}

export interface AgentDefinitionUpdatedPayload {
  readonly agentId: AgentId
  readonly version: number
}

export interface ExecutionStateChangedPayload {
  readonly executionId: ExecutionId
  readonly from: string
  readonly to: string
}

export interface ExecutionCompletedPayload {
  readonly executionId: ExecutionId
  readonly outputSummary: string
}

export interface ExecutionFailedPayload {
  readonly executionId: ExecutionId
  readonly category: string
  readonly code: string
  readonly message: string
}

export interface TaskStartedPayload {
  readonly taskId: TaskId
  readonly executionId: ExecutionId
}

export interface TaskCompletedPayload {
  readonly taskId: TaskId
  readonly executionId: ExecutionId
}

export interface TaskFailedPayload {
  readonly taskId: TaskId
  readonly executionId: ExecutionId
  readonly message: string
}

export interface ToolInvokedPayload {
  readonly executionId: ExecutionId
  readonly toolId: string
  readonly ok: boolean
  readonly durationMs: number
}

export interface ModelInvokedPayload {
  readonly executionId: ExecutionId
  readonly providerId: string
  readonly modelId: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly durationMs: number
}

export interface PersonalBotCreatedPayload {
  readonly botId: BotId
  readonly agentId: AgentId
  readonly displayName: string
  readonly isDefault: boolean
  readonly version: number
}

export interface PersonalBotUpdatedPayload {
  readonly botId: BotId
  readonly fields: readonly string[]
}

export interface PersonalBotArchivedPayload {
  readonly botId: BotId
  readonly archivedAt: string
}

export interface PersonalBotRestoredPayload {
  readonly botId: BotId
}

export interface PersonalBotConfigurationUpdatedPayload {
  readonly botId: BotId
  readonly version: number
}

export interface PersonalBotVersionCreatedPayload {
  readonly botId: BotId
  readonly version: number
  readonly changeNote?: string
}

export interface PersonalBotConversationBoundPayload {
  readonly botId: BotId
  readonly conversationId: ConversationId
  readonly definitionVersion: number
}

export interface ConversationCreatedPayload {
  readonly conversationId: ConversationId
  readonly botId: BotId
}

export interface ConversationMessageAppendedPayload {
  readonly conversationId: ConversationId
  readonly messageId: string
  readonly role: 'user' | 'assistant' | 'tool'
  readonly sequence: number
}

export interface FactoryLifecyclePayload {
  readonly factoryExecutionId: string
  readonly status: string
  readonly detail?: string
}

export interface FactoryArtifactPayload {
  readonly factoryExecutionId: string
  readonly artifactId: string
  readonly kind: string
  readonly personalBotId?: string
}

export interface BotIntelligencePayload {
  readonly botId: string
  readonly profileId?: string
  readonly version?: number
  readonly evaluationId?: string
  readonly proposalId?: string
  readonly detail?: string
}

export interface ModelSelectedPayload {
  readonly executionId?: string
  readonly botId?: string
  readonly modelId?: string
  readonly reason: string
}

export type NoraEventOf<T extends NoraEventType> =
  T extends 'agent.registered' ? EventEnvelope<AgentRegisteredPayload>
  : T extends 'agent.definition_updated' ? EventEnvelope<AgentDefinitionUpdatedPayload>
  : T extends 'execution.state_changed' ? EventEnvelope<ExecutionStateChangedPayload>
  : T extends 'execution.completed' ? EventEnvelope<ExecutionCompletedPayload>
  : T extends 'execution.failed' ? EventEnvelope<ExecutionFailedPayload>
  : T extends 'tool.invoked' ? EventEnvelope<ToolInvokedPayload>
  : T extends 'model.invoked' ? EventEnvelope<ModelInvokedPayload>
  : T extends 'personal_bot.created' ? EventEnvelope<PersonalBotCreatedPayload>
  : T extends 'personal_bot.updated' ? EventEnvelope<PersonalBotUpdatedPayload>
  : T extends 'personal_bot.archived' ? EventEnvelope<PersonalBotArchivedPayload>
  : T extends 'personal_bot.restored' ? EventEnvelope<PersonalBotRestoredPayload>
  : T extends 'personal_bot.configuration_updated' ? EventEnvelope<PersonalBotConfigurationUpdatedPayload>
  : T extends 'personal_bot.version_created' ? EventEnvelope<PersonalBotVersionCreatedPayload>
  : T extends 'personal_bot.conversation_bound' ? EventEnvelope<PersonalBotConversationBoundPayload>
  : T extends 'conversation.created' ? EventEnvelope<ConversationCreatedPayload>
  : T extends 'conversation.message_appended' ? EventEnvelope<ConversationMessageAppendedPayload>
  : T extends 'factory.request.analyzed' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.plan.created' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.plan.validated' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.apply.started' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.apply.completed' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.apply.partially_failed' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.apply.failed' ? EventEnvelope<FactoryLifecyclePayload>
  : T extends 'factory.artifact.persisted' ? EventEnvelope<FactoryArtifactPayload>
  : T extends 'factory.improvement.proposed' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'factory.improvement.applied' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.profile.created' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.profile.updated' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.evaluation.recorded' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.improvement.proposed' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.improvement.applied' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'bot_intelligence.improvement.rolled_back' ? EventEnvelope<BotIntelligencePayload>
  : T extends 'model.selected' ? EventEnvelope<ModelSelectedPayload>
  : EventEnvelope

export interface EnvelopeValidationResult {
  readonly ok: boolean
  readonly errors: readonly string[]
}

export function validateEventEnvelope(envelope: unknown): EnvelopeValidationResult {
  const errors: string[] = []
  if (envelope === null || typeof envelope !== 'object') return { ok: false, errors: ['envelope must be an object'] }
  const e = envelope as Record<string, unknown>
  if (typeof e.eventId !== 'string' || !e.eventId.startsWith('evt_')) errors.push('eventId: must be an event id with the "evt_" prefix')
  if (typeof e.type !== 'string' || !NORA_EVENT_TYPES.includes(e.type as NoraEventType)) errors.push(`type: must be one of ${NORA_EVENT_TYPES.join(', ')}`)
  if (typeof e.occurredAt !== 'string' || Number.isNaN(Date.parse(e.occurredAt))) errors.push('occurredAt: must be an ISO-8601 timestamp')
  if (e.schemaVersion !== NORA_EVENT_SCHEMA_VERSION) errors.push(`schemaVersion: must be ${NORA_EVENT_SCHEMA_VERSION}`)
  if (typeof e.ownerId !== 'string' || !e.ownerId.startsWith('own_')) errors.push('ownerId: events are owner-scoped; ownerId is required')
  if (e.payload === undefined) errors.push('payload: must be present (use null for empty payloads)')
  return { ok: errors.length === 0, errors }
}
