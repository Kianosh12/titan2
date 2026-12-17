import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  AgentIdOf,
  BotIdOf,
  EventIdOf,
  ExecutionIdOf,
  ExperienceIdOf,
  OwnerIdOf,
  type ExecutionId,
  type OwnerId,
} from '../domain/identifiers.js'
import { NoraError } from '../domain/errors.js'
import { digestText, toolInvocationKeyOf } from '../domain/tools/tool-invocation.js'
import type { EventEnvelope } from '../domain/events/domain-events.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import {
  InMemoryEventRecordStore,
  InMemoryExecutionStore,
} from '../infrastructure/persistence/in-memory-stores.js'
import { EventRetentionService } from '../application/execution/event-retention-service.js'
import { selectToolsForRequest, decomposeTask } from '../engine/intelligence/planner.js'
import { createExecutionPlan, nextPendingPlanStep, validateExecutionPlan } from '../domain/intelligence/plan.js'
import { DEFAULT_EXECUTION_BUDGET } from '../domain/intelligence/budget.js'
import { QueuedModelProvider, Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

function makeBackend(
  modelProvider?: QueuedModelProvider,
  toolProvider?: Phase3ToolProvider,
  filePath = ':memory:',
): ComposedSqliteBackend {
  return composeSqliteBackend({
    filePath,
    migrationsDir: MIGRATIONS,
    ...(modelProvider !== undefined && { modelProvider }),
    ...(toolProvider !== undefined && { toolProvider }),
  })
}

async function setupBot(backend: ComposedSqliteBackend, ownerId: OwnerId = OwnerIdOf.create()) {
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName: 'Hardening Bot',
    instructions: 'You are Nora.',
  })
  return { ownerId, botId: created.bot.id, agentId: created.bot.agentId }
}

function makeEvent(
  ownerId: OwnerId,
  type: EventEnvelope['type'],
  occurredAt: string,
  executionId?: ExecutionId,
): EventEnvelope {
  return {
    eventId: EventIdOf.create(),
    type,
    occurredAt,
    schemaVersion: 1,
    ownerId,
    ...(executionId !== undefined && { executionId }),
    payload: {},
  }
}

