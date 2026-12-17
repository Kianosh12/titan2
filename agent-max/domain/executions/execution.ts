/**
 * Execution entity — one independent execution instance with its own
 * identity and state, distinct from agent identity and conversation
 * identity (spec 5.4, 10).
 */

import type { AgentId, ConversationId, CorrelationId, ExecutionId, GroupId, OwnerId, TaskId } from '../identifiers.js'
import type { ExecutionStatus } from './execution-status.js'

export interface ExecutionInput {
  readonly message: string
  readonly attachments?: readonly string[]
  /** Group context for audit attribution when the execution came from a Group Chat. */
  readonly groupId?: GroupId
}

export interface ExecutionRecord {
  readonly executionId: ExecutionId
  readonly agentId: AgentId
  readonly ownerId: OwnerId
  /** Optional link to a conversation; execution identity is separate. */
  readonly conversationId?: ConversationId
  readonly correlationId?: CorrelationId
  readonly rootTaskId?: TaskId
  /** Client-supplied idempotency key scoped to the owner. */
  readonly requestId?: string
  readonly status: ExecutionStatus
  readonly input: ExecutionInput
  readonly createdAt: string
  readonly updatedAt: string
  readonly startedAt?: string
  readonly finishedAt?: string
  /** Final assistant output, present once the execution completed. */
  readonly outputSummary?: string
  /** Present once the execution reaches a terminal state. */
  readonly failure?: { readonly category: string; readonly code: string; readonly message: string }
  /** Immediate parent execution when this execution was created by a resume. */
  readonly parentExecutionId?: ExecutionId
  /** Source execution this execution resumed from (same as parent today). */
  readonly resumedFromExecutionId?: ExecutionId
  /** 0 for an initial execution; incremented by one on each resume. */
  readonly resumeGeneration?: number
  /** Root execution id shared by every generation in a resume chain. */
  readonly lineageRootId?: ExecutionId
}

export function isTerminalExecution(status: ExecutionStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}
