import { describe, expect, it } from 'vitest'
import { AgentRegistry } from '../../engine/registry/agent-registry.js'
import { NoraError } from '../../domain/errors.js'
import { AgentIdOf } from '../../domain/identifiers.js'
import { makeAgentDefinition, makeOwner } from '../helpers/fakes.js'

describe('AgentRegistry contract', () => {
  it('registers and resolves a new agent', () => {
    const registry = new AgentRegistry()
    const definition = makeAgentDefinition()
    registry.register(definition)
    expect(registry.resolve(definition.id, definition.ownerId)).toEqual(definition)
  })

  it('rejects a first registration that is not version 1', () => {
    const registry = new AgentRegistry()
    expect(() => registry.register(makeAgentDefinition({ version: 2 }))).toThrowError(/starts at version 1/)
  })

  it('tracks versions monotonically without overwriting history', () => {
    const registry = new AgentRegistry()
    const v1 = makeAgentDefinition()
    const v2 = makeAgentDefinition({ id: v1.id, ownerId: v1.ownerId, version: 2, name: 'Renamed' })
    registry.register(v1)
    registry.register(v2)
    expect(registry.resolve(v1.id, v1.ownerId)).toEqual(v2)
    expect(registry.resolveVersion(v1.id, v1.ownerId, 1)).toEqual(v1)
    expect(registry.listVersions(v1.id, v1.ownerId)).toHaveLength(2)
  })

  it('rejects duplicate and skipped versions', () => {
    const registry = new AgentRegistry()
    const v1 = makeAgentDefinition()
    registry.register(v1)
    expect(() => registry.register({ ...v1, name: 'dup' })).toThrowError(/next version must be 2/)
    expect(() => registry.register({ ...v1, version: 5 })).toThrowError(/next version must be 2/)
  })

  it('refuses to move an agent identity to another owner', () => {
    const registry = new AgentRegistry()
    const v1 = makeAgentDefinition()
    registry.register(v1)
    expect(() => registry.register(makeAgentDefinition({ id: v1.id, ownerId: makeOwner(), version: 2 }))).toThrowError(NoraError)
  })

  it('hides agents across owners', () => {
    const registry = new AgentRegistry()
    const definition = makeAgentDefinition()
    registry.register(definition)
    expect(() => registry.resolve(definition.id, makeOwner())).toThrowError(NoraError)
    expect(registry.list(makeOwner())).toEqual([])
  })

  it('rejects definitions that fail validation at the registry boundary', () => {
    const registry = new AgentRegistry()
    expect(() => registry.register(makeAgentDefinition({ name: '' }))).toThrowError(NoraError)
  })

  it('normalizes missing agents as agent_not_found errors', () => {
    const registry = new AgentRegistry()
    try {
      registry.resolve(AgentIdOf.of('agt_00000000-0000-4000-8000-000000000000'), makeOwner())
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(NoraError)
      expect((error as NoraError).category).toBe('agent_not_found')
      expect((error as NoraError).code).toBe('NORA_AGENT_NOT_FOUND')
    }
  })
})