describe('Production hardening — durable tool invocations', () => {
  it('claims atomically, replays succeeded results, and never auto-runs ambiguous non-idempotent calls', async () => {
    const backend = makeBackend()
    try {
      const owner = OwnerIdOf.create()
      const otherOwner = OwnerIdOf.create()
      const execution = ExecutionIdOf.create()
      const resumedExecution = ExecutionIdOf.create()
      const root = ExecutionIdOf.create()
      const base = {
        ownerId: owner,
        executionId: execution,
        lineageRootId: root,
        planStepId: 'step-1',
        toolId: 'send-email',
        idempotencyKey: 'key-1',
        argsDigest: 'digest-1',
        now: '2026-12-16T00:00:00.000Z',
      }
      const first = await backend.toolInvocationStore.claim({ ...base, idempotent: false })
      expect(first.claimed).toBe(true)
      expect(first.record.status).toBe('running')

      // Crashed before completion: a resume must classify it unknown, not re-run it.
      const second = await backend.toolInvocationStore.claim({
        ...base,
        executionId: resumedExecution,
        idempotent: false,
      })
      expect(second.claimed).toBe(false)
      expect(second.record.status).toBe('outcome_unknown')
      expect(await backend.toolInvocationStore.getByKey(otherOwner, 'key-1')).toBeNull()

      // Idempotent calls may be reclaimed inside the same execution once the
      // active lease expires, then replay.
      const replay = await backend.toolInvocationStore.claim({
        ...base,
        idempotencyKey: 'key-2',
        idempotent: true,
      })
      expect(replay.claimed).toBe(true)
      const duplicateWhileActive = await backend.toolInvocationStore.claim({
        ...base,
        idempotencyKey: 'key-2',
        idempotent: true,
      })
      expect(duplicateWhileActive.claimed).toBe(false)
      expect(duplicateWhileActive.record.status).toBe('running')
      const retry = await backend.toolInvocationStore.claim({
        ...base,
        idempotencyKey: 'key-2',
        idempotent: true,
        now: '2026-12-16T00:00:31.000Z',
      })
      expect(retry.claimed).toBe(true)
      expect(retry.record.attempt).toBe(2)
      expect(retry.fencingToken).toBe(2)
      await backend.toolInvocationStore.complete(owner, retry.record.invocationId, {
        status: 'succeeded',
        result: { ok: true },
        now: '2026-12-16T00:00:32.000Z',
        fencingToken: retry.fencingToken!,
      })
      const replayed = await backend.toolInvocationStore.claim({
        ...base,
        executionId: resumedExecution,
        idempotencyKey: 'key-2',
        idempotent: true,
      })
      expect(replayed.claimed).toBe(false)
      expect(replayed.record.status).toBe('succeeded')
      expect(replayed.record.result).toEqual({ ok: true })

      // A recorded failure of a non-idempotent call is replayed across resumes.
      const failedClaim = await backend.toolInvocationStore.claim({
        ...base,
        idempotencyKey: 'key-3',
        idempotent: false,
      })
      await backend.toolInvocationStore.complete(owner, failedClaim.record.invocationId, {
        status: 'failed',
        error: { category: 'tool_error', code: 'NORA_TOOL_FAILED', message: 'failed once' },
        now: '2026-12-16T00:00:02.000Z',
        fencingToken: failedClaim.fencingToken!,
      })
      const failedReplay = await backend.toolInvocationStore.claim({
        ...base,
        executionId: resumedExecution,
        idempotencyKey: 'key-3',
        idempotent: false,
      })
      expect(failedReplay.claimed).toBe(false)
      expect(failedReplay.record.status).toBe('failed')
      expect(failedReplay.record.error?.message).toBe('failed once')
    } finally {
      backend.close()
    }
  })
})

