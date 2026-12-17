/**
 * Runtime intelligence contract (Phase 6): the narrow port the engine's
 * runtime uses to recall owner-scoped memory/skills and record execution
 * experiences. Implementations live in the application layer.
 */

import type { AgentId, BotId, ConversationId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { ExperienceOutcome } from '../../domain/memory/persistent-intelligence.js'

export interface RecalledIntelligenceEntry {
  readonly kind: 'memory' | 'skill' | 'experience'
  readonly label: string
  readonly content: string
}

export interface RuntimeIntelligencePrepareInput {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId?: BotId
  readonly conversationId?: ConversationId
  readonly query: string
  /** Capability refs assigned to the bot (for example `skill:<name>`); limits skill recall when present. */
  readonly allowedCapabilityRefs?: readonly string[]
}

export interface RuntimeIntelligenceOutcomeInput {
  readonly ownerId: OwnerId
  readonly agentId: AgentId
  readonly botId?: BotId
  readonly executionId: ExecutionId
  readonly taskSummary: string
  readonly outcome: ExperienceOutcome
  readonly lesson: string
}

export interface RuntimeIntelligencePort {
  prepareContext(input: RuntimeIntelligencePrepareInput): Promise<readonly RecalledIntelligenceEntry[]>
  recordOutcome(input: RuntimeIntelligenceOutcomeInput): Promise<void>
}
