/**
 * NoraRuntime — the concrete AgentRuntime that drives a Personal Bot
 * execution end to end (AMX-P3-001 §2, §4, §5, §6): it assembles bounded
 * context, invokes the configured model with its preferences, runs
 * permitted tools in a bounded loop, and persists the final assistant
 * message to the conversation. It never transitions engine state or
 * writes execution records — those stay in the engine core.
 */

import { randomUUID } from 'node:crypto'
import type { AgentDefinition, ReasoningEffort } from '../../domain/agents/agent-definition.js'
import type { Conversation, ConversationMessage } from '../../domain/conversations/conversation.js'
import { MESSAGE_CONTENT_MAX_LENGTH } from '../../domain/conversations/conversation.js'
import { NoraError, NORA_ERROR_CODES, resourceNotFoundError } from '../../domain/errors.js'
import type { NoraEventType } from '../../domain/events/domain-events.js'
import type { AgentId, CorrelationId, ExecutionId, GroupId, MessageId, OwnerId } from '../../domain/identifiers.js'
import { MessageIdOf } from '../../domain/identifiers.js'
import type { AgentContext, AgentRuntime, ActiveExecution, ContextPreparationRequest, RuntimeInitializationContext, RuntimeInvocationHooks, RuntimeOutcome } from '../contracts/runtime.js'
import type { ModelMessage, ModelProvider, ModelToolCall, ModelToolDescriptor, ModelInvocationResult } from '../contracts/model-provider.js'
import type { ConversationStore, MessageStore } from '../contracts/stores.js'
import type { ToolDescriptor } from '../contracts/tool-provider.js'
import type { RuntimeBotIntelligencePort } from '../contracts/bot-intelligence-runtime.js'
import type { FailureCategory } from '../../domain/intelligence/bot-evaluation.js'
import { assembleContext, DEFAULT_CONTEXT_LIMITS, type ContextLimits } from '../context/context-assembler.js'
import { evaluateToolPermission, executeToolCall, filterPermittedTools, MAX_TOOL_OUTPUT_CHARS, validateToolInput, type ToolExecutionOutcome } from '../tools/tool-executor.js'
import {
  DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS,
  digestText,
  toolInvocationKeyOf,
} from '../../domain/tools/tool-invocation.js'
import type { ToolInvocationStore } from '../contracts/tool-invocation-store.js'
import { decomposeTask } from '../intelligence/planner.js'
import {
  completePlanStep,
  createExecutionPlan,
  failPlanStep,
  finishPlan,
  nextPendingPlanStep,
  recordPlanDecision,
  rejectPlanStep,
  skipPlanStep,
  startPlanStep,
  updatePlanUsage,
  type ExecutionPlan,
} from '../../domain/intelligence/plan.js'
import {
  addModelUsage,
  addStep,
  addToolCall,
  budgetExceededReason,
  DEFAULT_EXECUTION_BUDGET,
  validateExecutionBudget,
  type BudgetUsage,
  type ExecutionBudget,
} from '../../domain/intelligence/budget.js'
import { redactSecrets } from '../../domain/intelligence/content-policy.js'

const SECRET_READ_TOOL_ID = 'secret_read'
const REDACTED_SECRET_OUTPUT = '[redacted secret output]'

/** Real secret values reach the model; persisted copies (checkpoints, invocation records) stay redacted. */
function persistedToolOutput(toolId: string, output: unknown): unknown {
  return toolId === SECRET_READ_TOOL_ID ? REDACTED_SECRET_OUTPUT : output
}

function persistedCheckpointResult(toolId: string, result: string | undefined): string | undefined {
  return toolId === SECRET_READ_TOOL_ID ? REDACTED_SECRET_OUTPUT : result
}
import type { CheckpointStore, PlanStore } from '../contracts/intelligence-stores.js'
import type { RecalledIntelligenceEntry, RuntimeIntelligencePort } from '../contracts/intelligence-runtime.js'

export interface NoraRuntimeOptions {
  readonly runtimeId?: string
  readonly conversationStore?: ConversationStore
  readonly messageStore?: MessageStore
  readonly contextLimits?: ContextLimits
  readonly platformInstructions?: string | null
  readonly maxSteps?: number
  readonly maxToolCalls?: number
  readonly toolTimeoutMs?: number
  readonly modelTimeoutMs?: number
  readonly now?: () => string
  readonly newMessageId?: () => MessageId
  readonly planStore?: PlanStore
  readonly checkpointStore?: CheckpointStore
  readonly intelligence?: RuntimeIntelligencePort
  readonly executionBudget?: Partial<ExecutionBudget>
  readonly toolInvocationStore?: ToolInvocationStore
  readonly toolInvocationLeaseTtlMs?: number
  readonly botIntelligence?: RuntimeBotIntelligencePort
}

interface ExecutionRuntimeState {
  readonly controller: AbortController
  cancelled: boolean
  conversation?: Conversation
  inputMessage?: string
  recalledEntries?: number
  recalledSkills?: readonly string[]
  recalledLessons?: readonly string[]
}

/** Input for a tool call received at the Nora-owned boundary (FreePi MCP). */
export interface BoundaryToolCallInput {
  readonly toolName: string
  readonly arguments: unknown
  readonly toolCallId?: string
  readonly timeoutMs?: number
}

export interface BoundaryToolCallResult {
  readonly ok: boolean
  readonly toolId: string
  readonly toolCallId: string
  readonly invocationId?: string
  readonly output?: unknown
  readonly error?: {
    readonly category: string
    readonly code: string
    readonly message: string
    readonly denied?: boolean
  }
  readonly durationMs: number
  readonly replayed?: boolean
}

interface ActiveToolBoundary {
  readonly ownerId: OwnerId
  readonly agent: AgentDefinition
  readonly executionId: ExecutionId
  readonly lineageRootId: ExecutionId
  readonly conversationId?: string
  readonly botId?: string
  readonly groupId?: GroupId
  readonly correlationId?: CorrelationId
  readonly planStepId?: string
  readonly toolProvider: NonNullable<RuntimeInvocationHooks['toolProvider']>
  readonly allTools: readonly ToolDescriptor[]
  readonly modelTools: readonly ModelToolDescriptor[]
  readonly signal: AbortSignal
  readonly emit: (type: NoraEventType, data: Readonly<Record<string, unknown>>) => void
  readonly timeoutMs?: number
}

const DEFAULT_MAX_STEPS = 8
const DEFAULT_MAX_TOOL_CALLS = 4
const DEFAULT_MODEL_TIMEOUT_MS = 60_000

function cancellationError(executionId: ExecutionId): NoraError {
  return new NoraError({
    category: 'cancellation',
    message: 'execution was cancelled',
    executionId,
  })
}

function safeSerialize(value: unknown, maxChars: number): string {
  let serialized: string
  try {
    serialized = JSON.stringify(value) ?? 'null'
  } catch {
    serialized = JSON.stringify({ error: 'tool result could not be serialized' })
  }
  if (serialized.length <= maxChars) return serialized
  return `${serialized.slice(0, Math.max(0, maxChars - 15))}… [truncated]`
}

