/**
 * NoraExecutionService — owner-scoped application service that turns a
 * message into a durable execution and drives it through the Nora engine
 * (AMX-P3-001 §2, §8, §9): submit + idempotency, status, result,
 * cancellation, waiting and recovery of interrupted executions.
 */

import { assertBotSelectable } from '../../domain/bots/personal-bot.js'
import { MESSAGE_CONTENT_MAX_LENGTH } from '../../domain/conversations/conversation.js'
import type { Conversation, ConversationMessage } from '../../domain/conversations/conversation.js'
import { NoraError, resourceNotFoundError, validationError } from '../../domain/errors.js'
import type { ExecutionStatus } from '../../domain/executions/execution-status.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import { isTerminalExecution } from '../../domain/executions/execution.js'
import type { ExecutionCheckpoint } from '../../domain/intelligence/checkpoint.js'
import type { ExecutionPlan } from '../../domain/intelligence/plan.js'
import type { ConversationId, ExecutionId, MessageId, OwnerId } from '../../domain/identifiers.js'
import { MessageIdOf, PlanIdOf } from '../../domain/identifiers.js'
import type { BotId, CorrelationId } from '../../domain/identifiers.js'
import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { CheckpointStore, PlanStore } from '../../engine/contracts/intelligence-stores.js'
import type { ExecutionStore, MessageStore } from '../../engine/contracts/stores.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import type { ConversationService } from '../conversations/conversation-service.js'

export interface NoraExecutionServiceDeps {
  readonly engine: NoraEngine
  readonly personalBots: PersonalBotService
  readonly conversations: ConversationService
  readonly messageStore: MessageStore
  readonly executionStore: ExecutionStore
  readonly planStore?: PlanStore
  readonly checkpointStore?: CheckpointStore
  readonly now?: () => string
  readonly newMessageId?: () => MessageId
}

export interface ResumeFromSnapshot {
  readonly plan: ExecutionPlan
  readonly checkpoint: ExecutionCheckpoint
}

export interface SubmitMessageRequest {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly conversationId?: ConversationId
  readonly message: string
  readonly requestId?: string
  readonly correlationId?: CorrelationId
  readonly resumeFrom?: ResumeFromSnapshot
}

function resumePlanFor(plan: ExecutionPlan, executionId: ExecutionId, now: string): ExecutionPlan {
  return {
    ...plan,
    id: PlanIdOf.create(),
    executionId,
    status: 'active',
    revision: plan.revision + 1,
    updatedAt: now,
    steps: plan.steps.map((step) => {
      if (step.status === 'completed' || step.status === 'skipped') return step
      const { error: _error, startedAt: _startedAt, finishedAt: _finishedAt, outputSummary: _outputSummary, ...rest } = step
      return { ...rest, status: 'pending' as const }
    }),
  }
}

export interface SubmitMessageResult {
  readonly conversationId: ConversationId
  readonly execution: ExecutionRecord
  readonly userMessage: ConversationMessage
  /** True when the same owner+requestId was submitted before. */
  readonly replayed: boolean
}

export interface WaitForExecutionOptions {
  readonly timeoutMs?: number
  readonly pollMs?: number
}

export interface ExecutionResultSnapshot {
  readonly executionId: ExecutionId
  readonly status: ExecutionStatus
  readonly conversationId?: ConversationId
  readonly content: string | null
  readonly failure?: ExecutionRecord['failure']
  readonly createdAt: string
  readonly updatedAt: string
  readonly finishedAt?: string
}

const REQUEST_ID_MAX_LENGTH = 200
const DEFAULT_WAIT_TIMEOUT_MS = 10_000
const DEFAULT_POLL_MS = 5

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function userMessageDedupeKey(executionId: ExecutionId): string {
  return `user:${executionId}`
}

function assistantMessageDedupeKey(executionId: ExecutionId): string {
  return `assistant:${executionId}`
}

export class NoraExecutionService {
  private readonly engine: NoraEngine
  private readonly personalBots: PersonalBotService
  private readonly conversations: ConversationService
  private readonly messageStore: MessageStore
  private readonly executionStore: ExecutionStore
  private readonly planStore?: PlanStore
  private readonly checkpointStore?: CheckpointStore
  private readonly now: () => string
  private readonly newMessageId: () => MessageId
  private readonly activeRuns = new Map<ExecutionId, Promise<void>>()

  constructor(deps: NoraExecutionServiceDeps) {
    this.engine = deps.engine
    this.personalBots = deps.personalBots
    this.planStore = deps.planStore
    this.checkpointStore = deps.checkpointStore
    this.conversations = deps.conversations
    this.messageStore = deps.messageStore
    this.executionStore = deps.executionStore
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newMessageId = deps.newMessageId ?? (() => MessageIdOf.create())
  }

