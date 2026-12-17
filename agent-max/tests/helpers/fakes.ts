/**
 * Test fixtures and contract-faithful fakes. Fakes exist only in tests —
 * they exercise the engine contracts without a real model/network.
 */

import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { OwnerId } from '../../domain/identifiers.js'
import { AgentIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import type { ModelInvocationRequest, ModelInvocationResult, ModelProvider } from '../../engine/contracts/model-provider.js'
import { normalizeProviderError } from '../../engine/contracts/model-provider.js'
import type { ToolDescriptor, ToolInvocation, ToolInvocationResult, ToolProvider } from '../../engine/contracts/tool-provider.js'
import { NoraError } from '../../domain/errors.js'
import type { AgentContext, ActiveExecution, AgentRuntime, RuntimeInitializationContext, RuntimeInvocationHooks, RuntimeOutcome } from '../../engine/contracts/runtime.js'

export function makeOwner(): OwnerId {
  return OwnerIdOf.create()
}

export function makeAgentDefinition(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  const now = new Date().toISOString()
  return {
    id: AgentIdOf.create(),
    ownerId: makeOwner(),
    name: 'Test agent',
    type: 'personal_bot',
    instructions: 'Answer concisely.',
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

export class FakeModelProvider implements ModelProvider {
  readonly providerId: string
  private readonly responses: string[]
  private calls: ModelInvocationRequest[] = []
  private failure?: unknown

  constructor(responses: string[] = ['ok'], providerId = 'fake-model') {
    this.responses = responses
    this.providerId = providerId
  }

  callsMade(): readonly ModelInvocationRequest[] {
    return this.calls
  }

  failNextWith(failure: unknown): void {
    this.failure = failure
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    this.calls.push(request)
    if (this.failure !== undefined) throw this.failure
    const content = this.responses[Math.min(this.calls.length - 1, this.responses.length - 1)] ?? 'ok'
    return {
      content,
      modelId: request.modelId ?? 'fake-model-1',
      usage: { inputTokens: 10, outputTokens: 5 },
      durationMs: 1,
      finishReason: 'stop',
    }
  }

  normalizeError(error: unknown, executionId?: unknown): NoraError {
    return normalizeProviderError(this.providerId, error, executionId as never)
  }
}

export interface FakeToolSpec {
  readonly toolId: string
  readonly result?: unknown
  readonly failure?: unknown
}

export class FakeToolProvider implements ToolProvider {
  readonly providerId = 'fake-tools'
  private readonly specs: FakeToolSpec[]
  readonly invoked: ToolInvocation[] = []

  constructor(specs: FakeToolSpec[] = []) {
    this.specs = specs
  }

  listTools(): readonly ToolDescriptor[] {
    return this.specs.map((spec) => ({
      toolId: spec.toolId,
      name: spec.toolId,
      description: `${spec.toolId} test tool`,
      inputSchema: { type: 'object' },
    }))
  }

  async invoke(call: ToolInvocation): Promise<ToolInvocationResult> {
    this.invoked.push(call)
    const spec = this.specs.find((candidate) => candidate.toolId === call.toolId)
    if (spec?.failure !== undefined) throw spec.failure
    return { ok: true, output: spec?.result ?? null, durationMs: 1 }
  }

  normalizeError(error: unknown, executionId?: unknown): NoraError {
    return normalizeProviderError(this.providerId, error, executionId as never)
  }
}

export interface ScriptedRuntimeOptions {
  prepare?: (request: { executionId: string }) => Partial<AgentContext>
  run?: (hooks: RuntimeInvocationHooks) => Promise<RuntimeOutcome>
  /** When set, run() never resolves on its own until cancel() (cancel/timeout tests). */
  hang?: boolean
  failDispose?: boolean
}

export class ScriptedRuntime implements AgentRuntime {
  readonly runtimeId = 'scripted-runtime'
  private readonly options: ScriptedRuntimeOptions
  readonly initialized: RuntimeInitializationContext[] = []
  readonly prepared: string[] = []
  readonly cancelled: string[] = []
  readonly disposed: string[] = []
  private readonly hanging = new Map<string, (outcome: RuntimeOutcome) => void>()
  private readonly cancelledBeforeStart = new Set<string>()
  private lastHooks: RuntimeInvocationHooks = {}

  constructor(options: ScriptedRuntimeOptions = {}) {
    this.options = options
  }

  async initialize(context: RuntimeInitializationContext): Promise<void> {
    this.initialized.push(context)
  }

  async prepareContext(request: { executionId: string; agent: AgentDefinition; input: { message: string } }): Promise<AgentContext> {
    this.prepared.push(request.executionId)
    const custom = this.options.prepare?.({ executionId: request.executionId }) ?? {}
    return {
      executionId: request.executionId as never,
      agentId: request.agent.id,
      ownerId: request.agent.ownerId,
      messages: [{ role: 'user', content: request.input.message }],
      ...custom,
    }
  }

  async run(execution: ActiveExecution, _context: AgentContext, hooks: RuntimeInvocationHooks): Promise<RuntimeOutcome> {
    this.lastHooks = hooks
    if (this.options.hang === true) {
      if (this.cancelledBeforeStart.has(execution.executionId)) {
        this.cancelledBeforeStart.delete(execution.executionId)
        return { status: 'completed', outputSummary: 'cancelled before the run began' }
      }
      const hangPromise = new Promise<RuntimeOutcome>((resolveHang) => {
        this.hanging.set(execution.executionId, resolveHang)
      })
      // Cancellation is the only thing that ends a hanging run.
      return hangPromise
    }
    if (this.options.run !== undefined) return this.options.run(hooks)
    const model = hooks.modelProvider
    if (model === undefined) return { status: 'completed', outputSummary: 'no model needed' }
    const result = await model.invoke({
      executionId: execution.executionId,
      agentId: execution.agent.id,
      messages: _context.messages,
    })
    hooks.onModelInvoked?.({
      modelId: result.modelId,
      providerId: model.providerId,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      durationMs: result.durationMs,
    })
    return { status: 'completed', outputSummary: result.content }
  }

  async cancel(executionId: string): Promise<void> {
    this.cancelled.push(executionId)
    const resolveHang = this.hanging.get(executionId)
    if (resolveHang !== undefined) {
      resolveHang({ status: 'completed', outputSummary: 'run ended by cancellation' })
      this.hanging.delete(executionId)
    } else {
      // Cancel arrived before run() started; remember it for the run.
      this.cancelledBeforeStart.add(executionId)
    }
  }

  async dispose(executionId: string): Promise<void> {
    if (this.options.failDispose === true) throw new Error('dispose failed')
    this.disposed.push(executionId)
  }

  hooks(): RuntimeInvocationHooks {
    return this.lastHooks
  }
}
