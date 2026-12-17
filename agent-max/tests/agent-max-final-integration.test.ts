/**
 * AMX-NORA-FINAL-INTEGRATION — end-to-end verification over the real backend:
 * the Factory API boundary (request → plan → validate → apply → status →
 * specification → capabilities → recover), deny-by-default capability policy
 * with a persisted audit trail, personal-bot creation and team collaboration,
 * and bot-scoped memory retrieval with no cross-bot leakage. Every scenario
 * runs against real SQLite migrations, never mocks of persistence.
 */

import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NoraError } from '../domain/errors.js'
import { OwnerIdOf, BotIdOf } from '../domain/identifiers.js'
import { defaultBotIntelligenceProfile } from '../domain/intelligence/bot-intelligence-profile.js'
import type { OwnerId } from '../domain/identifiers.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { NoraFactoryApi } from '../application/api/nora-factory-api.js'
import { makeToolDescriptor, Phase3ToolProvider, QueuedModelProvider } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

interface ApiResult {
  readonly status: number
  readonly result: unknown
}

function makeBackend(
  options: {
    modelProvider?: QueuedModelProvider
    toolProvider?: Phase3ToolProvider
    factoryToolPolicy?: { authorizeToolIds: (ownerId: OwnerId, toolIds: readonly string[]) => Promise<readonly string[]> }
  } = {},
): ComposedSqliteBackend {
  return composeSqliteBackend({
    filePath: ':memory:',
    migrationsDir: MIGRATIONS,
    ...(options.modelProvider !== undefined && { modelProvider: options.modelProvider }),
    ...(options.toolProvider !== undefined && { toolProvider: options.toolProvider }),
    ...(options.factoryToolPolicy !== undefined && { factoryToolPolicy: options.factoryToolPolicy }),
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  expect(typeof value).toBe('object')
  expect(value).not.toBeNull()
  return value as Record<string, unknown>
}

describe('Factory API — request → plan → validate → apply over the API boundary', () => {
  it('drives the whole lifecycle through NoraFactoryApi and is idempotent', async () => {
    const backend = makeBackend()
    try {
      const api = new NoraFactoryApi({ factory: backend.factory })
      const ownerId = OwnerIdOf.create()

      const created = await api.handle(
        {
          method: 'POST',
          path: '/requests',
          body: {
            idempotencyKey: 'final-e2e-1',
            prompt: 'Create a research team that investigates market trends and writes a summary',
            mode: 'team',
            explicitRoles: [
              { roleKey: 'researcher', name: 'Researcher', responsibility: 'Finds reliable sources', required: true },
              { roleKey: 'analyst', name: 'Analyst', responsibility: 'Analyzes findings', required: true, dependsOn: ['researcher'] },
            ],
          },
        },
        { ownerId },
      )
      expect(created.status).toBe(201)
      const planSnapshot = asRecord(created.result)
      const execution = asRecord(planSnapshot.execution)
      const executionId = execution.factoryExecutionId as string
      expect(planSnapshot.replayed).toBe(false)
      expect(planSnapshot.failures).toEqual([])

      const replayed = await api.handle(
        {
          method: 'POST',
          path: '/requests',
          body: {
            idempotencyKey: 'final-e2e-1',
            prompt: 'Create a research team that investigates market trends and writes a summary',
            mode: 'team',
            explicitRoles: [
              { roleKey: 'researcher', name: 'Researcher', responsibility: 'Finds reliable sources', required: true },
              { roleKey: 'analyst', name: 'Analyst', responsibility: 'Analyzes findings', required: true, dependsOn: ['researcher'] },
            ],
          },
        },
        { ownerId },
      )
      expect(replayed.status).toBe(200)
      const replaySnapshot = asRecord(replayed.result)
      expect(replaySnapshot.replayed).toBe(true)
      expect(asRecord(replaySnapshot.execution).factoryExecutionId).toBe(executionId)

      const apply = await api.handle(
        { method: 'POST', path: `/executions/${executionId}/apply`, body: {} },
        { ownerId },
      )
      expect(apply.status).toBe(200)
      expect(asRecord(apply.result).status).toBe('applied')

      const status = await api.handle({ method: 'GET', path: `/executions/${executionId}/status` }, { ownerId })
      expect(status.status).toBe(200)
      const statusResult = asRecord(status.result)
      expect(statusResult.factoryExecutionId).toBe(executionId)
      expect(statusResult.status).toBe('applied')

      const specification = await api.handle(
        { method: 'GET', path: `/executions/${executionId}/specification` },
        { ownerId },
      )
      const specResult = asRecord(specification.result)
      expect(specResult.status).toBe('applied')
      const plan = asRecord(specResult.plan)
      expect((plan.blueprints as readonly unknown[]).length).toBe(2)

      const validated = await api.handle(
        { method: 'POST', path: `/executions/${executionId}/validate`, body: {} },
        { ownerId },
      )
      expect(asRecord(validated.result).ok).toBe(true)

      const reapply = await api.handle(
        { method: 'POST', path: `/executions/${executionId}/apply`, body: {} },
        { ownerId },
      )
      expect(asRecord(reapply.result).replayed).toBe(true)

      const recovered = await api.handle(
        { method: 'POST', path: `/executions/${executionId}/recover`, body: {} },
        { ownerId },
      )
      expect(asRecord(recovered.result).status).toBe('applied')

      const listed = await api.handle({ method: 'GET', path: '/executions', query: { limit: '10' } }, { ownerId })
      const executions = asRecord(listed.result).executions as readonly { factoryExecutionId: string }[]
      expect(executions.map((row) => row.factoryExecutionId)).toContain(executionId)

      const bots = await backend.personalBots.listBots(ownerId, { includeArchived: true })
      expect(bots.length).toBe(2)
      const groups = await backend.collaboration.listGroups(ownerId)
      expect(groups.length).toBe(1)
      const members = await backend.collaboration.listMembers(ownerId, groups[0]!.groupId)
      expect(members.length).toBe(2)

      const otherOwner = OwnerIdOf.create()
      await expect(api.handle({ method: 'GET', path: `/executions/${executionId}/status` }, { ownerId: otherOwner })).rejects.toBeInstanceOf(
        NoraError,
      )
      await expect(api.handle({ method: 'POST', path: `/executions/${executionId}/apply`, body: {} }, { ownerId: otherOwner })).rejects.toBeInstanceOf(
        NoraError,
      )
    } finally {
      backend.close()
    }
  })

  it('rejects body-supplied owner identity, unsupported operations and malformed ids', async () => {
    const backend = makeBackend()
    try {
      const api = new NoraFactoryApi({ factory: backend.factory })
      const ownerId = OwnerIdOf.create()

      await expect(
        api.handle(
          {
            method: 'POST',
            path: '/requests',
            body: { idempotencyKey: 'inject-owner', prompt: 'Build a bot', mode: 'single_bot', ownerId: OwnerIdOf.create() },
          },
          { ownerId },
        ),
      ).rejects.toThrow(/owner identity must come from the authenticated context/i)

      await expect(
        api.handle({ method: 'DELETE', path: '/executions' } as never, { ownerId }),
      ).rejects.toBeInstanceOf(NoraError)

      await expect(
        api.handle({ method: 'GET', path: '/executions/not-a-valid-id/status' }, { ownerId }),
      ).rejects.toBeInstanceOf(NoraError)
    } finally {
      backend.close()
    }
  })
})

describe('Factory capability policy — audit trail, deny-by-default and owner isolation', () => {
  it('grants only policy-authorized tools, records provenance and fails closed on required unauthorized tools', async () => {
    const model = new QueuedModelProvider()
      .nextText(
        JSON.stringify({
          objective: 'Build a research bot with search',
          responsibilities: ['Research topics accurately'],
          roles: [
            { roleKey: 'researcher', name: 'Researcher', responsibility: 'Finds reliable sources', required: true, dependsOn: [] },
          ],
          deliverables: [],
          requiredCapabilities: [{ kind: 'tool', ref: 'search', required: true }],
        }),
      )
      .nextText(
        JSON.stringify({
          objective: 'Build a bot that runs shell_exec',
          responsibilities: ['Run commands'],
          roles: [{ roleKey: 'operator', name: 'Operator', responsibility: 'Runs commands', required: true, dependsOn: [] }],
          deliverables: [],
          requiredCapabilities: [{ kind: 'tool', ref: 'shell_exec', required: true }],
        }),
      )
    const tools = new Phase3ToolProvider([
      { descriptor: makeToolDescriptor('search') },
      { descriptor: makeToolDescriptor('shell_exec') },
    ])
    const backend = makeBackend({
      modelProvider: model,
      toolProvider: tools,
      factoryToolPolicy: {
        authorizeToolIds: async (_ownerId, toolIds) => toolIds.filter((toolId) => toolId === 'search'),
      },
    })
    try {
      const api = new NoraFactoryApi({ factory: backend.factory })
      const ownerId = OwnerIdOf.create()

      const created = await api.handle(
        {
          method: 'POST',
          path: '/requests',
          body: {
            idempotencyKey: 'policy-e2e-1',
            prompt: 'Build a research bot with search',
            mode: 'single_bot',
          },
        },
        { ownerId },
      )
      expect(created.status).toBe(201)
      const executionId = asRecord(asRecord(created.result).execution).factoryExecutionId as string

      const applied = await api.handle(
        { method: 'POST', path: `/executions/${executionId}/apply`, body: {} },
        { ownerId },
      )
      expect(asRecord(applied.result).status).toBe('applied')

      const bots = await backend.personalBots.listBots(ownerId)
      expect(bots.length).toBe(1)
      expect(bots[0]!.definition?.toolPermissions).toEqual([{ toolId: 'search', allowed: true }])

      const capabilities = await api.handle(
        { method: 'GET', path: `/executions/${executionId}/capabilities` },
        { ownerId },
      )
      expect(capabilities.status).toBe(200)
      const grants = asRecord(capabilities.result).permissionGrants as readonly Record<string, unknown>[]
      expect(grants.length).toBe(1)
      expect(grants[0]!.toolId).toBe('search')
      expect(grants[0]!.granted).toBe(true)
      expect(typeof grants[0]!.policyId).toBe('string')
      expect(typeof grants[0]!.policySource).toBe('string')
      expect(typeof grants[0]!.requestSource).toBe('string')
      expect(grants[0]!.decision).toBe('granted')

      await expect(
        api.handle(
          {
            method: 'POST',
            path: '/requests',
            body: {
              idempotencyKey: 'policy-e2e-2',
              prompt: 'Build a bot that runs shell_exec',
              mode: 'single_bot',
            },
          },
          { ownerId },
        ),
      ).rejects.toThrow(/not authorized by server policy/i)
      expect((await backend.personalBots.listBots(ownerId)).length).toBe(1)

      const otherOwner = OwnerIdOf.create()
      await expect(
        api.handle({ method: 'GET', path: `/executions/${executionId}/capabilities` }, { ownerId: otherOwner }),
      ).rejects.toBeInstanceOf(NoraError)
    } finally {
      backend.close()
    }
  })
})

describe('Bot intelligence — bot-scoped memory retrieval over the composed backend', () => {
  it('keeps memories bot-scoped and never leaks between bots or owners', async () => {
    const backend = makeBackend()
    try {
      const ownerId = OwnerIdOf.create()
      const botA = await backend.personalBots.createBot({
        ownerId,
        displayName: 'Alpha',
        description: 'Alpha assistant',
      })
      const botB = await backend.personalBots.createBot({
        ownerId,
        displayName: 'Beta',
        description: 'Beta assistant',
      })
      const botIdA = botA.bot.id
      const botIdB = botB.bot.id

      await backend.memories.remember({
        ownerId,
        botId: botIdA,
        scope: 'working',
        key: 'alpha-pref',
        content: 'Alpha always prefers concise answers',
        importance: 5,
      })
      await backend.memories.remember({
        ownerId,
        botId: botIdB,
        scope: 'working',
        key: 'beta-pref',
        content: 'Beta always prefers detailed answers',
        importance: 5,
      })
      await backend.memories.remember({
        ownerId,
        scope: 'long_term',
        content: 'Owner prefers English reports',
        importance: 4,
      })

      const profileA = defaultBotIntelligenceProfile({ ownerId, botId: botIdA, now: new Date().toISOString() })
      const contextA = await backend.botContext.retrieve({
        ownerId,
        botId: botIdA,
        query: 'concise answers preference',
        profile: profileA,
      })
      expect(contextA.memories.some((memory) => memory.content.includes('Alpha always prefers concise answers'))).toBe(true)
      expect(contextA.memories.some((memory) => memory.content.includes('Beta always prefers detailed answers'))).toBe(false)
      expect(contextA.memories.some((memory) => memory.content.includes('Owner prefers English reports'))).toBe(true)

      const profileB = defaultBotIntelligenceProfile({ ownerId, botId: botIdB, now: new Date().toISOString() })
      const contextB = await backend.botContext.retrieve({
        ownerId,
        botId: botIdB,
        query: 'detailed answers preference',
        profile: profileB,
      })
      expect(contextB.memories.some((memory) => memory.content.includes('Alpha always prefers concise answers'))).toBe(false)
      expect(contextB.memories.some((memory) => memory.content.includes('Beta always prefers detailed answers'))).toBe(true)

      const otherOwner = OwnerIdOf.create()
      const recalled = await backend.memories.recall({ ownerId: otherOwner, botId: BotIdOf.create(), query: 'preference' })
      expect(recalled).toEqual([])
    } finally {
      backend.close()
    }
  })
})
