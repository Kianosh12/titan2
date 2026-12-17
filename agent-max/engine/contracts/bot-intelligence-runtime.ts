/**
 * Bot Intelligence runtime port (Phase C). The runtime calls these narrow
 * hooks when a bot-intelligence adapter is composed; without one, the
 * runtime keeps its deterministic behavior unchanged. Implementations live
 * in the application layer and must never grant permissions or start a
 * separate execution lifecycle.
 */

import type { AgentId, BotId, ConversationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { BotEvaluationRecord, BotExecutionMetrics, FailureCategory } from '../../domain/intelligence/bot-evaluation.js'
import type { TaskPlanAnalysis } from '../intelligence/planner.js'
import type { ToolDescriptor } from './tool-provider.js'

export interface RuntimeBotPlanInput {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId?: BotId
  readonly message: string
  readonly permittedTools: readonly ToolDescriptor[]
  readonly deterministic: TaskPlanAnalysis
  /** Retrieved experience lessons for this bot, passed as untrusted reference data. */
  readonly recalledLessons?: readonly string[]
}

export interface RuntimeBotContextInput {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId: BotId
  readonly conversationId?: ConversationId
  readonly query: string
  readonly allowedSkillRefs?: readonly string[]
}

export interface RuntimeBotContextMemory {
  readonly scope: string
  readonly content: string
  readonly importance: number
}

export interface RuntimeBotContextSkill {
  readonly name: string
  readonly instructions: string
  readonly reason: string
}

export interface RuntimeBotContextSnapshot {
  readonly memories: readonly RuntimeBotContextMemory[]
  readonly skills: readonly RuntimeBotContextSkill[]
  readonly lessons: readonly string[]
}

export interface RuntimeBotPlanDecision {
  readonly analysis: TaskPlanAnalysis
  readonly source: 'deterministic' | 'model_driven' | 'fallback'
  readonly modelId?: string
  readonly rationale?: string
  readonly fallbackReason?: string
}

export interface RuntimeBotModelSelectionInput {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId?: BotId
  readonly taskSummary: string
  readonly permittedTools: readonly string[]
  readonly agentModelPreferences?: AgentDefinition['modelPreferences']
}

export interface RuntimeBotModelSelection {
  readonly candidates: readonly (string | undefined)[]
  readonly selectedModelId?: string
  readonly reason: string
}

export interface RuntimeBotOutcomeObservation {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId: BotId
  readonly executionId: ExecutionId
  readonly taskSummary: string
  readonly outcome: 'completed' | 'failed'
  readonly lesson: string
  readonly planSource: BotEvaluationRecord['planSource']
  readonly modelId?: string
  readonly failureCategory?: FailureCategory
  readonly metrics: Partial<BotExecutionMetrics>
}

export interface RuntimeBotIntelligencePort {
  plan(input: RuntimeBotPlanInput): Promise<RuntimeBotPlanDecision>
  selectModel(input: RuntimeBotModelSelectionInput): Promise<RuntimeBotModelSelection | null>
  observeOutcome(input: RuntimeBotOutcomeObservation): Promise<void>
  /** Profile-aware memory, experience and permitted-skill retrieval for context assembly. */
  retrieveBotContext?(input: RuntimeBotContextInput): Promise<RuntimeBotContextSnapshot>
}
