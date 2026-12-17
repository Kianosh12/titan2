/**
 * Execution budget contract (Phase 4). Every multi-step run is bounded by
 * explicit step, tool, model-token and wall-clock limits; exhausting a
 * limit fails closed with a resource_limit NoraError instead of looping.
 */

import { NoraError, validationError } from '../errors.js'

export interface ExecutionBudget {
  readonly maxSteps: number
  readonly maxToolCalls: number
  readonly maxModelTokens: number
  readonly maxDurationMs: number
}

export interface BudgetUsage {
  readonly steps: number
  readonly toolCalls: number
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface TokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export const DEFAULT_EXECUTION_BUDGET: ExecutionBudget = {
  maxSteps: 8,
  maxToolCalls: 4,
  maxModelTokens: 32_000,
  maxDurationMs: 60_000,
}

export function validateExecutionBudget(value: unknown): ExecutionBudget {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw validationError('budget: must be an object')
  }
  const record = value as Record<string, unknown>
  for (const field of ['maxSteps', 'maxToolCalls', 'maxModelTokens', 'maxDurationMs'] as const) {
    const candidate = record[field]
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate < 1) {
      throw validationError(`budget.${field}: must be a positive integer`)
    }
  }
  return {
    maxSteps: record['maxSteps'] as number,
    maxToolCalls: record['maxToolCalls'] as number,
    maxModelTokens: record['maxModelTokens'] as number,
    maxDurationMs: record['maxDurationMs'] as number,
  }
}

export function mergeBudget(base: ExecutionBudget, overrides?: Partial<ExecutionBudget>): ExecutionBudget {
  if (overrides === undefined) return base
  return validateExecutionBudget({ ...base, ...overrides })
}

export function createBudgetUsage(): BudgetUsage {
  return { steps: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 }
}

export function addModelUsage(usage: BudgetUsage, modelUsage: TokenUsage): BudgetUsage {
  return {
    ...usage,
    inputTokens: usage.inputTokens + Math.max(0, modelUsage.inputTokens),
    outputTokens: usage.outputTokens + Math.max(0, modelUsage.outputTokens),
  }
}

export function addToolCall(usage: BudgetUsage): BudgetUsage {
  return { ...usage, toolCalls: usage.toolCalls + 1 }
}

export function addStep(usage: BudgetUsage): BudgetUsage {
  return { ...usage, steps: usage.steps + 1 }
}

export function budgetExceededReason(budget: ExecutionBudget, usage: BudgetUsage, elapsedMs: number): string | null {
  if (usage.steps >= budget.maxSteps) return `step budget exhausted (${budget.maxSteps})`
  if (usage.toolCalls >= budget.maxToolCalls) return `tool-call budget exhausted (${budget.maxToolCalls})`
  if (usage.inputTokens + usage.outputTokens > budget.maxModelTokens) return `model-token budget exhausted (${budget.maxModelTokens})`
  if (elapsedMs > budget.maxDurationMs) return `duration budget exhausted (${budget.maxDurationMs}ms)`
  return null
}

export function budgetExceededError(reason: string): NoraError {
  return new NoraError({
    category: 'resource_limit',
    message: `execution budget exceeded: ${reason}`,
    retryability: 'not_retryable',
  })
}