  async submitMessage(request: SubmitMessageRequest): Promise<SubmitMessageResult> {
    if (typeof request.message !== 'string' || request.message.trim().length === 0) {
      throw validationError('message: must be a non-empty string')
    }
    if (request.message.length > MESSAGE_CONTENT_MAX_LENGTH) {
      throw validationError(`message: must be at most ${MESSAGE_CONTENT_MAX_LENGTH} characters`)
    }
    if (request.requestId !== undefined) {
      if (typeof request.requestId !== 'string' || request.requestId.trim().length === 0 || request.requestId.length > REQUEST_ID_MAX_LENGTH) {
        throw validationError(`requestId: must be a non-empty string of at most ${REQUEST_ID_MAX_LENGTH} characters`)
      }
    }

    const owned = await this.personalBots.getBot(request.botId, request.ownerId)
    assertBotSelectable(owned.bot)
    const definition = await this.engine.getAgent(owned.bot.agentId, request.ownerId)
    if (definition === null) {
      throw new NoraError({
        category: 'agent_not_found',
        message: `agent definition "${owned.bot.agentId}" does not exist for this owner`,
      })
    }

    if (request.requestId !== undefined) {
      const existing = await this.executionStore.findByRequestId?.(request.ownerId, request.requestId)
      if (existing !== undefined && existing !== null) {
        return this.replayExisting(existing, request, owned.bot.agentId)
      }
    }

    let conversation: Conversation
    if (request.conversationId !== undefined) {
      const found = await this.conversations.getConversationOrNull(request.conversationId, request.ownerId)
      if (found === null || found.botId !== request.botId) {
        throw resourceNotFoundError(`conversation "${request.conversationId}" does not exist for this bot under this owner`)
      }
      if (found.status !== 'active') {
        throw validationError(`conversation "${request.conversationId}" is archived`)
      }
      conversation = found
    } else {
      conversation = await this.conversations.createConversation({
        ownerId: request.ownerId,
        botId: request.botId,
      })
    }

    let lineage: {
      parentExecutionId: ExecutionId
      resumedFromExecutionId: ExecutionId
      resumeGeneration: number
      lineageRootId: ExecutionId
    } | undefined
    if (request.resumeFrom !== undefined) {
      const sourceId = request.resumeFrom.plan.executionId
      const source = await this.executionStore.get(sourceId, request.ownerId)
      if (source === null) {
        throw resourceNotFoundError(`execution "${sourceId}" does not exist for this owner`)
      }
      lineage = {
        parentExecutionId: source.executionId,
        resumedFromExecutionId: source.executionId,
        resumeGeneration: (source.resumeGeneration ?? 0) + 1,
        lineageRootId: source.lineageRootId ?? source.executionId,
      }
    }

    let created: ExecutionRecord
    try {
      created = await this.engine.createExecution({
        agentId: owned.bot.agentId,
        ownerId: request.ownerId,
        input: { message: request.message },
        conversationId: conversation.id,
        ...(request.requestId !== undefined && { requestId: request.requestId }),
        ...(request.correlationId !== undefined && { correlationId: request.correlationId }),
        ...(lineage !== undefined && lineage),
      })
    } catch (error) {
      if (request.requestId !== undefined && error instanceof NoraError) {
        const raced = await this.executionStore.findByRequestId?.(request.ownerId, request.requestId)
        if (raced !== undefined && raced !== null) {
          return this.replayExisting(raced, request, owned.bot.agentId)
        }
      }
      throw error
    }

    if (request.resumeFrom !== undefined) {
      if (this.planStore === undefined || this.checkpointStore === undefined) {
        throw new NoraError({
          category: 'configuration',
          message: 'resume requires durable plan and checkpoint stores',
        })
      }
      const now = this.now()
      const plan = resumePlanFor(request.resumeFrom.plan, created.executionId, now)
      await this.planStore.save(plan)
      await this.checkpointStore.saveCheckpoint({
        ...request.resumeFrom.checkpoint,
        executionId: created.executionId,
        planId: plan.id,
        updatedAt: now,
      })
    }

    const queued = await this.engine.queueExecution(created.executionId, request.ownerId)

    let userMessage: ConversationMessage
    try {
      const appended = await this.messageStore.append({
        id: this.newMessageId(),
        conversationId: conversation.id,
        ownerId: request.ownerId,
        botId: request.botId,
        role: 'user',
        content: request.message,
        executionId: created.executionId,
        dedupeKey: userMessageDedupeKey(created.executionId),
        createdAt: this.now(),
      })
      userMessage = appended.message
    } catch (error) {
      try {
        await this.engine.cancel(created.executionId, request.ownerId)
      } catch {
        // The execution may already be terminal; surface the persistence error.
      }
      throw error
    }

    this.engine.publishDomainEvent(
      'conversation.message_appended',
      { ownerId: request.ownerId, agentId: owned.bot.agentId, executionId: created.executionId },
      { conversationId: conversation.id, messageId: userMessage.id, role: 'user', sequence: userMessage.sequence },
    )

    this.startExecution(created.executionId, request.ownerId)

    return {
      conversationId: conversation.id,
      execution: queued,
      userMessage,
      replayed: false,
    }
  }

