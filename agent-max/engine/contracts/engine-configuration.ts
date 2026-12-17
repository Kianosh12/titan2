/**
 * Engine configuration contract (spec 5.7). Limits and defaults are
 * explicit; the engine never invents unbounded behaviour.
 */

import { configurationError } from '../../domain/errors.js'

export interface EngineConfiguration {
  readonly engineId: string
  readonly eventSchemaVersion: number
  /** Default per-execution budget; a runtime may only lower it. */
  readonly defaultExecutionTimeoutMs: number
  readonly maxConcurrentExecutions: number
  readonly maxStepsPerExecution: number
}

export const DEFAULT_ENGINE_CONFIGURATION: EngineConfiguration = {
  engineId: 'nora',
  eventSchemaVersion: 1,
  defaultExecutionTimeoutMs: 120_000,
  maxConcurrentExecutions: 8,
  maxStepsPerExecution: 64,
}

export function validateEngineConfiguration(config: EngineConfiguration): void {
  const errors: string[] = []
  if (typeof config.engineId !== 'string' || config.engineId.trim().length === 0) errors.push('engineId: must be a non-empty string')
  if (!Number.isInteger(config.eventSchemaVersion) || config.eventSchemaVersion < 1) errors.push('eventSchemaVersion: must be a positive integer')
  if (!Number.isInteger(config.defaultExecutionTimeoutMs) || config.defaultExecutionTimeoutMs < 1) errors.push('defaultExecutionTimeoutMs: must be a positive integer')
  if (!Number.isInteger(config.maxConcurrentExecutions) || config.maxConcurrentExecutions < 1) errors.push('maxConcurrentExecutions: must be a positive integer')
  if (!Number.isInteger(config.maxStepsPerExecution) || config.maxStepsPerExecution < 1) errors.push('maxStepsPerExecution: must be a positive integer')
  if (errors.length > 0) {
    throw configurationError(`invalid engine configuration: ${errors.join('; ')}`)
  }
}
