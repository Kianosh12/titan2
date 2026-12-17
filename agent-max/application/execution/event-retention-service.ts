/**
 * Owner-scoped event retention (production hardening). Deletes expired
 * events in bounded batches while preserving audit-critical event types,
 * events belonging to active executions and recovery-relevant plan events.
 * Safe to run while the engine is serving normal executions; dry-run only
 * counts what would be removed.
 */

import { isTerminalExecution } from '../../domain/executions/execution.js'
import type { EventEnvelope } from '../../domain/events/domain-events.js'
import type { ExecutionId, OwnerId } from '../../domain/identifiers.js'
import { validationError } from '../../domain/errors.js'
import type { EventRetentionStore, ExecutionStore } from '../../engine/contracts/stores.js'

export const DEFAULT_PROTECTED_EVENT_TYPES: readonly string[] = [
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
  'plan.created',
  'plan.updated',
  'plan.step_completed',
  'plan.step_failed',
  'plan.decision_made',
]

export interface EventRetentionPolicy {
  /** Events strictly older than now - maxAgeMs are eligible for removal. */
  readonly maxAgeMs: number
  readonly batchSize?: number
  readonly protectedEventTypes?: readonly string[]
  readonly maxBatches?: number
}

export interface EventRetentionRequest {
  readonly ownerId: OwnerId
  readonly policy: EventRetentionPolicy
  readonly now?: () => string
  readonly dryRun?: boolean
}

export interface EventRetentionResult {
  readonly ownerId: OwnerId
  readonly cutoff: string
  readonly dryRun: boolean
  readonly scanned: number
  readonly eligible: number
  readonly deleted: number
  readonly protectedAudit: number
  readonly protectedActiveExecution: number
  readonly batches: number
}

export interface EventRetentionServiceDeps {
  readonly eventStore: EventRetentionStore
  readonly executionStore?: ExecutionStore
  readonly now?: () => string
}

export class EventRetentionService {
  private readonly eventStore: EventRetentionStore
  private readonly executionStore?: ExecutionStore
  private readonly now: () => string

  constructor(deps: EventRetentionServiceDeps) {
    this.eventStore = deps.eventStore
    this.executionStore = deps.executionStore
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  async applyRetention(request: EventRetentionRequest): Promise<EventRetentionResult> {
    const maxAgeMs = request.policy.maxAgeMs
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw validationError('policy.maxAgeMs: must be a non-negative finite number')
    }
    const batchSize = request.policy.batchSize ?? 500
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw validationError('policy.batchSize: must be an integer between 1 and 500')
    }
    const maxBatches = request.policy.maxBatches ?? 1000
    if (!Number.isInteger(maxBatches) || maxBatches < 1) {
      throw validationError('policy.maxBatches: must be a positive integer')
    }
    const protectedTypes = new Set(request.policy.protectedEventTypes ?? DEFAULT_PROTECTED_EVENT_TYPES)
    const nowIso = (request.now ?? this.now)()
    const cutoff = new Date(Date.parse(nowIso) - maxAgeMs).toISOString()
    const dryRun = request.dryRun ?? false

    const activeExecutions = await this.activeExecutionIds(request.ownerId)
    let cursor: { occurredAt: string; eventId: string } | undefined
    let scanned = 0
    let eligible = 0
    let deleted = 0
    let protectedAudit = 0
    let protectedActiveExecution = 0
    let batches = 0

    while (batches < maxBatches) {
      const candidates = await this.eventStore.listRetentionCandidates(request.ownerId, {
        olderThan: cutoff,
        limit: batchSize,
        ...(cursor !== undefined && { after: cursor }),
      })
      if (candidates.length === 0) break
      batches += 1
      scanned += candidates.length
      const last = candidates[candidates.length - 1]!
      cursor = { occurredAt: last.occurredAt, eventId: last.eventId }

      const deletable: string[] = []
      for (const event of candidates) {
        if (this.isProtectedAudit(event, protectedTypes)) {
          protectedAudit += 1
          continue
        }
        if (event.executionId !== undefined && activeExecutions.has(event.executionId)) {
          protectedActiveExecution += 1
          continue
        }
        deletable.push(event.eventId)
      }
      eligible += deletable.length
      if (!dryRun && deletable.length > 0) {
        deleted += await this.eventStore.deleteEventsByIds(request.ownerId, deletable)
      }
      if (candidates.length < batchSize) break
    }

    return {
      ownerId: request.ownerId,
      cutoff,
      dryRun,
      scanned,
      eligible,
      deleted,
      protectedAudit,
      protectedActiveExecution,
      batches,
    }
  }

  private isProtectedAudit(event: EventEnvelope, protectedTypes: ReadonlySet<string>): boolean {
    return protectedTypes.has(event.type)
  }

  private async activeExecutionIds(ownerId: OwnerId): Promise<ReadonlySet<ExecutionId>> {
    if (this.executionStore === undefined) return new Set()
    const executions = await this.executionStore.listByOwner(ownerId)
    return new Set(
      executions.filter((record) => !isTerminalExecution(record.status)).map((record) => record.executionId),
    )
  }
}
