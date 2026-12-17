/**
 * AMX-NORA-FINAL-RELEASE-VERIFICATION — Runtime Intelligence full-path E2E.
 * Covers the release requirements that the existing suites did not: the
 * plain-answer path (no planner, no tool calls), validated-skill recall into
 * runtime context, cross-run experience (lesson) reuse, resilient fallback
 * when the model provider fails, and evidence that plan/evaluation/experience
 * rows are persisted in the real SQLite store and survive composition restart.
 */

import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf, type BotId, type ExecutionId } from '../domain/identifiers.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { QueuedModelProvider, Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

const SEARCH_PLAN = JSON.stringify({
  intent: 'multi_step',
  goal: 'Search documents for release notes and summarize them',
  summary: 'Search then summarize',
  steps: [
    { title: 'Search docs', description: 'Search project docs', toolId: 'search' },
    { title: 'Summarize', description: 'Summarize the results' },
  ],
  rationale: 'Retrieval before answering',
})

function makeTools(): Phase3ToolProvider {
  return new Phase3ToolProvider([
    {
      descriptor: makeToolDescriptor('search', { capabilityMetadata: { capabilities: ['retrieval'] } }),
      result: { hits: ['doc-1'] },
    },
  ])
}

async function setupBot(backend: ComposedSqliteBackend, planningMode: 'deterministic' | 'model_driven' = 'model_driven') {
  const ownerId = OwnerIdOf.create()
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName: 'Release Bot',
    instructions: 'You are Nora.',
  })
  await backend.personalBots.updateConfiguration(created.bot.id, ownerId, {
    toolPermissions: [{ toolId: 'search', allowed: true }],
    changeNote: 'release e2e tool permission',
  })
  await backend.botIntelligenceProfiles.create(ownerId, created.bot.id, {
    planningPolicy: { mode: planningMode, maxSteps: 4 },
    executionBudget: { maxSteps: 4, maxToolCalls: 2 },
  })
  return { ownerId, botId: created.bot.id, agentId: created.bot.agentId }
}