describe('Production hardening — resume lineage and replay', () => {
  it('replays a completed tool on resume without re-invoking the provider and keeps a traversable lineage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-hardening-'))
    const filePath = join(dir, 'nora.sqlite')
    try {
      const toolProvider = new Phase3ToolProvider([
        {
          descriptor: makeToolDescriptor('search', {
            idempotent: true,
            supportsIdempotencyKey: true,
            capabilityMetadata: { capabilities: ['retrieval'] },
          }),
          result: { hits: ['doc-1'] },
        },
      ])
      const failingModel = new QueuedModelProvider()
        .nextToolCalls([{ toolId: 'search', arguments: { q: 'nora' } }])
        .nextError(new NoraError({ category: 'provider_error', message: 'provider unavailable' }))
      const first = makeBackend(failingModel, toolProvider, filePath)
      const { ownerId, botId, agentId } = await setupBot(first)
      await first.personalBots.updateConfiguration(botId, ownerId, {
        toolPermissions: [{ toolId: 'search', allowed: true }],
        changeNote: 'allow search',
      })
      const submitted = await first.executions.submitMessage({
        ownerId,
        botId,
        message: 'first search documents then summarize them',
      })
      const failed = await first.executions.waitForExecution(submitted.execution.executionId, ownerId, {
        timeoutMs: 3000,
      })
      expect(failed.status).toBe('failed')
      expect(toolProvider.invoked).toHaveLength(1)
      const sourceId = submitted.execution.executionId
      const sourceRecord = await first.executionStore.get(sourceId, ownerId)
      expect(sourceRecord?.resumeGeneration).toBe(0)
      expect(sourceRecord?.lineageRootId).toBe(sourceId)

      const invocationsBefore = await first.toolInvocationStore.listByLineageRoot(ownerId, sourceId)
      expect(invocationsBefore).toHaveLength(1)
      expect(invocationsBefore[0]?.status).toBe('succeeded')
      expect(invocationsBefore[0]?.result).toEqual({ hits: ['doc-1'] })

      // Simulate a crash after the tool completed but before the plan step
      // checkpoint was saved: put the tool step back to pending.
      const sourcePlan = await first.planStore.getByExecution(ownerId, sourceId)
      expect(sourcePlan).not.toBeNull()
      const rewound = {
        ...sourcePlan!,
        status: 'active' as const,
        revision: sourcePlan!.revision + 1,
        updatedAt: '2026-12-16T00:00:00.000Z',
        steps: sourcePlan!.steps.map((step) => {
          if (step.toolId !== 'search') return step
          const { error: _e, startedAt: _s, finishedAt: _f, outputSummary: _o, ...rest } = step
          return { ...rest, status: 'pending' as const }
        }),
      }
      await first.planStore.save(rewound)
      first.close()

      const restoredModel = new QueuedModelProvider()
        .nextToolCalls([{ toolId: 'search', arguments: { q: 'nora' } }])
        .nextText('Resumed final answer')
      const restarted = makeBackend(restoredModel, toolProvider, filePath)
      const resumed = await restarted.recovery.resumeExecution({ ownerId, executionId: sourceId })
      expect(resumed.replayed).toBe(false)
      const resumedId = resumed.execution.executionId
      expect(resumed.execution.parentExecutionId).toBe(sourceId)
      expect(resumed.execution.resumedFromExecutionId).toBe(sourceId)
      expect(resumed.execution.resumeGeneration).toBe(1)
      expect(resumed.execution.lineageRootId).toBe(sourceId)
      const done = await restarted.executions.waitForExecution(resumedId, ownerId, { timeoutMs: 3000 })
      expect(done.status).toBe('completed')
      expect(done.outputSummary).toBe('Resumed final answer')
      // The stored invocation result was replayed; the provider ran once only.
      expect(toolProvider.invoked).toHaveLength(1)

      const sourceAfter = await restarted.executionStore.get(sourceId, ownerId)
      expect(sourceAfter?.status).toBe('failed')

      // Repeating the same resume is idempotent.
      const replay = await restarted.recovery.resumeExecution({ ownerId, executionId: sourceId })
      expect(replay.replayed).toBe(true)
      expect(replay.execution.executionId).toBe(resumedId)

      // Resuming the resumed execution extends the same lineage.
      restarted.close()
      const secondModel = new QueuedModelProvider().nextText('Second resume answer')
      const third = makeBackend(secondModel, toolProvider, filePath)
      const secondResume = await third.recovery.resumeExecution({ ownerId, executionId: resumedId })
      expect(secondResume.execution.resumeGeneration).toBe(2)
      expect(secondResume.execution.parentExecutionId).toBe(resumedId)
      expect(secondResume.execution.lineageRootId).toBe(sourceId)
      const secondDone = await third.executions.waitForExecution(secondResume.execution.executionId, ownerId, {
        timeoutMs: 3000,
      })
      expect(secondDone.status).toBe('completed')
      const chain = (await third.executionStore.listByLineageRoot?.(ownerId, sourceId)) ?? []
      expect(chain.map((record) => record.executionId)).toEqual([
        sourceId,
        resumedId,
        secondResume.execution.executionId,
      ])
      expect(chain.map((record) => record.resumeGeneration ?? 0)).toEqual([0, 1, 2])
      expect(chain.every((record) => record.ownerId === ownerId && record.agentId === agentId)).toBe(true)

      const otherOwner = OwnerIdOf.create()
      expect(await third.executionStore.listByLineageRoot?.(otherOwner, sourceId)).toEqual([])
      await expect(
        third.recovery.resumeExecution({ ownerId: otherOwner, executionId: sourceId }),
      ).rejects.toThrow()
      third.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to auto-run a non-idempotent tool left ambiguous by a crash', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-hardening-crash-'))
    const filePath = join(dir, 'nora.sqlite')
    try {
      const toolProvider = new Phase3ToolProvider([
        {
          descriptor: makeToolDescriptor('charge-card', { capabilityMetadata: { capabilities: ['billing'] } }),
          result: { charged: true },
        },
      ])
      const failingModel = new QueuedModelProvider()
        .nextToolCalls([{ toolId: 'charge-card', arguments: { q: '100' } }])
        .nextError(new NoraError({ category: 'provider_error', message: 'provider unavailable' }))
      const first = makeBackend(failingModel, toolProvider, filePath)
      const { ownerId, botId } = await setupBot(first)
      await first.personalBots.updateConfiguration(botId, ownerId, {
        toolPermissions: [{ toolId: 'charge-card', allowed: true }],
        changeNote: 'allow charge',
      })
      const submitted = await first.executions.submitMessage({
        ownerId,
        botId,
        message: 'first charge-card then report',
      })
      const failed = await first.executions.waitForExecution(submitted.execution.executionId, ownerId, {
        timeoutMs: 3000,
      })
      expect(failed.status).toBe('failed')
      expect(toolProvider.invoked).toHaveLength(1)
      const sourceId = submitted.execution.executionId

      // Simulate a process crash after the side effect but before completion
      // was recorded: the invocation remains in `running`.
      const pendingPlan = await first.planStore.getByExecution(ownerId, sourceId)
      const toolStep = pendingPlan?.steps.find((step) => step.toolId === 'charge-card')
      expect(toolStep).toBeDefined()
      const argsDigest = digestText(JSON.stringify({ q: '100' }))
      const key = toolInvocationKeyOf({
        lineageRootId: sourceId,
        planStepId: toolStep!.stepId,
        toolId: 'charge-card',
        argsDigest,
      })
      const existing = await first.toolInvocationStore.getByKey(ownerId, key)
      expect(existing?.status).toBe('succeeded')
      first.db
        .prepare(`UPDATE tool_invocations SET status = 'running', result_json = NULL, completed_at = NULL WHERE invocation_id = ?`)
        .run(existing!.invocationId)
      await first.planStore.save({
        ...pendingPlan!,
        status: 'active',
        revision: pendingPlan!.revision + 1,
        updatedAt: '2026-12-16T00:00:00.000Z',
        steps: pendingPlan!.steps.map((step) => {
          if (step.toolId !== 'charge-card') return step
          const { error: _e, startedAt: _s, finishedAt: _f, outputSummary: _o, ...rest } = step
          return { ...rest, status: 'pending' as const }
        }),
      })
      first.close()

      const freshToolProvider = new Phase3ToolProvider([
        {
          descriptor: makeToolDescriptor('charge-card', { capabilityMetadata: { capabilities: ['billing'] } }),
          result: { charged: true },
        },
      ])
      const crashModel = new QueuedModelProvider()
        .nextToolCalls([{ toolId: 'charge-card', arguments: { q: '100' } }])
        .nextError(new NoraError({ category: 'provider_error', message: 'still unavailable' }))
      const restarted = makeBackend(crashModel, freshToolProvider, filePath)
      const resumed = await restarted.recovery.resumeExecution({ ownerId, executionId: sourceId })
      const done = await restarted.executions.waitForExecution(resumed.execution.executionId, ownerId, {
        timeoutMs: 3000,
      })
      expect(done.status).toBe('failed')
      expect(done.outputSummary ?? null).toBeNull()
      expect(freshToolProvider.invoked).toHaveLength(0)
      const invocation = await restarted.toolInvocationStore.getByKey(ownerId, key)
      expect(invocation?.status).toBe('outcome_unknown')
      restarted.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Production hardening — experience uniqueness', () => {
  it('keeps at most one valid experience per owner and execution idempotently', async () => {
    const backend = makeBackend()
    try {
      const owner = OwnerIdOf.create()
      const bot = BotIdOf.create()
      const executionId = ExecutionIdOf.create()
      const first = await backend.experiences.record({
        ownerId: owner,
        botId: bot,
        executionId,
        taskSummary: 'search docs',
        outcome: 'completed',
        lesson: 'first lesson',
      })
      const second = await backend.experiences.record({
        ownerId: owner,
        botId: bot,
        executionId,
        taskSummary: 'search docs',
        outcome: 'completed',
        lesson: 'duplicate lesson',
      })
      expect(second.experienceId).toBe(first.experienceId)
      expect(second.lesson).toBe('first lesson')
      expect(await backend.experiences.list(owner)).toHaveLength(1)
      expect(await backend.intelligenceStore.getExperienceByExecution(owner, executionId)).toMatchObject({
        experienceId: first.experienceId,
      })
      expect(await backend.intelligenceStore.getExperienceByExecution(OwnerIdOf.create(), executionId)).toBeNull()

      // A direct duplicate insert is ignored; the first valid record wins.
      await backend.intelligenceStore.saveExperience({
        ...first,
        experienceId: ExperienceIdOf.create(),
        lesson: 'concurrent duplicate',
      })
      expect(await backend.experiences.list(owner)).toHaveLength(1)

      const otherExecution = ExecutionIdOf.create()
      const third = await backend.experiences.record({
        ownerId: owner,
        botId: bot,
        executionId: otherExecution,
        taskSummary: 'notify user',
        outcome: 'failed',
        lesson: 'second lesson',
      })
      expect(third.experienceId).not.toBe(first.experienceId)
      expect(await backend.experiences.list(owner)).toHaveLength(2)
    } finally {
      backend.close()
    }
  })
})

