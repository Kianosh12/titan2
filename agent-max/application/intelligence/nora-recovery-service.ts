/**
 * NoraRecoveryService (Phase 6): restart recovery and continuation of
 * resumable executions from durable plans and checkpoints. Recovery never
 * rewrites a terminal execution; resuming creates a new execution on the
 * same conversation/bot that continues from the persisted plan steps and
 * checkpoint messages (idempotent per source execution).
 */

import { resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import { isTerminalExecution } from '../../domain/executions/execution.js'
import type { ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { CheckpointStore, PlanStore } from '../../engine/contracts/intelligence-stores.js'
import type { ExecutionStore } from '../../engine/contracts/stores.js'
import type { ConversationService } from '../conversations/conversation-service.js'
import type { NoraExecutionService } from '../execution/nora-execution-service.js'

export interface NoraRecoveryServiceDeps {
  readonly executions: NoraExecutionService
  readonly executionStore: ExecutionStore
  readonly conversations: ConversationService
  readonly planStore: PlanStore
  readonly checkpointStore: CheckpointStore
  readonly now?: () => string
}

export interface ResumableExecution {
  readonly executionId: ExecutionId
  readonly conversationId?: string
  readonly status: string
}

export interface ResumeExecutionResult {
  readonly execution: ExecutionRecord
  readonly replayed: boolean
}

export class NoraRecoveryService {
  private readonly executions: NoraExecutionService
  private readonly executionStore: ExecutionStore
  private readonly conversations: ConversationService
  private readonly planStore: PlanStore
  private readonly checkpointStore: CheckpointStore

  constructor(deps: NoraRecoveryServiceDeps) {
    this.executions = deps.executions
    this.executionStore = deps.executionStore
    this.conversations = deps.conversations
    this.planStore = deps.planStore
    this.checkpointStore = deps.checkpointStore
  }

  /** Cancels executions left non-terminal by a previous process. */
  async recoverAfterRestart(ownerId: OwnerId): Promise<readonly ExecutionRecord[]> {
    return this.executions.recoverInterruptedExecutions(ownerId)
  }

  /** Terminal executions that still hold a durable plan + checkpoint. */
  async listResumable(ownerId: OwnerId): Promise<readonly ResumableExecution[]> {
    const executions = await this.executionStore.listByOwner(ownerId)
    const resumable: ResumableExecution[] = []
    for (const execution of executions) {
      if (!isTerminalExecution(execution.status)) continue
      const checkpoint = await this.checkpointStore.getCheckpoint(ownerId, execution.executionId)
      if (checkpoint === null) continue
      const plan = await this.planStore.getByExecution(ownerId, execution.executionId)
      if (plan === null) continue
      resumable.push({
        executionId: execution.executionId,
        ...(execution.conversationId !== undefined && { conversationId: execution.conversationId }),
        status: execution.status,
      })
    }
    return resumable
  }

  /**
   * Resumes an interrupted/failed execution from its durable plan and
   * checkpoint. Idempotent: the same source execution always maps to the
   * same resumed execution request id.
   */
  async resumeExecution(input: {
    readonly ownerId: OwnerId
    readonly executionId: ExecutionId
  }): Promise<ResumeExecutionResult> {
    const source = await this.executionStore.get(input.executionId, input.ownerId)
    if (source === null) {
      throw resourceNotFoundError(`execution "${input.executionId}" does not exist for this owner`)
    }
    if (!isTerminalExecution(source.status)) {
      throw validationError(`execution "${input.executionId}" is still ${source.status} and cannot be resumed`)
    }
    const plan = await this.planStore.getByExecution(input.ownerId, source.executionId)
    if (plan === null) {
      throw validationError(`execution "${input.executionId}" has no durable plan to resume from`)
    }
    const checkpoint = await this.checkpointStore.getCheckpoint(input.ownerId, source.executionId)
    if (checkpoint === null) {
      throw validationError(`execution "${input.executionId}" has no durable checkpoint to resume from`)
    }
    if (source.conversationId === undefined) {
      throw validationError(`execution "${input.executionId}" has no conversation to resume`)
    }
    const conversation = await this.conversations.getConversationOrNull(source.conversationId, input.ownerId)
    if (conversation === null) {
      throw resourceNotFoundError(`conversation "${source.conversationId}" does not exist for this owner`)
    }
    const submitted = await this.executions.submitMessage({
      ownerId: input.ownerId,
      botId: conversation.botId,
      conversationId: source.conversationId,
      message: source.input.message,
      requestId: `resume:${source.executionId}`,
      resumeFrom: { plan, checkpoint },
    })
    return { execution: submitted.execution, replayed: submitted.replayed }
  }
}
