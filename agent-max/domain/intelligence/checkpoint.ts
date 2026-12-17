/**
 * Restart checkpoint for an in-flight execution (Phase 4/6). It records
 * the completed plan steps and the working tool/assistant messages so a
 * restarted process can resume the same execution after its persisted
 * state is reopened.
 */

import type { ExecutionId, OwnerId, PlanId, TaskId } from '../identifiers.js'
import { validationError } from '../errors.js'
import { assertSafeRecord } from './content-policy.js'

export interface CheckpointMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool'
  readonly content: string
  /** Tool calls requested by an assistant message (native tool-calling metadata). */
  readonly toolCalls?: readonly {
    readonly id?: string
    readonly toolId?: string
    readonly name?: string
    readonly arguments?: unknown
    readonly result?: string
    readonly executed?: boolean
    readonly isError?: boolean
  }[]
  /** Provider-assigned tool call id answered by a tool message. */
  readonly toolCallId?: string
  /** Tool id/name the tool message is a result for. */
  readonly toolName?: string
}

export interface ExecutionCheckpoint {
  readonly executionId: ExecutionId
  readonly ownerId: OwnerId
  readonly planId: PlanId
  readonly completedStepIds: readonly TaskId[]
  readonly messages: readonly CheckpointMessage[]
  readonly createdAt: string
  readonly updatedAt: string
}

export function validateCheckpoint(checkpoint: unknown): void {
  if (checkpoint === null || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
    throw validationError('checkpoint: must be an object')
  }
  const candidate = checkpoint as ExecutionCheckpoint
  if (!Array.isArray(candidate.completedStepIds)) throw validationError('checkpoint.completedStepIds: must be an array')
  if (!Array.isArray(candidate.messages)) throw validationError('checkpoint.messages: must be an array')
  candidate.messages.forEach((message, index) => {
    if (!['system', 'user', 'assistant', 'tool'].includes(message.role)) {
      throw validationError(`checkpoint.messages[${index}].role: invalid`)
    }
    if (typeof message.content !== 'string') throw validationError(`checkpoint.messages[${index}].content: must be a string`)
    if (message.toolCalls !== undefined && !Array.isArray(message.toolCalls)) {
      throw validationError(`checkpoint.messages[${index}].toolCalls: must be an array`)
    }
    if (message.toolCallId !== undefined && typeof message.toolCallId !== 'string') {
      throw validationError(`checkpoint.messages[${index}].toolCallId: must be a string`)
    }
    if (message.toolName !== undefined && typeof message.toolName !== 'string') {
      throw validationError(`checkpoint.messages[${index}].toolName: must be a string`)
    }
  })
  assertSafeRecord(candidate.messages, 'checkpoint.messages')
}