  private async replayExisting(
    existing: ExecutionRecord,
    request: SubmitMessageRequest,
    agentId: string,
  ): Promise<SubmitMessageResult> {
    if (existing.agentId !== agentId) {
      throw validationError('requestId: was already used for a different bot')
    }
    if (existing.input.message !== request.message) {
      throw validationError('requestId: was already used with a different message')
    }
    if (request.conversationId !== undefined && existing.conversationId !== request.conversationId) {
      throw validationError('requestId: was already used for a different conversation')
    }
    if (existing.conversationId === undefined) {
      throw new NoraError({
        category: 'persistence_error',
        message: `execution "${existing.executionId}" has no conversation to replay`,
      })
    }
    const userMessage = await this.messageStore.getByDedupeKey(
      existing.conversationId,
      request.ownerId,
      userMessageDedupeKey(existing.executionId),
    )
    if (userMessage === null) {
      throw new NoraError({
        category: 'persistence_error',
        message: `user message for execution "${existing.executionId}" is missing`,
      })
    }
    return {
      conversationId: existing.conversationId,
      execution: existing,
      userMessage,
      replayed: true,
    }
  }

  private startExecution(executionId: ExecutionId, ownerId: OwnerId): void {
    const run = this.engine
      .execute(executionId, ownerId)
      .then(() => undefined)
      .catch(async () => {
        const current = await this.executionStore.get(executionId, ownerId)
        if (current !== null && !isTerminalExecution(current.status)) {
          try {
            await this.engine.cancel(executionId, ownerId)
          } catch {
            // Best effort; the execution may have transitioned in the meantime.
          }
        }
      })
    this.activeRuns.set(executionId, run)
    void run.finally(() => {
      if (this.activeRuns.get(executionId) === run) this.activeRuns.delete(executionId)
    })
  }

  async waitForExecution(executionId: ExecutionId, ownerId: OwnerId, options?: WaitForExecutionOptions): Promise<ExecutionRecord> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS
    const pollMs = options?.pollMs ?? DEFAULT_POLL_MS
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const current = await this.executionStore.get(executionId, ownerId)
      if (current === null) {
        throw new NoraError({
          category: 'execution_not_found',
          message: `execution "${executionId}" does not exist for this owner`,
          executionId,
        })
      }
      if (isTerminalExecution(current.status)) return current
      if (Date.now() >= deadline) {
        throw new NoraError({
          category: 'timeout',
          message: `timed out waiting for execution "${executionId}" (status ${current.status})`,
          executionId,
        })
      }
      await delay(pollMs)
    }
  }

  async getExecutionStatus(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.requireExecution(executionId, ownerId)
    return record
  }

  async getExecutionResult(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionResultSnapshot> {
    const record = await this.requireExecution(executionId, ownerId)
    let content: string | null = null
    if (record.status === 'completed') {
      content = record.outputSummary ?? null
      if (content === null && record.conversationId !== undefined) {
        const assistant = await this.messageStore.getByDedupeKey(
          record.conversationId,
          ownerId,
          assistantMessageDedupeKey(executionId),
        )
        content = assistant?.content ?? null
      }
    }
    return {
      executionId: record.executionId,
      status: record.status,
      ...(record.conversationId !== undefined && { conversationId: record.conversationId }),
      content,
      ...(record.failure !== undefined && { failure: record.failure }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.finishedAt !== undefined && { finishedAt: record.finishedAt }),
    }
  }

  async cancelExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.requireExecution(executionId, ownerId)
    if (isTerminalExecution(record.status)) return record
    return this.engine.cancel(executionId, ownerId)
  }

  /**
   * Recovery for a restarted host (AMX-P3-001 §8): every persisted
   * non-terminal execution of the owner is interrupted (no live runtime can
   * still be driving it) and is moved to `cancelled` through the engine's
   * authoritative state machine. Terminal executions are untouched.
   */
  async recoverInterruptedExecutions(ownerId: OwnerId): Promise<readonly ExecutionRecord[]> {
    const records = await this.executionStore.listByOwner(ownerId)
    const recovered: ExecutionRecord[] = []
    for (const record of records) {
      if (isTerminalExecution(record.status)) continue
      try {
        if (record.status === 'created') {
          await this.engine.queueExecution(record.executionId, ownerId)
        }
        recovered.push(await this.engine.cancel(record.executionId, ownerId))
      } catch {
        const current = await this.executionStore.get(record.executionId, ownerId)
        if (current !== null) recovered.push(current)
      }
    }
    return recovered
  }

  private async requireExecution(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord> {
    const record = await this.executionStore.get(executionId, ownerId)
    if (record === null) {
      throw new NoraError({
        category: 'execution_not_found',
        message: `execution "${executionId}" does not exist for this owner`,
        executionId,
      })
    }
    return record
  }
}
