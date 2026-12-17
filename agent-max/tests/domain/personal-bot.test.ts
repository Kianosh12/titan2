import { describe, expect, it } from 'vitest'
import { validatePersonalBot, assertBotSelectable } from '../../domain/bots/personal-bot.js'
import { validatePersonalBotConfiguration, applyConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import type { PersonalBot } from '../../domain/bots/personal-bot.js'
import type { PersonalBotConfiguration } from '../../domain/bots/personal-bot-configuration.js'
import { validateAgentDefinition, type AgentDefinition } from '../../domain/agents/agent-definition.js'
import { AgentIdOf, BotIdOf, ConversationIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import { NoraError } from '../../domain/errors.js'

function baseBot(overrides: Partial<PersonalBot> = {}): PersonalBot {
  return {
    id: BotIdOf.create(),
    ownerId: OwnerIdOf.create(),
    agentId: AgentIdOf.create(),
    displayName: 'Researcher',
    status: 'active',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    activeVersion: 1,
    isDefault: false,
    ...overrides,
  }
}

describe('PersonalBot validation', () => {
  it('accepts a valid bot', () => {
    expect(validatePersonalBot(baseBot()).ok).toBe(true)
  })

  it('rejects wrong id prefixes', () => {
    const result = validatePersonalBot(baseBot({ id: 'agt_0f0c0d0e-0000-4000-8000-000000000001' as PersonalBot['id'] }))
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.errors.some((e) => e.includes('bot_'))).toBe(true)
  })

  it('rejects empty and oversized display names', () => {
    expect(validatePersonalBot(baseBot({ displayName: '' })).ok).toBe(false)
    expect(validatePersonalBot(baseBot({ displayName: 'x'.repeat(65) })).ok).toBe(false)
  })

  it('requires archivedAt exactly when status is archived', () => {
    expect(validatePersonalBot(baseBot({ status: 'archived' })).ok).toBe(false)
    const archived = baseBot({ status: 'archived', archivedAt: '2026-12-15T11:00:00.000Z' })
    expect(validatePersonalBot(archived).ok).toBe(true)
    expect(validatePersonalBot(baseBot({ archivedAt: '2026-12-15T11:00:00.000Z' })).ok).toBe(false)
  })

  it('rejects non-scalar metadata and invalid timestamps', () => {
    expect(validatePersonalBot(baseBot({ metadata: { nested: { a: 1 } as never } })).ok).toBe(false)
    expect(validatePersonalBot(baseBot({ createdAt: 'yesterday' })).ok).toBe(false)
  })

  it('refuses archived bots as active chat targets', () => {
    const archived = baseBot({ status: 'archived', archivedAt: '2026-12-15T11:00:00.000Z' })
    expect(() => assertBotSelectable(archived)).toThrow(NoraError)
    expect(() => assertBotSelectable(baseBot())).not.toThrow()
  })
})

describe('PersonalBotConfiguration validation', () => {
  it('accepts an empty configuration', () => {
    expect(validatePersonalBotConfiguration({}).ok).toBe(true)
  })

  it('accepts every supported category', () => {
    const config: PersonalBotConfiguration = {
      providerId: 'freepi',
      modelId: 'particle-1',
      fallbackModelIds: ['particle-mini'],
      temperature: 0.7,
      maxOutputTokens: 4096,
      reasoningEffort: 'high',
      instructions: 'Be concise.',
      toolPermissions: [{ toolId: 'web_search', allowed: true }],
      capabilityRefs: ['caps.research'],
      libraryRefs: ['lib.handbook'],
      changeNote: 'initial',
    }
    expect(validatePersonalBotConfiguration(config).ok).toBe(true)
  })

  it('rejects out-of-range sampling and unknown reasoning efforts', () => {
    expect(validatePersonalBotConfiguration({ temperature: 3 }).ok).toBe(false)
    expect(validatePersonalBotConfiguration({ temperature: 'warm' as never }).ok).toBe(false)
    expect(validatePersonalBotConfiguration({ maxOutputTokens: 0 }).ok).toBe(false)
    expect(validatePersonalBotConfiguration({ reasoningEffort: 'extreme' as never }).ok).toBe(false)
  })

  it('rejects secret-shaped values anywhere in the payload', () => {
    for (const key of ['apiKey', 'api_key', 'password', 'token', 'secret']) {
      expect(validatePersonalBotConfiguration({ instructions: `use ${key}=${'x'.repeat(20)}` }).ok).toBe(false)
    }
  })

  it('rejects non-arrays in list fields', () => {
    expect(validatePersonalBotConfiguration({ fallbackModelIds: 'x' as never }).ok).toBe(false)
    expect(validatePersonalBotConfiguration({ libraryRefs: {} as never }).ok).toBe(false)
  })
})

describe('applyConfiguration', () => {
  const current: AgentDefinition = {
    id: AgentIdOf.create(),
    ownerId: OwnerIdOf.create(),
    name: 'Researcher',
    type: 'personal_bot',
    instructions: 'base',
    version: 3,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
  }

  it('carries untouched fields over and bumps only provided ones', () => {
    const next = applyConfiguration(current, { modelId: 'particle-1', temperature: 0.2 }, 4, '2026-12-15T12:00:00.000Z')
    expect(next.version).toBe(4)
    expect(next.modelPreferences?.preferredModelId).toBe('particle-1')
    expect(next.modelPreferences?.temperature).toBe(0.2)
    expect(next.instructions).toBe('base')
    expect(validateAgentDefinition(next).ok).toBe(true)
  })

  it('maps modelId to preferredModelId and preserves existing preferences', () => {
    const withPrefs: AgentDefinition = { ...current, modelPreferences: { providerId: 'freepi' } }
    const next = applyConfiguration(withPrefs, { modelId: 'm2' }, 5, '2026-12-15T12:00:00.000Z')
    expect(next.modelPreferences?.providerId).toBe('freepi')
    expect(next.modelPreferences?.preferredModelId).toBe('m2')
  })

  it('updates instructions', () => {
    const next = applyConfiguration(current, { instructions: 'new instructions' }, 4, '2026-12-15T12:00:00.000Z')
    expect(next.instructions).toBe('new instructions')
    expect(next.version).toBe(4)
  })

  it('never produces an invalid definition', () => {
    expect(() => applyConfiguration(current, { description: 'ok' }, current.version + 1, '2026-12-15T12:00:00.000Z')).not.toThrow()
  })
})
