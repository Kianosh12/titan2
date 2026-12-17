import { describe, expect, it } from 'vitest'
import { canTransition, EXECUTION_TRANSITIONS, assertTransition, terminalStatuses } from '../../engine/lifecycle/execution-lifecycle.js'
import { NoraError } from '../../domain/errors.js'
import type { ExecutionStatus } from '../../domain/executions/execution-status.js'
import { EXECUTION_STATUSES } from '../../domain/executions/execution-status.js'

describe('Execution lifecycle state machine', () => {
  it('allows the happy path created → queued → initializing → running → completed', () => {
    expect(canTransition('created', 'queued')).toBe(true)
    expect(canTransition('queued', 'initializing')).toBe(true)
    expect(canTransition('initializing', 'running')).toBe(true)
    expect(canTransition('running', 'completed')).toBe(true)
  })

  it('allows waiting to resume and every active state to cancel', () => {
    expect(canTransition('running', 'waiting')).toBe(true)
    expect(canTransition('waiting', 'running')).toBe(true)
    for (const status of ['created', 'queued', 'initializing', 'running', 'waiting'] as const) {
      expect(canTransition(status, 'cancelled'), `${status} → cancelled`).toBe(true)
    }
  })

  it('rejects skipping states and terminal-to-anywhere moves', () => {
    expect(canTransition('created', 'running')).toBe(false)
    expect(canTransition('created', 'completed')).toBe(false)
    expect(canTransition('queued', 'completed')).toBe(false)
    for (const terminal of terminalStatuses()) {
      for (const status of EXECUTION_STATUSES) {
        expect(canTransition(terminal, status), `${terminal} → ${status}`).toBe(false)
      }
    }
  })

  it('throws a normalized invalid_state_transition error', () => {
    try {
      assertTransition('created', 'completed', 'exc_x')
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(NoraError)
      const noraError = error as NoraError
      expect(noraError.category).toBe('invalid_state_transition')
      expect(noraError.code).toBe('NORA_INVALID_STATE_TRANSITION')
      expect(noraError.executionId).toBe('exc_x')
    }
  })

  it('has a transition row for every declared status', () => {
    expect(Object.keys(EXECUTION_TRANSITIONS).sort()).toEqual([...EXECUTION_STATUSES].map(String).sort())
    expect(EXECUTION_TRANSITIONS.completed).toEqual([])
    expect(EXECUTION_TRANSITIONS.failed).toEqual([])
    expect(EXECUTION_TRANSITIONS.cancelled).toEqual([])
  })

  it('returns the target status from assertTransition on success', () => {
    expect(assertTransition('running', 'failed' as ExecutionStatus)).toBe('failed')
  })
})
