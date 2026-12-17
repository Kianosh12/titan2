import { describe, expect, it } from 'vitest'
import { validateAgentDefinition } from '../../domain/agents/agent-definition.js'
import { makeAgentDefinition, makeOwner } from '../helpers/fakes.js'

describe('agent definition secret boundary', () => {
  it('allows token-count preferences such as maxOutputTokens', () => {
    expect(validateAgentDefinition(makeAgentDefinition({ modelPreferences: { maxOutputTokens: 64 } }))).toEqual({ ok: true })
  })

  it('still rejects credential-bearing keys embedded in the definition', () => {
    for (const key of ['token', 'accessToken', 'api_key', 'apiKey', 'password', 'secret', 'credential', 'authorization']) {
      const result = validateAgentDefinition(makeAgentDefinition({ extensions: { [key]: 'value' } }))
      expect(result.ok).toBe(false)
    }
  })
})
import { AgentIdOf } from '../../domain/identifiers.js'

describe('AgentDefinition contract', () => {
  it('accepts a complete definition', () => {
    const result = validateAgentDefinition(makeAgentDefinition())
    expect(result).toEqual({ ok: true })
  })

  it('rejects a missing name, invalid type and non-positive version', () => {
    const result = validateAgentDefinition(makeAgentDefinition({ name: '  ', type: 'wizard' as never, version: 0 }))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.some((e) => e.startsWith('name:'))).toBe(true)
      expect(result.errors.some((e) => e.startsWith('type:'))).toBe(true)
      expect(result.errors.some((e) => e.startsWith('version:'))).toBe(true)
    }
  })

  it('rejects a definition without an owner (ownership is explicit)', () => {
    const definition = makeAgentDefinition({ ownerId: 'user-1' as never })
    const result = validateAgentDefinition(definition)
    expect(result.ok).toBe(false)
  })

  it('rejects malformed ids', () => {
    const result = validateAgentDefinition(makeAgentDefinition({ id: 'not-an-id' as never }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.some((e) => e.startsWith('id:'))).toBe(true)
  })

  it('rejects raw secrets anywhere in the definition', () => {
    const result = validateAgentDefinition(
      makeAgentDefinition({
        extensions: { model_config: { apiKey: 'sk-abc12345678' } },
      }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.some((e) => e.includes('secrets'))).toBe(true)
  })

  it('keeps tool permissions a separate field from instructions', () => {
    const definition = makeAgentDefinition({
      toolPermissions: [{ toolId: 'web.search', allowed: true, scopes: ['read'] }],
      instructions: 'You may search the web.',
    })
    expect(validateAgentDefinition(definition)).toEqual({ ok: true })
    expect(definition.toolPermissions).toHaveLength(1)
    expect(definition.instructions).not.toContain('toolId')
  })

  it('rejects non-positive or non-integer limits', () => {
    const result = validateAgentDefinition(makeAgentDefinition({ limits: { timeoutMs: -5, maxSteps: 1.5 } }))
    expect(result.ok).toBe(false)
  })

  it('generates owner ids with the own_ prefix', () => {
    expect(makeOwner().startsWith('own_')).toBe(true)
    expect(AgentIdOf.create().startsWith('agt_')).toBe(true)
  })
})
