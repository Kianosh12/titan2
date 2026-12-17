/**
 * In-memory persistence adapters (Phase 1 reference adapters, spec 5.7).
 * They implement the store contracts exactly, enforce owner isolation on
 * every read, and are the swappable seam for real storage adapters.
 */

import type { AgentId, ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import type { ExecutionRecord } from '../../domain/executions/execution.js'
import { NoraError } from '../../domain/errors.js'
import type { EventEnvelope } from '../../domain/events/domain-events.js'
import type { AgentStore, EventRecordStore, EventRetentionStore, ExecutionStore } from '../../engine/contracts/stores.js'

/** Ownership mismatch is deliberately indistinguishable from absence. */
function notFound(kind: 'agent' | 'execution', id: string): NoraError {
  return new NoraError({ category: kind === 'agent' ? 'agent_not_found' : 'execution_not_found', message: `${kind} "${id}" does not exist for this owner` })
}

export class InMemoryAgentStore implements AgentStore {
  private readonly byAgent = new Map<AgentId, AgentDefinition[]>()

  async save(definition: AgentDefinition): Promise<void> {
    const versions = this.byAgent.get(definition.id) ?? []
    if (versions.some((candidate) => candidate.ownerId !== definition.ownerId)) {
      throw new NoraError({ category: 'validation', message: `agent "${definition.id}" is persisted under a different owner` })
    }
    this.byAgent.set(definition.id, [...versions, definition])
  }

  async get(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition | null> {
    const versions = this.byAgent.get(agentId)
    const current = versions?.[versions.length - 1]
    if (current === undefined || current.ownerId !== ownerId) return null
    return current
  }

  async listVersions(agentId: AgentId, ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const versions = this.byAgent.get(agentId) ?? []
    return versions.filter((candidate) => candidate.ownerId === ownerId)
  }

  async list(ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const result: AgentDefinition[] = []
    for (const versions of this.byAgent.values()) {
      const current = versions[versions.length - 1]
      if (current !== undefined && current.ownerId === ownerId) result.push(current)
    }
    return result
  }
}

export class InMemoryExecutionStore implements ExecutionStore {
  private readonly executions = new Map<ExecutionId, ExecutionRecord>()

  async save(record: ExecutionRecord): Promise<void> {
    if (this.executions.has(record.executionId)) {
      throw new NoraError({ category: 'persistence_error', message: `execution "${record.executionId}" already exists` })
    }
    this.executions.set(record.executionId, { ...record })
  }

  async get(executionId: ExecutionId, ownerId: OwnerId): Promise<ExecutionRecord | null> {
    const record = this.executions.get(executionId)
    if (record === undefined || record.ownerId !== ownerId) return null
    return { ...record }
  }

  async listByOwner(ownerId: OwnerId): Promise<readonly ExecutionRecord[]> {
    return [...this.executions.values()]
      .filter((record) => record.ownerId === ownerId)
      .map((record) => ({ ...record }))
  }

  async updateStatus(record: ExecutionRecord): Promise<ExecutionRecord> {
    const existing = this.executions.get(record.executionId)
    if (existing === undefined || existing.ownerId !== record.ownerId) {
      throw notFound('execution', record.executionId)
    }
    const updated: ExecutionRecord = { ...record }
    this.executions.set(record.executionId, updated)
    return { ...updated }
  }

  async findByRequestId(ownerId: OwnerId, requestId: string): Promise<ExecutionRecord | null> {
    const found = [...this.executions.values()].find(
      (record) => record.ownerId === ownerId && record.requestId === requestId,
    )
    return found === undefined ? null : { ...found }
  }

  async listByLineageRoot(ownerId: OwnerId, lineageRootId: ExecutionId): Promise<readonly ExecutionRecord[]> {
    return [...this.executions.values()]
      .filter(
        (record) =>
          record.ownerId === ownerId &&
          (record.lineageRootId ?? record.executionId) === lineageRootId,
      )
      .sort((a, b) => (a.resumeGeneration ?? 0) - (b.resumeGeneration ?? 0))
      .map((record) => ({ ...record }))
  }
}

export class InMemoryEventRecordStore implements EventRecordStore, EventRetentionStore {
  private readonly events: EventEnvelope[] = []

  async append(event: EventEnvelope): Promise<void> {
    this.events.push({ ...event })
  }

  async listByOwner(ownerId: OwnerId): Promise<readonly EventEnvelope[]> {
    return this.events.filter((event) => event.ownerId === ownerId)
  }

  async listRetentionCandidates(
    ownerId: OwnerId,
    options: {
      readonly olderThan: string
      readonly limit: number
      readonly after?: { readonly occurredAt: string; readonly eventId: string }
    },
  ): Promise<readonly EventEnvelope[]> {
    return this.events
      .filter((event) => {
        if (event.ownerId !== ownerId || event.occurredAt >= options.olderThan) return false
        if (options.after === undefined) return true
        return (
          event.occurredAt > options.after.occurredAt ||
          (event.occurredAt === options.after.occurredAt && event.eventId > options.after.eventId)
        )
      })
      .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.eventId.localeCompare(b.eventId)))
      .slice(0, Math.max(0, options.limit))
      .map((event) => ({ ...event }))
  }

  async deleteEventsByIds(ownerId: OwnerId, eventIds: readonly string[]): Promise<number> {
    const ids = new Set(eventIds)
    let deleted = 0
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index]
      if (event !== undefined && event.ownerId === ownerId && ids.has(event.eventId)) {
        this.events.splice(index, 1)
        deleted += 1
      }
    }
    return deleted
  }
}