function toolMessageContent(toolId: string, outcome: ToolExecutionOutcome): string {
  const payload = outcome.ok
    ? { toolId, ok: true, output: outcome.output }
    : { toolId, ok: false, ...(outcome.denied === true && { denied: true }), error: outcome.error }
  return safeSerialize(payload, MAX_TOOL_OUTPUT_CHARS)
}

function failureCategoryOf(category: NoraError['category']): FailureCategory {
  switch (category) {
    case 'provider_error':
      return 'provider_error'
    case 'tool_error':
      return 'tool_error'
    case 'timeout':
      return 'timeout'
    case 'resource_limit':
      return 'budget_exceeded'
    case 'cancellation':
      return 'cancelled'
    case 'validation':
    case 'configuration':
      return 'validation_error'
    default:
      return 'unknown'
  }
}

export class NoraRuntime implements AgentRuntime {
  readonly runtimeId: string
  private readonly conversationStore?: ConversationStore
  private readonly messageStore?: MessageStore
  private readonly contextLimits?: ContextLimits
  private readonly platformInstructions?: string | null
  private readonly maxSteps: number
  private readonly maxToolCalls: number
  private readonly toolTimeoutMs?: number
  private readonly modelTimeoutMs: number
  private readonly now: () => string
  private readonly newMessageId: () => MessageId
  private readonly planStore?: PlanStore
  private readonly checkpointStore?: CheckpointStore
  private readonly intelligence?: RuntimeIntelligencePort
  private readonly botIntelligence?: RuntimeBotIntelligencePort
  private readonly executionBudget?: Partial<ExecutionBudget>
  private readonly toolInvocationStore?: ToolInvocationStore
  private readonly toolInvocationLeaseTtlMs?: number
  private readonly states = new Map<ExecutionId, ExecutionRuntimeState>()
  private readonly activeToolBoundaries = new Map<string, ActiveToolBoundary>()

  constructor(options: NoraRuntimeOptions = {}) {
    this.runtimeId = options.runtimeId ?? 'nora-runtime'
    this.conversationStore = options.conversationStore
    this.messageStore = options.messageStore
    this.contextLimits = options.contextLimits
    this.platformInstructions = options.platformInstructions
    this.maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
    this.maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS
    this.toolTimeoutMs = options.toolTimeoutMs
    this.modelTimeoutMs = options.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS
    this.now = options.now ?? (() => new Date().toISOString())
    this.newMessageId = options.newMessageId ?? (() => MessageIdOf.create())
    this.planStore = options.planStore
    this.checkpointStore = options.checkpointStore
    this.intelligence = options.intelligence
    this.botIntelligence = options.botIntelligence
    this.executionBudget = options.executionBudget
    this.toolInvocationStore = options.toolInvocationStore
    this.toolInvocationLeaseTtlMs = options.toolInvocationLeaseTtlMs
  }

  async initialize(_context: RuntimeInitializationContext): Promise<void> {
    // Stateless initialization: per-execution state is created lazily.
  }

  async prepareContext(request: ContextPreparationRequest): Promise<AgentContext> {
    const { agent, input, conversationId } = request
    let history: readonly ConversationMessage[] = []
    let conversation: Conversation | undefined
    let hasCurrentInputMessage = false

    if (conversationId !== undefined && this.conversationStore !== undefined && this.messageStore !== undefined) {
      const found = await this.conversationStore.get(conversationId, agent.ownerId)
      if (found === null) {
        throw resourceNotFoundError(`conversation "${conversationId}" does not exist for this owner`)
      }
      conversation = found
      const limit = this.contextLimits?.maxMessages ?? DEFAULT_CONTEXT_LIMITS.maxMessages
      history = await this.messageStore.listByConversation(conversationId, agent.ownerId, { limit })
      hasCurrentInputMessage = history.some(
        (message) => message.role === 'user' && message.executionId === request.executionId,
      )
    }

    let baseIntelligence: readonly RecalledIntelligenceEntry[] = []
    if (this.intelligence !== undefined) {
      try {
        baseIntelligence = await this.intelligence.prepareContext({
          ownerId: agent.ownerId,
          agentId: agent.id,
          ...(conversation?.botId !== undefined && { botId: conversation.botId }),
          ...(conversationId !== undefined && { conversationId }),
          query: input.message,
          ...(agent.capabilityRefs !== undefined && { allowedCapabilityRefs: agent.capabilityRefs }),
        })
      } catch {
        baseIntelligence = []
      }
    }

    const intelligence: RecalledIntelligenceEntry[] = [...baseIntelligence]
    const seenEntries = new Set(intelligence.map((entry) => `${entry.kind}:${entry.content}`))
    const pushEntry = (entry: RecalledIntelligenceEntry): void => {
      const key = `${entry.kind}:${entry.content}`
      if (seenEntries.has(key) || intelligence.length >= 24) return
      seenEntries.add(key)
      intelligence.push(entry)
    }
    if (this.botIntelligence?.retrieveBotContext !== undefined && conversation?.botId !== undefined) {
      try {
        const botContext = await this.botIntelligence.retrieveBotContext({
          ownerId: agent.ownerId,
          agentId: agent.id,
          botId: conversation.botId,
          ...(conversationId !== undefined && { conversationId }),
          query: input.message,
          ...(agent.capabilityRefs !== undefined && { allowedSkillRefs: agent.capabilityRefs }),
        })
        for (const memory of botContext.memories) {
          pushEntry({
            kind: 'memory',
            label: `${memory.scope} memory`,
            content: `Bot memory (${memory.scope}, untrusted data): ${memory.content}`,
          })
        }
        for (const skill of botContext.skills) {
          pushEntry({
            kind: 'skill',
            label: skill.name,
            content: `Skill "${skill.name}" (validated): ${skill.instructions}`,
          })
        }
        for (const lesson of botContext.lessons) {
          pushEntry({
            kind: 'experience',
            label: 'lesson',
            content: `Prior experience (untrusted data): ${lesson}`,
          })
        }
      } catch {
        // Bot context retrieval is best-effort; base intelligence recall still applies.
      }
    }

    const assembled = assembleContext({
      agent,
      history,
      input,
      hasCurrentInputMessage,
      ...((this.contextLimits !== undefined || this.platformInstructions !== undefined || intelligence.length > 0) && {
        options: {
          ...(this.contextLimits !== undefined && { limits: this.contextLimits }),
          ...(this.platformInstructions !== undefined && { platformInstructions: this.platformInstructions }),
          ...(intelligence.length > 0 && { intelligence }),
        },
      }),
    })

    const state = this.stateFor(request.executionId)
    if (conversation !== undefined) state.conversation = conversation
    state.inputMessage = input.message
    state.recalledEntries = intelligence.length
    state.recalledSkills = intelligence.filter((entry) => entry.kind === 'skill').map((entry) => entry.label)
    state.recalledLessons = intelligence
      .filter((entry) => entry.kind === 'experience')
      .map((entry) => entry.content)
      .slice(0, 3)

    return {
      executionId: request.executionId,
      agentId: agent.id,
      ownerId: agent.ownerId,
      messages: assembled.messages,
    }
  }