describe('Production hardening — event retention', () => {
  it('prunes expired events in owner-scoped batches while protecting audit, active executions and recent events', async () => {
    const backend = makeBackend()
    try {
      const { ownerId: owner, agentId } = await setupBot(backend)
      const otherOwner = OwnerIdOf.create()
      const active = await backend.engine.createExecution({
        ownerId: owner,
        agentId,
        input: { message: 'active work' },
      })
      const old = '2020-01-01T00:00:00.000Z'
      const nowIso = '2026-12-16T00:00:00.000Z'
      const appended = [
        makeEvent(owner, 'tool.invoked', old, ExecutionIdOf.create()),
        makeEvent(owner, 'model.invoked', old),
        makeEvent(owner, 'model.invoked', old),
        makeEvent(owner, 'execution.completed', old),
        makeEvent(owner, 'plan.updated', old),
        makeEvent(owner, 'tool.invoked', old, active.executionId),
        makeEvent(owner, 'tool.invoked', nowIso),
      ]
      const otherEvent = makeEvent(otherOwner, 'model.invoked', old)
      for (const event of appended) await backend.eventRecordStore.append(event)
      await backend.eventRecordStore.append(otherEvent)
      const appendedIds = new Set(appended.map((event) => event.eventId))
      const ownEvents = async () =>
        (await backend.eventRecordStore.listByOwner(owner)).filter((event) => appendedIds.has(event.eventId))

      const policy = { maxAgeMs: 30 * 24 * 60 * 60 * 1000, batchSize: 1 }
      const dry = await backend.eventRetention.applyRetention({ ownerId: owner, policy, dryRun: true, now: () => nowIso })
      expect(dry.dryRun).toBe(true)
      expect(dry.eligible).toBe(3)
      expect(dry.deleted).toBe(0)
      expect(dry.protectedAudit).toBe(2)
      expect(dry.protectedActiveExecution).toBe(1)
      expect(await ownEvents()).toHaveLength(7)

      const applied = await backend.eventRetention.applyRetention({ ownerId: owner, policy, now: () => nowIso })
      expect(applied.eligible).toBe(3)
      expect(applied.deleted).toBe(3)
      expect(applied.batches).toBeGreaterThanOrEqual(3)
      const remaining = await ownEvents()
      expect(remaining.map((event) => event.type).sort()).toEqual([
        'execution.completed',
        'plan.updated',
        'tool.invoked',
        'tool.invoked',
      ])
      expect(remaining.some((event) => event.executionId === active.executionId)).toBe(true)
      expect(remaining.some((event) => event.occurredAt === nowIso)).toBe(true)

      // Idempotent re-run deletes nothing; other owners are untouched.
      const again = await backend.eventRetention.applyRetention({ ownerId: owner, policy, now: () => nowIso })
      expect(again.deleted).toBe(0)
      expect((await backend.eventRecordStore.listByOwner(otherOwner)).some((event) => event.eventId === otherEvent.eventId)).toBe(true)
      await expect(
        backend.eventRetention.applyRetention({ ownerId: owner, policy: { maxAgeMs: -1 } }),
      ).rejects.toThrow()
    } finally {
      backend.close()
    }
  })

  it('works over the in-memory event store and validates batch limits', async () => {
    const owner = OwnerIdOf.create()
    const events = new InMemoryEventRecordStore()
    const executions = new InMemoryExecutionStore()
    const service = new EventRetentionService({ eventStore: events, executionStore: executions })
    const nowIso = '2026-12-16T00:00:00.000Z'
    const old = '2020-01-01T00:00:00.000Z'
    await events.append(makeEvent(owner, 'tool.invoked', old))
    await events.append(makeEvent(owner, 'model.invoked', old))
    await events.append(makeEvent(owner, 'execution.failed', old))
    const result = await service.applyRetention({
      ownerId: owner,
      policy: { maxAgeMs: 1000, batchSize: 500 },
      now: () => nowIso,
    })
    expect(result.deleted).toBe(2)
    expect(result.protectedAudit).toBe(1)
    expect(await events.listByOwner(owner)).toHaveLength(1)
    await expect(
      service.applyRetention({ ownerId: owner, policy: { maxAgeMs: 1000, batchSize: 0 } }),
    ).rejects.toThrow()
  })
})

