/**
 * Execution application composition: wires the conversation and execution
 * services over already-constructed engine + stores. Browser-safe — the
 * SQLite variant lives in infrastructure/composition.
 */

import type { NoraEngine } from '../../engine/core/engine-core.js'
import type { CheckpointStore, PlanStore } from '../../engine/contracts/intelligence-stores.js'
import type { ConversationStore, ExecutionStore, MessageStore } from '../../engine/contracts/stores.js'
import type { ConversationId, MessageId } from '../../domain/identifiers.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import { ConversationService } from '../conversations/conversation-service.js'
import { NoraExecutionService } from '../execution/nora-execution-service.js'
import { NoraExecutionApi } from '../api/nora-execution-api.js'

export interface ExecutionServicesRequest {
  readonly engine: NoraEngine
  readonly personalBots: PersonalBotService
  readonly conversationStore: ConversationStore
  readonly messageStore: MessageStore
  readonly executionStore: ExecutionStore
  readonly planStore?: PlanStore
  readonly checkpointStore?: CheckpointStore
  readonly now?: () => string
  readonly newMessageId?: () => MessageId
  readonly newConversationId?: () => ConversationId
}

export interface ComposedExecutionServices {
  readonly conversations: ConversationService
  readonly executions: NoraExecutionService
  readonly api: NoraExecutionApi
}

export function composeExecutionServices(request: ExecutionServicesRequest): ComposedExecutionServices {
  const conversations = new ConversationService({
    engine: request.engine,
    personalBots: request.personalBots,
    conversationStore: request.conversationStore,
    messageStore: request.messageStore,
    ...(request.now !== undefined && { now: request.now }),
    ...(request.newConversationId !== undefined && { newConversationId: request.newConversationId }),
  })
  const executions = new NoraExecutionService({
    engine: request.engine,
    personalBots: request.personalBots,
    conversations,
    messageStore: request.messageStore,
    executionStore: request.executionStore,
    ...(request.planStore !== undefined && { planStore: request.planStore }),
    ...(request.checkpointStore !== undefined && { checkpointStore: request.checkpointStore }),
    ...(request.now !== undefined && { now: request.now }),
    ...(request.newMessageId !== undefined && { newMessageId: request.newMessageId }),
  })
  const api = new NoraExecutionApi({ conversations, executions })
  return { conversations, executions, api }
}
