import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf } from '../domain/identifiers.js'
import {
  composeSqliteBackend,
  type ComposedSqliteBackend,
} from '../infrastructure/composition/compose-sqlite-backend.js'
import { QueuedModelProvider, Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

const VALID_PLAN = JSON.stringify({
  intent: 'multi_step',
  goal: 'Search documents for Nora and summarize them',
  summary: 'Search then summarize',
  steps: [
    { title: 'Search documents', description: 'Search project docs for Nora', toolId: 'search' },
    { title: 'Summarize', description: 'Summarize the search results' },
  ],
  rationale: 'The request needs retrieval before answering',
})

async function setupBot(backend: ComposedSqliteBackend) {
  const ownerId = OwnerIdOf.create()
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName: 'Intelligence Bot',
    instructions: 'You are Nora.',
  })
  await backend.personalBots.updateConfiguration(created.bot.id, ownerId, {
    toolPermissions: [{ toolId: 'search', allowed: true }],
    changeNote: 'e2e tool permission',
  })
  await backend.botIntelligenceProfiles.create(ownerId, created.bot.id, {
    planningPolicy: { mode: 'model_driven', maxSteps: 4 },
    executionBudget: { maxSteps: 4, maxToolCalls: 2 },
  })
  return { ownerId, botId: created.bot.id }
}

describe('Runtime Bot Intelligence end-to-end', () => {
  it('plans with model_driven profile, invokes a permitted tool and records evaluations', async () => {
    const model = new QueuedModelProvider()
      .nextText(VALID_PLAN, 'planner-model')
      .nextToolCalls([{ toolId: 'search', arguments: { q: 'nora' } }])
      .nextText('Nora is documented in the project.', 'answer-model')
    const toolProvider = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('search', { capabilityMetadata: { capabilities: ['retrieval'] } }),
        result: { hits: ['doc-1'] },
      },
    ])
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: model,
      toolProvider,
    })
    try {
      const { ownerId, botId } = await setupBot(backend)
      const submitted = await backend.executions.submitMessage({
        ownerId,
        botId,
        message: 'find and summarize nora documents',
      })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('Nora is documented in the project.')

      const plan = await backend.planStore.getByExecution(ownerId, submitted.execution.executionId)
      expect(plan?.goal).toBe('Search documents for Nora and summarize them')
      expect(plan?.intent).toBe('multi_step')
      expect(plan?.status).toBe('completed')
      expect(plan?.steps.every((step) => step.status === 'completed')).toBe(true)
      expect(plan?.steps.some((step) => step.toolId === 'search' && step.status === 'completed')).toBe(true)
      expect(toolProvider.invoked).toHaveLength(1)
      expect(toolProvider.invoked[0]?.toolId).toBe('search')
      expect(model.calls[0]?.messages[0]?.content).toMatch(/JSON/)

      const evaluations = await backend.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.planSource).toBe('model_driven')
      expect(evaluations[0]?.outcome).toBe('completed')
      expect(evaluations[0]?.executionId).toBe(submitted.execution.executionId)
    } finally {
      backend.close()
    }
  })

  it('falls back to deterministic planning when the model proposes an unpermitted tool', async () => {
    const model = new QueuedModelProvider()
      .nextText(
        JSON.stringify({ steps: [{ title: 'Shell', description: 'Run shell', toolId: 'shell_exec' }] }),
        'planner-model',
      )
      .nextText('Answer without tools.', 'answer-model')
    const toolProvider = new Phase3ToolProvider([
      { descriptor: makeToolDescriptor('search'), result: { hits: ['doc-1'] } },
      { descriptor: makeToolDescriptor('shell_exec'), result: { stdout: 'should never run' } },
    ])
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: model,
      toolProvider,
    })
    try {
      const { ownerId, botId } = await setupBot(backend)
      const submitted = await backend.executions.submitMessage({ ownerId, botId, message: 'What is Nora?' })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('Answer without tools.')
      expect(toolProvider.invoked).toHaveLength(0)

      const plan = await backend.planStore.getByExecution(ownerId, submitted.execution.executionId)
      expect(plan?.intent).toBe('answer')
      expect(plan?.steps.some((step) => step.toolId === 'shell_exec')).toBe(false)
      expect(plan?.steps.some((step) => step.toolId !== undefined)).toBe(false)

      const evaluations = await backend.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.planSource).toBe('fallback')
    } finally {
      backend.close()
    }
  })
})