describe('Runtime Intelligence — full path over real SQLite composition', () => {
  it('completes a plain answer without planning or tool calls and records the evaluation', async () => {
    const model = new QueuedModelProvider().nextText('The capital of France is Paris.', 'answer-model')
    const tools = makeTools()
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: model,
      toolProvider: tools,
    })
    try {
      const { ownerId, botId } = await setupBot(backend, 'deterministic')
      const submitted = await backend.executions.submitMessage({
        ownerId,
        botId,
        message: 'What is the capital of France?',
      })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('The capital of France is Paris.')
      expect(tools.invoked).toHaveLength(0)

      const plan = await backend.planStore.getByExecution(ownerId, submitted.execution.executionId)
      expect(plan?.intent).toBe('answer')

      const evaluations = await backend.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.planSource).toBe('deterministic')
      expect(evaluations[0]?.outcome).toBe('completed')
      expect(evaluations[0]?.executionId).toBe(submitted.execution.executionId)
    } finally {
      backend.close()
    }
  })

  it('recalls only validated skills into runtime context and excludes drafts', async () => {
    const model = new QueuedModelProvider().nextText('Answered with the skill.', 'answer-model')
    const tools = makeTools()
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: model,
      toolProvider: tools,
    })
    try {
      const { ownerId, botId, agentId } = await setupBot(backend)
      const validated = await backend.skills.create({
        ownerId,
        name: 'release-summarizer',
        description: 'Summarize release notes',
        instructions: 'Summarize the release notes step by step.',
      })
      await backend.skills.validate(validated.skillId, ownerId)
      await backend.skills.create({
        ownerId,
        name: 'draft-summarizer',
        description: 'Draft skill for release notes',
        instructions: 'Not validated yet.',
      })

      const profile = await backend.botIntelligence.resolveProfile(ownerId, botId)
      expect(profile).not.toBeNull()
      const context = await backend.botIntelligence.retrieveBotContext({
        ownerId,
        agentId,
        botId,
        query: 'summarize release notes',
      })
      expect(context.skills.map((skill) => skill.name)).toEqual(['release-summarizer'])

      const submitted = await backend.executions.submitMessage({
        ownerId,
        botId,
        message: 'summarize the release notes please',
      })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')

      // The validated skill reached the runtime: the evaluation records the
      // recalled skill refs, and the draft never appears anywhere.
      const evaluations = await backend.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.metrics.skillRefs).toContain('release-summarizer')
      expect(evaluations[0]?.metrics.skillRefs).not.toContain('draft-summarizer')
    } finally {
      backend.close()
    }
  })

  it('reuses a prior run’s experience as a lesson in the next run', async () => {
    const tools = makeTools()
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: new QueuedModelProvider()
        .nextText(SEARCH_PLAN, 'planner-model')
        .nextToolCalls([{ toolId: 'search', arguments: { q: 'release notes' } }])
        .nextText('Summarized from the docs.', 'answer-model')
        .nextText('Another summarized answer.', 'answer-model-2'),
      toolProvider: tools,
    })
    try {
      const { ownerId, botId, agentId } = await setupBot(backend)

      const first = await backend.executions.submitMessage({ ownerId, botId, message: 'search and summarize release notes' })
      const firstDone = await backend.executions.waitForExecution(first.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(firstDone.status).toBe('completed')
      expect(tools.invoked).toHaveLength(1)

      // A distinct manual lesson (no executionId — the runtime already
      // recorded its own 'Completed: …' experience for that execution).
      await backend.experiences.record({
        ownerId,
        botId,
        taskSummary: 'search and summarize release notes',
        outcome: 'completed',
        lesson: 'Always search project docs before answering release questions.',
      })

      const second = await backend.executions.submitMessage({ ownerId, botId, message: 'summarize release notes again' })
      const secondDone = await backend.executions.waitForExecution(second.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(secondDone.status).toBe('completed')

      const lessons = await backend.experiences.retrieveLessons({ ownerId, botId, query: 'summarize release notes' })
      expect(lessons.length).toBeGreaterThanOrEqual(1)

      // The recorded experience reaches the next run's assembled context.
      const context = await backend.botIntelligence.retrieveBotContext({
        ownerId,
        agentId,
        botId,
        query: 'summarize release notes',
      })
      expect(context.lessons.some((lesson) => lesson.includes('untrusted reference data'))).toBe(true)
      expect(
        context.lessons.some((lesson) => lesson.includes('Always search project docs before answering release questions.')),
      ).toBe(true)
    } finally {
      backend.close()
    }
  })

  it('falls back to deterministic planning when the model provider fails and still completes', async () => {
    const tools = makeTools()
    const backend = composeSqliteBackend({
      filePath: ':memory:',
      migrationsDir: MIGRATIONS,
      modelProvider: new QueuedModelProvider().nextError(new Error('provider outage')),
      toolProvider: tools,
    })
    try {
      const { ownerId, botId } = await setupBot(backend)
      const submitted = await backend.executions.submitMessage({
        ownerId,
        botId,
        message: 'What is the capital of France?',
      })
      const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(tools.invoked).toHaveLength(0)

      const evaluations = await backend.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.planSource).toBe('fallback')
    } finally {
      backend.close()
    }
  })

  it('persists plan, evaluations and experiences so a restart of the composition can read them', async () => {
    const filePath = `/tmp/nora-release-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    const tools = makeTools()
    const model = new QueuedModelProvider()
      .nextText(SEARCH_PLAN, 'planner-model')
      .nextToolCalls([{ toolId: 'search', arguments: { q: 'release notes' } }])
      .nextText('Persisted answer.', 'answer-model')
    const first = composeSqliteBackend({ filePath, migrationsDir: MIGRATIONS, modelProvider: model, toolProvider: tools })
    let ownerId!: ReturnType<typeof OwnerIdOf.create>
    let botId!: BotId
    let executionId!: ExecutionId
    try {
      const ids = await setupBot(first)
      ownerId = ids.ownerId
      botId = ids.botId
      const submitted = await first.executions.submitMessage({ ownerId, botId, message: 'search and summarize release notes' })
      const done = await first.executions.waitForExecution(submitted.execution.executionId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      executionId = submitted.execution.executionId
    } finally {
      first.close()
    }

    const second = composeSqliteBackend({ filePath, migrationsDir: MIGRATIONS })
    try {
      const plan = await second.planStore.getByExecution(ownerId, executionId)
      expect(plan?.intent).toBe('multi_step')
      expect(plan?.status).toBe('completed')

      const evaluations = await second.botIntelligenceStore.listEvaluations(ownerId, { botId })
      expect(evaluations).toHaveLength(1)
      expect(evaluations[0]?.planSource).toBe('model_driven')

      const experiences = await second.experiences.list(ownerId, { botId, limit: 10 })
      expect(experiences.length).toBeGreaterThanOrEqual(1)
      const persisted = await second.executionStore.get(executionId, ownerId)
      expect(persisted?.status).toBe('completed')
    } finally {
      second.close()
    }
  })
})
