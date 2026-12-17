/** Execution lifecycle states (spec 5.4). Definition lives in domain; the transition table lives in the engine lifecycle module. */

export const EXECUTION_STATUSES = [
  'created',
  'queued',
  'initializing',
  'running',
  'waiting',
  'completed',
  'failed',
  'cancelled',
] as const

export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number]
