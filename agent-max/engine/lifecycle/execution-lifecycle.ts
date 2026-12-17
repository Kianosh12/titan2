/**
 * Execution lifecycle state machine (spec 5.4). The transition table is
 * the single authority for execution state changes; anything else in the
 * engine must go through it.
 */

import type { ExecutionStatus } from '../../domain/executions/execution-status.js'
import { isTerminalExecution } from '../../domain/executions/execution.js'
import { invalidTransitionError } from '../../domain/errors.js'

export const EXECUTION_TRANSITIONS: Readonly<Record<ExecutionStatus, readonly ExecutionStatus[]>> = {
  created: ['queued', 'cancelled'],
  queued: ['initializing', 'failed', 'cancelled'],
  initializing: ['running', 'failed', 'cancelled'],
  running: ['waiting', 'completed', 'failed', 'cancelled'],
  waiting: ['running', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
}

export function canTransition(from: ExecutionStatus, to: ExecutionStatus): boolean {
  if (isTerminalExecution(from)) return false
  return EXECUTION_TRANSITIONS[from].includes(to)
}

/**
 * Asserts the transition is legal and returns the target status; throws a
 * normalized invalid_state_transition error otherwise.
 */
export function assertTransition(from: ExecutionStatus, to: ExecutionStatus, executionId?: string): ExecutionStatus {
  if (!canTransition(from, to)) throw invalidTransitionError(from, to, executionId)
  return to
}

export function terminalStatuses(): readonly ExecutionStatus[] {
  return ['completed', 'failed', 'cancelled']
}
