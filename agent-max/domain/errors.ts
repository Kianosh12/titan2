/**
 * Normalized Nora error model.
 *
 * Every error leaving an engine boundary is a NoraError carrying a
 * category, a stable code, a retryability classification and the
 * correlation/execution context. Messages are constructed from safe,
 * human-readable text; unknown causes are stringified and redacted so
 * secrets never escape through an error message.
 */

export const NORA_ERROR_CATEGORIES = [
  'validation',
  'configuration',
  'agent_not_found',
  'execution_not_found',
  'resource_not_found',
  'invalid_state_transition',
  'provider_error',
  'tool_error',
  'persistence_error',
  'timeout',
  'cancellation',
  'resource_limit',
  'internal_engine_error',
] as const

export type NoraErrorCategory = (typeof NORA_ERROR_CATEGORIES)[number]

/** Stable, machine-readable code — one per category, never overloaded. */
export const NORA_ERROR_CODES = {
  validation: 'NORA_VALIDATION_FAILED',
  configuration: 'NORA_CONFIGURATION_INVALID',
  agent_not_found: 'NORA_AGENT_NOT_FOUND',
  execution_not_found: 'NORA_EXECUTION_NOT_FOUND',
  resource_not_found: 'NORA_RESOURCE_NOT_FOUND',
  invalid_state_transition: 'NORA_INVALID_STATE_TRANSITION',
  provider_error: 'NORA_PROVIDER_FAILED',
  tool_error: 'NORA_TOOL_FAILED',
  persistence_error: 'NORA_PERSISTENCE_FAILED',
  timeout: 'NORA_TIMEOUT',
  cancellation: 'NORA_CANCELLED',
  resource_limit: 'NORA_RESOURCE_LIMIT_EXCEEDED',
  internal_engine_error: 'NORA_INTERNAL_ENGINE_ERROR',
} as const satisfies Record<NoraErrorCategory, string>

/** Retryability classification every execution error must carry. */
export type Retryability = 'retryable' | 'not_retryable' | 'retry_with_new_config'

const RETRYABILITY_BY_CATEGORY: Record<NoraErrorCategory, Retryability> = {
  validation: 'not_retryable',
  configuration: 'retry_with_new_config',
  agent_not_found: 'not_retryable',
  execution_not_found: 'not_retryable',
  resource_not_found: 'not_retryable',
  invalid_state_transition: 'not_retryable',
  provider_error: 'retryable',
  tool_error: 'retryable',
  persistence_error: 'retryable',
  timeout: 'retryable',
  cancellation: 'not_retryable',
  resource_limit: 'retry_with_new_config',
  internal_engine_error: 'not_retryable',
}

/** Shapes that must never appear verbatim in a surfaced error message. */
const SECRET_PATTERNS: RegExp[] = [
  /(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\b(?:api[_-]?key|token|secret|password|credential|authorization)\b\s*[:=]\s*\S+/gi,
  /\b[A-Za-z0-9._%+-]+\b(?:_key|_secret|_token)\b/gi,
]

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((acc, pattern) => acc.replace(pattern, '[redacted]'), text)
}

export interface NoraErrorInit {
  category: NoraErrorCategory
  message: string
  correlationId?: string
  executionId?: string
  retryability?: Retryability
  cause?: unknown
}

export class NoraError extends Error {
  readonly category: NoraErrorCategory
  readonly code: string
  readonly retryability: Retryability
  readonly correlationId?: string
  readonly executionId?: string

  constructor(init: NoraErrorInit) {
    super(redactSecrets(init.message))
    this.name = 'NoraError'
    this.category = init.category
    this.code = NORA_ERROR_CODES[init.category]
    this.retryability = init.retryability ?? RETRYABILITY_BY_CATEGORY[init.category]
    if (init.correlationId !== undefined) this.correlationId = init.correlationId
    if (init.executionId !== undefined) this.executionId = init.executionId
    if (init.cause !== undefined) {
      const safeCause =
        init.cause instanceof Error ? init.cause : new Error(redactSecrets(String(init.cause)))
      ;(this as { cause?: unknown }).cause = safeCause
    }
  }

  /** Wire-safe projection: no stack, no raw cause. */
  toJSON(): {
    category: NoraErrorCategory
    code: string
    message: string
    retryability: Retryability
    correlationId?: string
    executionId?: string
  } {
    return {
      category: this.category,
      code: this.code,
      message: this.message,
      retryability: this.retryability,
      ...(this.correlationId !== undefined && { correlationId: this.correlationId }),
      ...(this.executionId !== undefined && { executionId: this.executionId }),
    }
  }

  /**
   * Normalizes any thrown value into a NoraError. Already-Nora errors pass
   * through untouched; anything else becomes an internal engine error with
   * its message redacted.
   */
  static normalize(error: unknown, context?: { correlationId?: string; executionId?: string }): NoraError {
    if (error instanceof NoraError) {
      return new NoraError({
        category: error.category,
        message: error.message,
        retryability: error.retryability,
        correlationId: context?.correlationId ?? error.correlationId,
        executionId: context?.executionId ?? error.executionId,
        cause: error,
      })
    }
    const raw = error instanceof Error ? error.message : String(error)
    return new NoraError({
      category: 'internal_engine_error',
      message: redactSecrets(raw || 'unknown engine failure'),
      correlationId: context?.correlationId,
      executionId: context?.executionId,
      cause: error,
    })
  }
}

export function validationError(message: string, context?: { correlationId?: string; executionId?: string }): NoraError {
  return new NoraError({ category: 'validation', message, ...context })
}

export function configurationError(message: string): NoraError {
  return new NoraError({ category: 'configuration', message })
}

export function agentNotFoundError(agentId: string, context?: { correlationId?: string; executionId?: string }): NoraError {
  return new NoraError({ category: 'agent_not_found', message: `agent "${agentId}" is not registered`, ...context })
}

export function executionNotFoundError(executionId: string, context?: { correlationId?: string }): NoraError {
  return new NoraError({ category: 'execution_not_found', message: `execution "${executionId}" does not exist`, ...context })
}

export function resourceNotFoundError(message: string, context?: { correlationId?: string; executionId?: string }): NoraError {
  return new NoraError({ category: 'resource_not_found', message, ...context })
}

export function invalidTransitionError(from: string, to: string, executionId?: string): NoraError {
  return new NoraError({
    category: 'invalid_state_transition',
    message: `illegal execution state transition ${from} -> ${to}`,
    executionId,
  })
}