describe('Production hardening — planner capability boundary', () => {
  const search = makeToolDescriptor('search', {
    name: 'search',
    description: 'search documents',
    capabilityMetadata: { capabilities: ['retrieval'] },
  })
  const notify = makeToolDescriptor('notify', { name: 'notify', description: 'notify user' })
  const duplicateSearch = makeToolDescriptor('search', { name: 'search duplicate', description: 'dup' })

  it('selects only permitted, unique tools deterministically within the tool budget', () => {
    const selected = selectToolsForRequest('search documents for nora', [search, notify, duplicateSearch], 1)
    expect(selected.map((tool) => tool.toolId)).toEqual(['search'])
    expect(selectToolsForRequest('search documents for nora', [search, notify], 0)).toEqual([])
    expect(selectToolsForRequest('search documents', [search])).toEqual([search])
    expect(selectToolsForRequest('search documents', [search])).toEqual([search])
    expect(decomposeTask('first search documents then notify user', [search, notify])).toEqual(
      decomposeTask('first search documents then notify user', [search, notify]),
    )
    const analysis = decomposeTask('first search documents then notify user', [search, notify, duplicateSearch])
    const toolIds = analysis.steps.flatMap((step) => (step.toolId === undefined ? [] : [step.toolId]))
    expect(new Set(toolIds).size).toBe(toolIds.length)
    expect(toolIds.every((id) => ['search', 'notify'].includes(id))).toBe(true)
    const plan = createExecutionPlan({
      ownerId: OwnerIdOf.create(),
      executionId: ExecutionIdOf.create(),
      agentId: AgentIdOf.create(),
      goal: analysis.goal,
      intent: analysis.intent,
      budget: DEFAULT_EXECUTION_BUDGET,
      steps: analysis.steps,
      now: new Date().toISOString(),
    })
    validateExecutionPlan(plan)
    expect(nextPendingPlanStep(plan)?.dependsOn).toEqual([])
  })
})
