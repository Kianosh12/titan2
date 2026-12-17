/**
 * AgentRegistry (spec 5.3): unique, versioned agent identities with
 * explicit ownership. Registration is the only path into the registry;
 * lookups are owner-scoped.
 */

import type { AgentId, OwnerId } from '../../domain/identifiers.js'
import type { AgentDefinition } from '../../domain/agents/agent-definition.js'
import { assertValidAgentDefinition } from '../../domain/agents/agent-definition.js'
import { agentNotFoundError, NoraError, validationError } from '../../domain/errors.js'

export interface RegistryEntry {
  readonly current: AgentDefinition
  readonly versions: readonly AgentDefinition[]
}

export class AgentRegistry {
  private readonly agents = new Map<AgentId, RegistryEntry>()

  /**
   * Registers a validated definition. A new id starts version history;
   * an existing id must register the next version (monotonic, no
   * overwrite-in-place, no duplicate version).
   */
  register(definition: AgentDefinition): AgentDefinition {
    assertValidAgentDefinition(definition)
    const existing = this.agents.get(definition.id)
    if (existing === undefined) {
      if (definition.version !== 1) {
        throw validationError(`agent "${definition.id}" starts at version 1, received version ${definition.version}`)
      }
      const entry: RegistryEntry = { current: definition, versions: [definition] }
      this.agents.set(definition.id, entry)
      return definition
    }
    if (existing.current.ownerId !== definition.ownerId) {
      throw new NoraError({
        category: 'validation',
        message: `agent "${definition.id}" is already registered under a different owner`,
      })
    }
    if (definition.version !== existing.current.version + 1) {
      throw validationError(`agent "${definition.id}" next version must be ${existing.current.version + 1}, received ${definition.version}`)
    }
    const entry: RegistryEntry = { current: definition, versions: [...existing.versions, definition] }
    this.agents.set(definition.id, entry)
    return definition
  }

  resolve(agentId: AgentId, ownerId: OwnerId): AgentDefinition {
    const entry = this.agents.get(agentId)
    if (entry === undefined || entry.current.ownerId !== ownerId) {
      throw agentNotFoundError(agentId)
    }
    return entry.current
  }

  resolveVersion(agentId: AgentId, ownerId: OwnerId, version: number): AgentDefinition {
    const entry = this.agents.get(agentId)
    if (entry === undefined || entry.current.ownerId !== ownerId) {
      throw agentNotFoundError(agentId)
    }
    const found = entry.versions.find((candidate) => candidate.version === version)
    if (found === undefined) {
      throw agentNotFoundError(`${agentId}@${version}`)
    }
    return found
  }

  list(ownerId: OwnerId): readonly AgentDefinition[] {
    return [...this.agents.values()]
      .filter((entry) => entry.current.ownerId === ownerId)
      .map((entry) => entry.current)
  }

  listVersions(agentId: AgentId, ownerId: OwnerId): readonly AgentDefinition[] {
    this.resolve(agentId, ownerId)
    return this.agents.get(agentId)?.versions ?? []
  }

  /** Existence probe for hydration paths; never throws. */
  has(agentId: AgentId, ownerId: OwnerId): boolean {
    const entry = this.agents.get(agentId)
    return entry !== undefined && entry.current.ownerId === ownerId
  }

  size(): number {
    return this.agents.size
  }
}