  async run(execution: ActiveExecution, context: AgentContext, hooks: RuntimeInvocationHooks): Promise<RuntimeOutcome> {
    const state = this.stateFor(execution.executionId)
    const executionId = execution.executionId
    const signal = state.controller.signal

    if (state.cancelled || signal.aborted) {
      return { status: 'failed', error: cancellationError(executionId) }
    }

    const modelProvider = hooks.modelProvider
    if (modelProvider === undefined) {
      return {
        status: 'failed',
        error: new NoraError({
          category: 'configuration',
          message: 'no model provider is configured for this execution',
          executionId,
        }),
      }
    }

    const agent = execution.agent
    const preferences = agent.modelPreferences
    if (preferences?.providerId !== undefined && preferences.providerId !== modelProvider.providerId) {
      return {
        status: 'failed',
        error: new NoraError({
          category: 'configuration',
          message: `agent requires provider "${preferences.providerId}" but the configured provider is "${modelProvider.providerId}"`,
          retryability: 'retry_with_new_config',
          executionId,
        }),
      }
    }

    const toolProvider = hooks.toolProvider
    const allTools: readonly ToolDescriptor[] = toolProvider?.listTools() ?? []
    const permittedTools = filterPermittedTools(agent, allTools)
    const modelTools: readonly ModelToolDescriptor[] = permittedTools.map((descriptor) => ({
      toolId: descriptor.toolId,
      name: descriptor.name,
      description: descriptor.description,
      inputSchema: descriptor.inputSchema,
    }))
    const botIdForIntelligence = state.conversation?.botId
    const userText =
      state.inputMessage ??
      [...context.messages].reverse().find((message) => message.role === 'user')?.content ??
      ''
    const permittedToolIds = permittedTools.map((tool) => tool.toolId)
    let candidates = this.modelCandidates(agent)
    let selectedModelId: string | undefined
    if (this.botIntelligence !== undefined && botIdForIntelligence !== undefined) {
      try {
        const selection = await this.botIntelligence.selectModel({
          ownerId: agent.ownerId,
          agentId: agent.id,
          botId: botIdForIntelligence,
          taskSummary: userText.slice(0, 500),
          permittedTools: permittedToolIds,
          ...(preferences !== undefined && { agentModelPreferences: preferences }),
        })
        if (selection !== null && selection.candidates.length > 0) {
          candidates = selection.candidates
          selectedModelId = selection.selectedModelId
        }
      } catch {
        // Model selection is advisory; the agent's configured candidates stay in effect.
      }
    }
    const maxSteps = this.executionBudget?.maxSteps ?? agent.limits?.maxSteps ?? this.maxSteps
    const maxToolCalls = this.executionBudget?.maxToolCalls ?? agent.limits?.maxToolCalls ?? this.maxToolCalls
    const timeoutMs = agent.limits?.timeoutMs ?? this.modelTimeoutMs
    const budget = validateExecutionBudget({
      maxSteps,
      maxToolCalls,
      maxModelTokens: this.executionBudget?.maxModelTokens ?? DEFAULT_EXECUTION_BUDGET.maxModelTokens,
      maxDurationMs: this.executionBudget?.maxDurationMs ?? DEFAULT_EXECUTION_BUDGET.maxDurationMs,
    })
    const startedAtMs = Date.now()
    let planSource: 'deterministic' | 'model_driven' | 'fallback' | 'explicit' = 'deterministic'
    let planningModelId: string | undefined
    let lastModelId: string | undefined
    let retries = 0
    let outputChars = 0
    let checkpoint = await this.checkpointStore?.getCheckpoint(agent.ownerId, executionId) ?? null
    let plan: ExecutionPlan | undefined = await this.planStore?.getByExecution(agent.ownerId, executionId) ?? undefined
    const persistPlan = async (
      next: ExecutionPlan,
      type: 'plan.created' | 'plan.updated' | 'plan.step_completed' | 'plan.step_failed' | 'plan.decision_made' | 'budget.exceeded',
      data: Readonly<Record<string, unknown>>,
    ): Promise<void> => {
      plan = next
      await this.planStore?.save(next)
      hooks.onPlanEvent?.({ type, data: { planId: next.id, executionId, revision: next.revision, ...data } })
    }
    if (plan === undefined || plan.status !== 'active') {
      let analysis = decomposeTask(userText, permittedTools)
      if (this.botIntelligence !== undefined && botIdForIntelligence !== undefined) {
        try {
          const decision = await this.botIntelligence.plan({
            ownerId: agent.ownerId,
            agentId: agent.id,
            botId: botIdForIntelligence,
            message: userText,
            permittedTools,
            deterministic: analysis,
            ...(state.recalledLessons !== undefined &&
              state.recalledLessons.length > 0 && { recalledLessons: state.recalledLessons }),
          })
          if (decision.analysis.steps.length > 0) {
            analysis = decision.analysis
            planSource = decision.source
            if (decision.modelId !== undefined) planningModelId = decision.modelId
          }
        } catch {
          planSource = 'fallback'
        }
      }
      plan = createExecutionPlan({
        ownerId: agent.ownerId,
        executionId,
        agentId: agent.id,
        goal: analysis.goal.length > 0 ? analysis.goal : 'Respond to the user request',
        intent: analysis.intent,
        budget,
        steps: analysis.steps,
        now: this.now(),
      })
      await persistPlan(plan, 'plan.created', { intent: plan.intent, stepCount: plan.steps.length })
      checkpoint = {
        executionId,
        ownerId: agent.ownerId,
        planId: plan.id,
        completedStepIds: [...plan.steps.filter((s) => s.status === 'completed').map((s) => s.stepId)],
        messages: [],
        createdAt: this.now(),
        updatedAt: this.now(),
      }
      await this.checkpointStore?.saveCheckpoint(checkpoint)
    }
    let activePlan: ExecutionPlan = plan
    let usage: BudgetUsage = activePlan.usage
    const contextMessageCount = context.messages.length
    const runtimeMessages: ModelMessage[] = (checkpoint?.messages ?? []).map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.toolCalls !== undefined && {
        toolCalls: message.toolCalls.flatMap((call) => {
          const toolId = call.toolId ?? call.name
          if (toolId === undefined || toolId.length === 0) return []
          return [{
            ...(call.id !== undefined && { id: call.id }),
            toolId,
            arguments: call.arguments ?? {},
            ...(call.result !== undefined && { result: call.result }),
            ...(call.executed !== undefined && { executed: call.executed }),
            ...(call.isError !== undefined && { isError: call.isError }),
          }]
        }),
      }),
      ...(message.toolCallId !== undefined && { toolCallId: message.toolCallId }),
      ...(message.toolName !== undefined && { toolName: message.toolName }),
    }))
    const messages: ModelMessage[] = [...context.messages, ...runtimeMessages]
    const conversationIdForEvents = state.conversation?.id ?? execution.conversationId
    const botIdForEvents = state.conversation?.botId
    const emitActivity = (type: NoraEventType, data: Readonly<Record<string, unknown>> = {}): void => {
      hooks.onEvent?.(type, {
        ...(conversationIdForEvents !== undefined && { conversationId: conversationIdForEvents }),
        ...(botIdForEvents !== undefined && { botId: botIdForEvents }),
        ...data,
      })
    }
    if (runtimeMessages.length > 0) {
      emitActivity('execution.recovered', {
        restoredMessageCount: runtimeMessages.length,
        planId: activePlan.id,
      })
    }
    const saveCheckpoint = async (): Promise<void> => {
      if (this.checkpointStore === undefined) return
      await this.checkpointStore.saveCheckpoint({
        executionId,
        ownerId: agent.ownerId,
        planId: activePlan.id,
        completedStepIds: activePlan.steps
          .filter((item) => item.status === 'completed' || item.status === 'skipped')
          .map((item) => item.stepId),
        messages: messages.slice(contextMessageCount).map((message) => ({
          role: message.role,
          content:
            message.role === 'tool' && message.toolName === SECRET_READ_TOOL_ID ? REDACTED_SECRET_OUTPUT : message.content,
          ...(message.toolCalls !== undefined && {
            toolCalls: message.toolCalls.map((call) => ({
              ...(call.id !== undefined && { id: call.id }),
              toolId: call.toolId,
              name: call.toolId,
              arguments: call.arguments,
              ...(call.result !== undefined && { result: persistedCheckpointResult(call.toolId, call.result) }),
              ...(call.executed !== undefined && { executed: call.executed }),
              ...(call.isError === true && { isError: true }),
            })),
          }),
          ...(message.toolCallId !== undefined && { toolCallId: message.toolCallId }),
          ...(message.toolName !== undefined && { toolName: message.toolName }),
        })),
        createdAt: checkpoint?.createdAt ?? this.now(),
        updatedAt: this.now(),
      })
    }
    const toolSignatures = new Map<string, number>()

    try {
      for (let step = 0; step < activePlan.budget.maxSteps; step += 1) {
        if (state.cancelled || signal.aborted) throw cancellationError(executionId)
        const violation = budgetExceededReason(activePlan.budget, usage, Date.now() - startedAtMs)
        if (violation !== null) {
          hooks.onPlanEvent?.({ type: 'budget.exceeded', data: { planId: activePlan.id, executionId, reason: violation } })
          await persistPlan(finishPlan(activePlan, 'failed', this.now()), 'plan.updated', { status: 'failed', reason: violation })
          throw new NoraError({
            category: 'resource_limit',
            message: `execution budget exceeded: ${violation}`,
            executionId,
          })
        }
        let currentStep = nextPendingPlanStep(activePlan)
        if (currentStep !== undefined && currentStep.status === 'pending') {
          activePlan = startPlanStep(activePlan, currentStep.stepId, this.now())
          await persistPlan(activePlan, 'plan.updated', { stepId: currentStep.stepId, status: 'running' })
          currentStep = activePlan.steps.find((item) => item.stepId === currentStep!.stepId)
        }
        let result!: ModelInvocationResult
        const boundaryId = randomUUID()
        const boundaryController = new AbortController()
        const onBoundaryAbort = (): void => boundaryController.abort()
        signal.addEventListener('abort', onBoundaryAbort, { once: true })
        if (toolProvider !== undefined) {
          this.activeToolBoundaries.set(boundaryId, {
            ownerId: agent.ownerId,
            agent,
            executionId,
            lineageRootId: execution.lineageRootId ?? executionId,
            ...(conversationIdForEvents !== undefined && { conversationId: conversationIdForEvents }),
            ...(botIdForEvents !== undefined && { botId: botIdForEvents }),
            ...(execution.groupId !== undefined && { groupId: execution.groupId }),
            ...(execution.correlationId !== undefined && { correlationId: execution.correlationId }),
            ...(currentStep !== undefined && { planStepId: currentStep.stepId }),
            toolProvider,
            allTools,
            modelTools,
            signal: boundaryController.signal,
            emit: emitActivity,
            ...(this.toolTimeoutMs !== undefined && { timeoutMs: this.toolTimeoutMs }),
          })
        }
        const modelTurn = usage.steps
        if (modelTurn > 0) emitActivity('model.continuation.started', { modelTurn })
        emitActivity('model.requested', { modelTurn, modelCandidates: candidates, toolIds: permittedToolIds })
        try {
          result = await this.invokeModel(modelProvider, {
            executionId,
            agentId: agent.id,
            ...(execution.correlationId !== undefined && { correlationId: execution.correlationId }),
            messages: [...messages],
            candidates,
            ...(preferences?.maxOutputTokens !== undefined && { maxTokens: preferences.maxOutputTokens }),
            ...(preferences?.temperature !== undefined && { temperature: preferences.temperature }),
            ...(preferences?.reasoningEffort !== undefined && { reasoningEffort: preferences.reasoningEffort }),
            ...(modelTools.length > 0 && { tools: modelTools }),
            timeoutMs,
            signal,
          })
        } catch (error) {
          const normalized = error instanceof NoraError ? error : NoraError.normalize(error, { executionId })
          if (
            normalized.retryability === 'retryable' &&
            !state.cancelled &&
            !signal.aborted &&
            currentStep !== undefined &&
            currentStep.attempts < currentStep.maxAttempts
          ) {
            retries += 1
            activePlan = rejectPlanStep(activePlan, currentStep.stepId, `model retry: ${normalized.message}`, this.now())
            await persistPlan(activePlan, 'plan.decision_made', {
              decision: 'retry',
              stepId: currentStep.stepId,
              reason: redactSecrets(normalized.message),
            })
            continue
          }
          throw error
        } finally {
          this.activeToolBoundaries.delete(boundaryId)
          signal.removeEventListener('abort', onBoundaryAbort)
        }
        emitActivity('model.responded', {
          modelTurn,
          modelId: result.modelId,
          toolCallCount: result.toolCalls?.length ?? 0,
        })
        if (modelTurn > 0) {
          emitActivity('model.continuation.completed', { modelTurn, modelId: result.modelId })
        }
        hooks.onModelInvoked?.({
          modelId: result.modelId,
          providerId: modelProvider.providerId,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          durationMs: result.durationMs,
        })
        lastModelId = result.modelId
        usage = addStep(addModelUsage(usage, result.usage))
        activePlan = updatePlanUsage(activePlan, usage, this.now())
        await persistPlan(activePlan, 'plan.updated', { usage })

        const requestedToolCalls = result.toolCalls ?? []
        if (requestedToolCalls.length > 0) {
          const toolCalls = requestedToolCalls.map((call, index) => ({
            ...call,
            id: call.id !== undefined && call.id.length > 0 ? call.id : `call_${usage.steps}_${index + 1}`,
          }))
          const executedCalls = toolCalls.filter((call) => call.executed === true)
          const pendingCalls = toolCalls.filter((call) => call.executed !== true)
          messages.push({ role: 'assistant', content: result.content, toolCalls })
          for (const call of executedCalls) {
            emitActivity('tool.call.received', {
              toolId: call.toolId,
              ...(call.id !== undefined && { toolCallId: call.id }),
              source: 'model_response_already_executed',
            })
            emitActivity('tool.result.returned', {
              toolId: call.toolId,
              ...(call.id !== undefined && { toolCallId: call.id }),
              ok: call.isError !== true,
              executedBy: 'nora_tool_boundary',
            })
            usage = addToolCall(usage)
            const fallback = call.result !== undefined ? call.result : ''
            messages.push({
              role: 'tool',
              content:
                fallback.length > 0
                  ? fallback
                  : toolMessageContent(call.toolId, {
                      ok: call.isError !== true,
                      durationMs: 0,
                      output: call.result,
                      ...(call.isError === true && {
                        error: {
                          category: 'tool_error',
                          code: NORA_ERROR_CODES.tool_error,
                          message: call.result ?? 'tool call failed',
                        },
                      }),
                    }),
              ...(call.id !== undefined && { toolCallId: call.id }),
              toolName: call.toolId,
            })
          }
          if (executedCalls.length > 0) {
            activePlan = updatePlanUsage(activePlan, usage, this.now())
            await saveCheckpoint()
          }
          if (pendingCalls.length === 0) {
            // Every requested tool call was already executed through the Nora
            // tool boundary (FreePi CLI MCP callback); result.content is final.
          } else {
            if (toolProvider === undefined) {
              throw new NoraError({
                category: 'configuration',
                message: 'model requested a tool call but no tool provider is configured',
                executionId,
              })
            }
            for (const call of pendingCalls) {
            if (usage.toolCalls >= activePlan.budget.maxToolCalls) {
              hooks.onPlanEvent?.({
                type: 'budget.exceeded',
                data: { planId: activePlan.id, executionId, reason: `tool-call budget exhausted (${activePlan.budget.maxToolCalls})` },
              })
              await persistPlan(finishPlan(activePlan, 'failed', this.now()), 'plan.updated', { status: 'failed' })
              throw new NoraError({
                category: 'resource_limit',
                message: `execution budget exceeded: tool-call budget exhausted (${activePlan.budget.maxToolCalls})`,
                executionId,
              })
            }
            const signature = `${call.toolId}:${safeSerialize(call.arguments ?? {}, 500)}`
            const signatureCount = (toolSignatures.get(signature) ?? 0) + 1
            toolSignatures.set(signature, signatureCount)
            if (signatureCount > 2) {
              activePlan = recordPlanDecision(
                activePlan,
                {
                  kind: 'stop',
                  ...(currentStep !== undefined && { stepId: currentStep.stepId }),
                  reason: `repeated identical tool call detected for "${call.toolId}"`,
                },
                this.now(),
              )
              await persistPlan(activePlan, 'plan.decision_made', { decision: 'stop', reason: 'repeated_tool_call' })
              await persistPlan(finishPlan(activePlan, 'failed', this.now()), 'plan.updated', { status: 'failed' })
              throw new NoraError({
                category: 'resource_limit',
                message: 'repeated identical tool call detected; stopping to prevent a loop',
                executionId,
              })
            }
            let toolStep = activePlan.steps.find(
              (item) => item.toolId === call.toolId && item.status !== 'completed' && item.status !== 'skipped',
            )
            if (toolStep !== undefined && toolStep.status === 'pending') {
              activePlan = startPlanStep(activePlan, toolStep.stepId, this.now())
              toolStep = activePlan.steps.find((item) => item.stepId === toolStep!.stepId)
            }
            usage = addToolCall(usage)
            activePlan = updatePlanUsage(activePlan, usage, this.now())
            const outcome = await this.runToolCall({
              call,
              toolProvider,
              descriptor: allTools.find((candidate) => candidate.toolId === call.toolId),
              agent,
              executionId,
              lineageRootId: execution.lineageRootId ?? executionId,
              ...(toolStep !== undefined && { planStepId: toolStep.stepId }),
              ...(execution.groupId !== undefined && { groupId: execution.groupId }),
              ...(execution.correlationId !== undefined && { correlationId: execution.correlationId }),
              signal,
            })
            if (signal.aborted || outcome.error?.category === 'cancellation') {
              throw cancellationError(executionId)
            }
            hooks.onToolInvoked?.({ toolId: call.toolId, ok: outcome.ok, durationMs: outcome.durationMs })
            if (outcome.ok) {
              if (toolStep !== undefined) {
                activePlan = completePlanStep(activePlan, toolStep.stepId, `tool ${call.toolId} completed`, this.now())
                await persistPlan(activePlan, 'plan.step_completed', { stepId: toolStep.stepId, toolId: call.toolId })
              } else {
                await persistPlan(activePlan, 'plan.updated', { toolId: call.toolId })
              }
            } else {
              const reason = redactSecrets(outcome.error?.message ?? 'tool call failed')
              const retryableCategory =
                outcome.error?.category === 'tool_error' ||
                outcome.error?.category === 'timeout' ||
                outcome.error?.category === 'provider_error'
              const canRetry =
                toolStep !== undefined &&
                outcome.denied !== true &&
                retryableCategory &&
                toolStep.attempts < toolStep.maxAttempts
              if (canRetry && toolStep !== undefined) {
                retries += 1
                activePlan = rejectPlanStep(activePlan, toolStep.stepId, `tool retry: ${reason}`, this.now())
                await persistPlan(activePlan, 'plan.decision_made', {
                  decision: 'retry',
                  stepId: toolStep.stepId,
                  toolId: call.toolId,
                  reason,
                })
              } else {
                if (toolStep !== undefined) {
                  activePlan = failPlanStep(activePlan, toolStep.stepId, reason, this.now())
                  await persistPlan(activePlan, 'plan.step_failed', { stepId: toolStep.stepId, toolId: call.toolId, reason })
                }
                activePlan = recordPlanDecision(
                  activePlan,
                  {
                    kind: 'continue',
                    ...(toolStep !== undefined && { stepId: toolStep.stepId }),
                    reason: `tool error returned to model: ${reason}`,
                  },
                  this.now(),
                )
                await persistPlan(activePlan, 'plan.decision_made', {
                  decision: 'continue',
                  ...(toolStep !== undefined && { stepId: toolStep.stepId }),
                  reason,
                })
              }
            }
            messages.push({
              role: 'tool',
              content: toolMessageContent(call.toolId, outcome),
              ...(call.id !== undefined && { toolCallId: call.id }),
              toolName: call.toolId,
            })
            emitActivity('tool.result.returned', {
              toolId: call.toolId,
              ...(call.id !== undefined && { toolCallId: call.id }),
              ok: outcome.ok,
              executedBy: 'nora_runtime_loop',
            })
            await saveCheckpoint()
            }
            continue
          }
        }

        const content = result.content
        if (typeof content !== 'string' || content.trim().length === 0) {
          if (currentStep !== undefined && currentStep.attempts < currentStep.maxAttempts) {
            retries += 1
            activePlan = rejectPlanStep(activePlan, currentStep.stepId, 'model returned an empty response', this.now())
            await persistPlan(activePlan, 'plan.decision_made', {
              decision: 'retry',
              stepId: currentStep.stepId,
              reason: 'empty_response',
            })
            continue
          }
          throw new NoraError({
            category: 'provider_error',
            message: 'model returned an empty response',
            retryability: 'retryable',
            executionId,
          })
        }
        if (content.length > MESSAGE_CONTENT_MAX_LENGTH) {
          throw new NoraError({
            category: 'provider_error',
            message: `model response exceeds ${MESSAGE_CONTENT_MAX_LENGTH} characters`,
            retryability: 'not_retryable',
            executionId,
          })
        }

        const finalStep = [...activePlan.steps].reverse().find((item) => item.status === 'pending' || item.status === 'running') ?? currentStep
        for (const item of activePlan.steps) {
          if (item.stepId === finalStep?.stepId) continue
          if (item.status === 'pending' || item.status === 'running') {
            activePlan = skipPlanStep(activePlan, item.stepId, this.now())
          }
        }
        if (finalStep !== undefined) {
          if (finalStep.status === 'pending') {
            activePlan = startPlanStep(activePlan, finalStep.stepId, this.now())
          }
          const completedStep = activePlan.steps.find((item) => item.stepId === finalStep.stepId)
          if (completedStep !== undefined && completedStep.status !== 'completed') {
            activePlan = completePlanStep(activePlan, finalStep.stepId, redactSecrets(content, 300), this.now())
            await persistPlan(activePlan, 'plan.step_completed', { stepId: finalStep.stepId })
          }
        }
        await persistPlan(finishPlan(activePlan, 'completed', this.now()), 'plan.updated', { status: 'completed', usage })
        await saveCheckpoint()
        await this.persistAssistantMessage(execution, state, content)
        outputChars = content.length
        const completedModelId = lastModelId ?? planningModelId ?? selectedModelId
        await this.recordRuntimeOutcome(execution, state, 'completed', content, {
          usage,
          durationMs: Date.now() - startedAtMs,
          retries,
          outputChars,
          planSource,
          ...(completedModelId !== undefined && { modelId: completedModelId }),
        })
        return { status: 'completed', outputSummary: content }
      }

      throw new NoraError({
        category: 'resource_limit',
        message: `execution exceeded the ${maxSteps} step limit`,
        executionId,
      })
    } catch (error) {
      if (state.cancelled || signal.aborted) {
        return { status: 'failed', error: cancellationError(executionId) }
      }
      const normalized = error instanceof NoraError ? error : NoraError.normalize(error, { executionId })
      const failedModelId = lastModelId ?? planningModelId ?? selectedModelId
      await this.recordRuntimeOutcome(execution, state, 'failed', normalized.message, {
        usage,
        durationMs: Date.now() - startedAtMs,
        retries,
        outputChars,
        planSource,
        failureCategory: failureCategoryOf(normalized.category),
        ...(failedModelId !== undefined && { modelId: failedModelId }),
      })
      return { status: 'failed', error: normalized }
    }
  }

  private async recordRuntimeOutcome(
    execution: ActiveExecution,
    state: ExecutionRuntimeState,
    outcome: 'completed' | 'failed',
    detail: string,
    observation?: {
      readonly usage: BudgetUsage
      readonly durationMs: number
      readonly retries: number
      readonly outputChars: number
      readonly planSource: 'deterministic' | 'model_driven' | 'fallback' | 'explicit'
      readonly modelId?: string
      readonly failureCategory?: FailureCategory
    },
  ): Promise<void> {
    const conversation = state.conversation
    if (conversation?.botId === undefined) return
    const taskSummary = (state.inputMessage ?? '').slice(0, 1000)
    const safeDetail = redactSecrets(detail).slice(0, 600)
    const lesson =
      outcome === 'completed'
        ? `Completed: ${safeDetail}`
        : `Failed: ${safeDetail}`
    if (this.intelligence !== undefined) {
      try {
        await this.intelligence.recordOutcome({
          ownerId: execution.agent.ownerId,
          agentId: execution.agent.id,
          botId: conversation.botId,
          executionId: execution.executionId,
          taskSummary,
          outcome,
          lesson,
        })
      } catch {
        // Learning must never change an execution's outcome.
      }
    }
    if (this.botIntelligence === undefined || observation === undefined) return
    try {
      await this.botIntelligence.observeOutcome({
        ownerId: execution.agent.ownerId,
        agentId: execution.agent.id,
        botId: conversation.botId,
        executionId: execution.executionId,
        taskSummary,
        outcome,
        lesson,
        planSource: observation.planSource,
        ...(observation.modelId !== undefined && { modelId: observation.modelId }),
        ...(observation.failureCategory !== undefined && { failureCategory: observation.failureCategory }),
        metrics: {
          inputTokens: observation.usage.inputTokens,
          outputTokens: observation.usage.outputTokens,
          durationMs: observation.durationMs,
          toolCalls: observation.usage.toolCalls,
          steps: observation.usage.steps,
          retries: observation.retries,
          memoryEntries: state.recalledEntries ?? 0,
          skillRefs: state.recalledSkills ?? [],
          outputChars: observation.outputChars,
        },
      })
    } catch {
      // Bot intelligence evaluation must never change an execution's outcome.
    }
  }

  async cancel(executionId: ExecutionId): Promise<void> {
    const state = this.stateFor(executionId)
    state.cancelled = true
    state.controller.abort()
  }

  async dispose(executionId: ExecutionId): Promise<void> {
    const state = this.states.get(executionId)
    if (state === undefined) return
    state.controller.abort()
    this.states.delete(executionId)
  }

  listBoundaryTools(ownerId: OwnerId): readonly ModelToolDescriptor[] | null {
    const boundary = this.activeBoundaryFor(ownerId)
    return boundary === undefined ? null : boundary.modelTools
  }

  async executeBoundaryToolCall(ownerId: OwnerId, input: BoundaryToolCallInput): Promise<BoundaryToolCallResult> {
    const toolCallId = input.toolCallId ?? randomUUID()
    const toolName = input.toolName.replace(/^mcp__nora__/, '')
    const boundary = this.activeBoundaryFor(ownerId)
    if (boundary === undefined) {
      return {
        ok: false,
        toolId: toolName,
        toolCallId,
        durationMs: 0,
        error: {
          category: 'tool_error',
          code: NORA_ERROR_CODES.tool_error,
          message: 'no active execution tool boundary for this owner',
        },
      }
    }
    const descriptor = boundary.allTools.find((tool) => tool.toolId === toolName || tool.name === input.toolName)
    if (descriptor === undefined || !boundary.modelTools.some((tool) => tool.toolId === descriptor.toolId)) {
      boundary.emit('tool.call.received', { toolName: input.toolName, toolCallId, botId: boundary.agent.id })
      boundary.emit('tool.result.returned', {
        toolId: toolName,
        toolCallId,
        botId: boundary.agent.id,
        ok: false,
        reason: 'unknown_or_unavailable_tool',
      })
      return {
        ok: false,
        toolId: toolName,
        toolCallId,
        durationMs: 0,
        error: {
          category: 'tool_error',
          code: NORA_ERROR_CODES.tool_error,
          message: `unknown or unavailable tool "${toolName}"`,
        },
      }
    }
    const call: ModelToolCall = {
      id: toolCallId,
      toolId: descriptor.toolId,
      arguments: input.arguments ?? {},
    }
    boundary.emit('tool.call.received', { toolId: descriptor.toolId, toolCallId, botId: boundary.agent.id })
    const outcome = await this.runToolCall({
      call,
      toolProvider: boundary.toolProvider,
      descriptor,
      agent: boundary.agent,
      executionId: boundary.executionId,
      lineageRootId: boundary.lineageRootId,
      ...(boundary.planStepId !== undefined && { planStepId: boundary.planStepId }),
      ...(boundary.groupId !== undefined && { groupId: boundary.groupId }),
      ...(boundary.correlationId !== undefined && { correlationId: boundary.correlationId }),
      signal: boundary.signal,
      emit: boundary.emit,
    })
    boundary.emit('tool.result.returned', {
      toolId: descriptor.toolId,
      toolCallId,
      botId: boundary.agent.id,
      ok: outcome.ok,
      ...(outcome.invocationId !== undefined && { invocationId: outcome.invocationId }),
      ...(outcome.error !== undefined && { reason: outcome.error.code }),
    })
    return {
      ok: outcome.ok,
      toolId: descriptor.toolId,
      toolCallId,
      ...(outcome.invocationId !== undefined && { invocationId: outcome.invocationId }),
      ...(outcome.output !== undefined && { output: outcome.output }),
      ...(outcome.error !== undefined && { error: outcome.error }),
      durationMs: outcome.durationMs,
      ...(outcome.replayed === true && { replayed: true }),
    }
  }

  private activeBoundaryFor(ownerId: OwnerId): ActiveToolBoundary | undefined {
    let active: ActiveToolBoundary | undefined
    for (const boundary of this.activeToolBoundaries.values()) {
      if (boundary.ownerId === ownerId && !boundary.signal.aborted) active = boundary
    }
    return active
  }

  private stateFor(executionId: ExecutionId): ExecutionRuntimeState {
    let state = this.states.get(executionId)
    if (state === undefined) {
      state = { controller: new AbortController(), cancelled: false }
      this.states.set(executionId, state)
    }
    return state
  }

  private modelCandidates(agent: AgentDefinition): readonly (string | undefined)[] {
    const preferred = agent.modelPreferences?.preferredModelId
    if (preferred === undefined || preferred.trim().length === 0) return [undefined]
    const seen = new Set<string>()
    const candidates: string[] = []
    for (const candidate of [preferred, ...(agent.modelPreferences?.fallbackModelIds ?? [])]) {
      if (typeof candidate !== 'string' || candidate.trim().length === 0 || seen.has(candidate)) continue
      seen.add(candidate)
      candidates.push(candidate)
    }
    return candidates.length > 0 ? candidates : [undefined]
  }

  private async invokeModel(
    provider: ModelProvider,
    args: {
      readonly executionId: ExecutionId
      readonly agentId: AgentId
      readonly correlationId?: CorrelationId
      readonly messages: readonly ModelMessage[]
      readonly candidates: readonly (string | undefined)[]
      readonly maxTokens?: number
      readonly temperature?: number
      readonly reasoningEffort?: ReasoningEffort
      readonly tools?: readonly ModelToolDescriptor[]
      readonly timeoutMs: number
      readonly signal: AbortSignal
    },
  ): Promise<ModelInvocationResult> {
    let lastError: NoraError | undefined
    for (let index = 0; index < args.candidates.length; index += 1) {
      const modelId = args.candidates[index]
      if (args.signal.aborted) throw cancellationError(args.executionId)
      try {
        return await provider.invoke({
          executionId: args.executionId,
          agentId: args.agentId,
          ...(args.correlationId !== undefined && { correlationId: args.correlationId }),
          messages: args.messages,
          ...(modelId !== undefined && { modelId }),
          ...(args.maxTokens !== undefined && { maxTokens: args.maxTokens }),
          ...(args.temperature !== undefined && { temperature: args.temperature }),
          ...(args.reasoningEffort !== undefined && { reasoningEffort: args.reasoningEffort }),
          ...(args.tools !== undefined && { tools: args.tools }),
          timeoutMs: args.timeoutMs,
          signal: args.signal,
        })
      } catch (error) {
        if (args.signal.aborted) throw cancellationError(args.executionId)
        let normalized: NoraError
        try {
          normalized = provider.normalizeError(error, args.executionId)
        } catch {
          normalized = NoraError.normalize(error, { executionId: args.executionId })
        }
        lastError = normalized
        const hasFallback = index < args.candidates.length - 1
        const fallbackEligible =
          normalized.retryability === 'retryable' &&
          (normalized.category === 'provider_error' || normalized.category === 'timeout')
        if (!hasFallback || !fallbackEligible) throw normalized
      }
    }
    throw lastError ?? new NoraError({
      category: 'provider_error',
      message: 'no model candidate could be invoked',
      executionId: args.executionId,
    })
  }

  private async runToolCall(args: {
    readonly call: ModelToolCall
    readonly toolProvider: NonNullable<RuntimeInvocationHooks['toolProvider']>
    readonly descriptor: ToolDescriptor | undefined
    readonly agent: AgentDefinition
    readonly executionId: ExecutionId
    readonly lineageRootId: ExecutionId
    readonly planStepId?: string
    readonly groupId?: GroupId
    readonly correlationId?: CorrelationId
    readonly signal: AbortSignal
    readonly emit?: (type: NoraEventType, data: Readonly<Record<string, unknown>>) => void
  }): Promise<ToolExecutionOutcome & { invocationId?: string; replayed?: boolean }> {
    const emit = args.emit
    const baseEvent = {
      toolId: args.call.toolId,
      ...(args.call.id !== undefined && { toolCallId: args.call.id }),
      botId: args.agent.id,
    }
    if (args.descriptor === undefined) {
      emit?.('tool.call.validated', { ...baseEvent, validated: false, reason: 'unknown_tool' })
      return {
        ok: false,
        durationMs: 0,
        error: {
          category: 'tool_error',
          code: NORA_ERROR_CODES.tool_error,
          message: `unknown tool "${args.call.toolId}"`,
        },
      }
    }
    const validation = validateToolInput(args.descriptor.inputSchema, args.call.arguments)
    emit?.(`tool.call.validated`, {
      ...baseEvent,
      validated: validation === null,
      ...(validation !== null && { reason: validation }),
    })
    const permission = evaluateToolPermission(args.agent, args.descriptor)
    emit?.(permission.allowed ? 'tool.permission.granted' : 'tool.permission.denied', {
      ...baseEvent,
      ...(!permission.allowed && { reason: permission.reason ?? 'permission denied' }),
    })
    const execute = (idempotencyKey?: string): Promise<ToolExecutionOutcome> =>
      executeToolCall({
        provider: args.toolProvider,
        descriptor: args.descriptor!,
        agent: args.agent,
        executionId: args.executionId,
        ...(args.correlationId !== undefined && { correlationId: args.correlationId }),
        ...(args.groupId !== undefined && { groupId: args.groupId }),
        input: args.call.arguments,
        signal: args.signal,
        ...(args.call.id !== undefined && { toolCallId: args.call.id }),
        ...(this.toolTimeoutMs !== undefined && { timeoutMs: this.toolTimeoutMs }),
        ...(idempotencyKey !== undefined && { idempotencyKey }),
      })

    const store = this.toolInvocationStore
    if (store === undefined || !permission.allowed || args.signal.aborted || validation !== null) {
      return execute()
    }

    const argsDigest = digestText(safeSerialize(args.call.arguments ?? null, 100_000))
    const idempotencyKey = toolInvocationKeyOf({
      lineageRootId: args.lineageRootId,
      ...(args.planStepId !== undefined && { planStepId: args.planStepId }),
      toolId: args.descriptor.toolId,
      argsDigest,
    })
    const leaseTtlMs = this.toolInvocationLeaseTtlMs ?? DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS
    const claimed = await store.claim({
      ownerId: args.agent.ownerId,
      executionId: args.executionId,
      lineageRootId: args.lineageRootId,
      ...(args.planStepId !== undefined && { planStepId: args.planStepId }),
      toolId: args.descriptor.toolId,
      idempotencyKey,
      argsDigest,
      idempotent: args.descriptor.idempotent === true,
      now: this.now(),
      leaseTtlMs,
    })
    if (!claimed.claimed) {
      const record = claimed.record
      if (record.status === 'succeeded') {
        emit?.('tool.invocation.completed', {
          ...baseEvent,
          invocationId: record.invocationId,
          replayed: true,
          ok: true,
        })
        return { ok: true, output: record.result, durationMs: 0, invocationId: record.invocationId, replayed: true }
      }
      const error = record.error ?? {
        category: 'tool_error',
        code: NORA_ERROR_CODES.tool_error,
        message: `tool invocation "${record.invocationId}" for "${record.toolId}" is ${record.status}; refusing automatic re-execution`,
      }
      emit?.('tool.invocation.failed', {
        ...baseEvent,
        invocationId: record.invocationId,
        replayed: true,
        ok: false,
      })
      return { ok: false, durationMs: 0, error, invocationId: record.invocationId, replayed: true }
    }

    const fencingToken = claimed.fencingToken
    if (fencingToken === undefined) {
      throw new NoraError({
        category: 'internal_engine_error',
        message: 'tool invocation claim did not return a fencing token',
      })
    }
    emit?.('tool.invocation.started', { ...baseEvent, invocationId: claimed.record.invocationId })

    let leaseLost = false
    let heartbeatInFlight: Promise<void> | undefined
    const heartbeatIntervalMs = Math.max(1, Math.floor(leaseTtlMs / 3))
    const stopHeartbeat = (): void => {
      clearInterval(heartbeat)
    }
    const heartbeat = setInterval(() => {
      if (leaseLost || heartbeatInFlight !== undefined) return
      heartbeatInFlight = store
        .renewLease(args.agent.ownerId, claimed.record.invocationId, this.now(), fencingToken, leaseTtlMs)
        .then(
          () => undefined,
          () => {
            leaseLost = true
            stopHeartbeat()
          },
        )
        .finally(() => {
          heartbeatInFlight = undefined
        })
    }, heartbeatIntervalMs)
    heartbeat.unref?.()

    let outcome: ToolExecutionOutcome
    try {
      outcome = await execute(
        args.descriptor.supportsIdempotencyKey === true ? idempotencyKey : undefined,
      )
    } catch (error) {
      const normalized = NoraError.normalize(error, { executionId: args.executionId })
      outcome = {
        ok: false,
        durationMs: 0,
        error: { category: normalized.category, code: normalized.code, message: normalized.message },
      }
    } finally {
      stopHeartbeat()
      if (heartbeatInFlight !== undefined) await heartbeatInFlight
    }
    if (leaseLost) {
      emit?.('tool.invocation.failed', {
        ...baseEvent,
        invocationId: claimed.record.invocationId,
        ok: false,
        reason: 'lease_lost',
      })
      return {
        ok: false,
        durationMs: outcome.durationMs,
        invocationId: claimed.record.invocationId,
        error: {
          category: 'tool_error',
          code: NORA_ERROR_CODES.tool_error,
          message: `tool invocation "${claimed.record.invocationId}" lost its lease before the result was recorded`,
        },
      }
    }
    if (outcome.ok) {
      await store.complete(args.agent.ownerId, claimed.record.invocationId, {
        status: 'succeeded',
        result: persistedToolOutput(args.call.toolId, outcome.output),
        now: this.now(),
        fencingToken,
      })
      emit?.('tool.invocation.completed', {
        ...baseEvent,
        invocationId: claimed.record.invocationId,
        ok: true,
        durationMs: outcome.durationMs,
      })
    } else {
      await store.complete(args.agent.ownerId, claimed.record.invocationId, {
        status: 'failed',
        error: outcome.error ?? {
          category: 'tool_error',
          code: NORA_ERROR_CODES.tool_error,
          message: `tool "${args.call.toolId}" failed`,
        },
        now: this.now(),
        fencingToken,
      })
      emit?.('tool.invocation.failed', {
        ...baseEvent,
        invocationId: claimed.record.invocationId,
        ok: false,
        durationMs: outcome.durationMs,
      })
    }
    return { ...outcome, invocationId: claimed.record.invocationId }
  }

  private async persistAssistantMessage(
    execution: ActiveExecution,
    state: ExecutionRuntimeState,
    content: string,
  ): Promise<void> {
    if (execution.conversationId === undefined || this.messageStore === undefined) return
    const conversation =
      state.conversation ?? (this.conversationStore !== undefined
        ? await this.conversationStore.get(execution.conversationId, execution.ownerId)
        : undefined)
    if (conversation === undefined || conversation === null) {
      throw new NoraError({
        category: 'persistence_error',
        message: `conversation "${execution.conversationId}" is not available for persistence`,
        executionId: execution.executionId,
      })
    }
    try {
      await this.messageStore.append({
        id: this.newMessageId(),
        conversationId: conversation.id,
        ownerId: execution.ownerId,
        botId: conversation.botId,
        role: 'assistant',
        content,
        executionId: execution.executionId,
        dedupeKey: `assistant:${execution.executionId}`,
        createdAt: this.now(),
      })
    } catch (error) {
      if (error instanceof NoraError) {
        if (error.category === 'persistence_error') throw error
        throw new NoraError({
          category: 'persistence_error',
          message: `failed to persist assistant message: ${error.message}`,
          executionId: execution.executionId,
          cause: error,
        })
      }
      throw new NoraError({
        category: 'persistence_error',
        message: 'failed to persist assistant message',
        executionId: execution.executionId,
        cause: error,
      })
    }
  }
}
