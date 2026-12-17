/**
 * AMX-NORA-FINAL-RELEASE-VERIFICATION — crash recovery over a real composition
 * restart. Covers the two mid-flight crash windows the existing suites leave
 * open: a factory application interrupted while its claim is held (`applying`)
 * and recovered through the API after a full close/reopen of the SQLite
 * backend, and a runtime execution that crashed after its tool side effect but
 * before completion, resumed through `recovery.resumeExecution` on a fresh
 * composition (the lease/outcome_unknown path is already pinned in
 * production-hardening.test.ts; this test pins the composition-level flow).
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf, type BotId, type ExecutionId } from '../domain/identifiers.js'
import { NoraError } from '../domain/errors.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { NoraFactoryApi } from '../application/api/nora-factory-api.js'
import { QueuedModelProvider, Phase3ToolProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

describe('Crash recovery — real composition restart', () => {
  it('recovers a factory apply whose claim was interrupted mid-flight, without duplicating bots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-release-factory-crash-'))
    const filePath = join(dir, 'nora.sqlite')
    try {
      const ownerId = OwnerIdOf.create()
      const first = composeSqliteBackend({ filePath, migrationsDir: MIGRATIONS })
      let executionId!: ExecutionId
      try {
        const api = new NoraFactoryApi({ factory: first.factory })
        const created = await api.handle(
          {
            method: 'POST',
            path: '/requests',
            body: {
              idempotencyKey: 'factory-crash-1',
              prompt: 'Create one analyst bot',
              mode: 'single_bot',
              explicitRoles: [{ roleKey: 'analyst', name: 'Analyst', responsibility: 'Analyzes data', required: true }],
            },
          },
          { ownerId },
        )
        expect(created.status).toBe(201)
        executionId = (created.result as { execution: { factoryExecutionId: typeof executionId } }).execution.factoryExecutionId
        // Simulate a crash while the apply claim was held: the execution is
        // left `applying` with a stale updated_at so the fresh composition's
        // recover may reclaim it, and no bot exists yet.
        await first.db
          .prepare(
            `UPDATE factory_executions SET status = 'applying', updated_at = '2026-12-01T00:00:00.000Z' WHERE execution_id = ?`,
          )
          .run(executionId)
      } finally {
        first.close()
      }

      const restarted = composeSqliteBackend({ filePath, migrationsDir: MIGRATIONS })
      try {
        const api = new NoraFactoryApi({ factory: restarted.factory })
        const recovered = await api.handle(
          { method: 'POST', path: `/executions/${executionId}/recover`, body: {} },
          { ownerId },
        )
        expect(recovered.status).toBe(200)
        expect((recovered.result as { status: string }).status).toBe('applied')

        const bots = await restarted.personalBots.listBots(ownerId, { includeArchived: true })
        expect(bots).toHaveLength(1)

        // Recovering again is idempotent and creates no second bot.
        const again = await api.handle(
          { method: 'POST', path: `/executions/${executionId}/recover`, body: {} },
          { ownerId },
        )
        expect((again.result as { status: string }).status).toBe('applied')
        expect((await restarted.personalBots.listBots(ownerId, { includeArchived: true }))).toHaveLength(1)
      } finally {
        restarted.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resumes a runtime execution that crashed while still in flight, independent of any provider error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-release-runtime-crash-'))
    const filePath = join(dir, 'nora.sqlite')
    const tools = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('search', {
          idempotent: true,
          supportsIdempotencyKey: true,
          capabilityMetadata: { capabilities: ['retrieval'] },
        }),
        result: { hits: ['doc-1'] },
      },
    ])
    const firstModel = new QueuedModelProvider()
      .nextToolCalls([{ toolId: 'search', arguments: { q: 'release notes' } }])
      .nextHang()
    try {
      const first = composeSqliteBackend({
        filePath,
        migrationsDir: MIGRATIONS,
        modelProvider: firstModel,
        toolProvider: tools,
      })
      const ownerId = OwnerIdOf.create()
      let botId!: BotId
      let sourceId!: ExecutionId
      try {
        const created = await first.personalBots.createBot({
          displayName: 'Crash Bot',
          instructions: 'You are Nora.',
          ownerId,
        })
        botId = created.bot.id
        await first.personalBots.updateConfiguration(botId, ownerId, {
          toolPermissions: [{ toolId: 'search', allowed: true }],
          changeNote: 'allow search for crash test',
        })
        const submitted = await first.executions.submitMessage({
          ownerId,
          botId,
          message: 'first search then report',
        })
        sourceId = submitted.execution.executionId
        // The tool side effect completes and the runtime hangs on the follow-up
        // model call — the crash window (no provider error involved).
        const deadline = Date.now() + 3000
        while (firstModel.calls.length < 2) {
          if (Date.now() > deadline) throw new Error('timed out waiting for the follow-up model call')
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        expect(tools.invoked).toHaveLength(1)
        const midFlight = await first.executionStore.get(sourceId, ownerId)
        expect(midFlight?.status).not.toBe('failed')
      } finally {
        first.close()
      }

      // Fresh composition over the same SQLite file — the hung execution is
      // still non-terminal and the completed tool invocation is durable.
      const freshTools = new Phase3ToolProvider([
        {
          descriptor: makeToolDescriptor('search', {
            idempotent: true,
            supportsIdempotencyKey: true,
            capabilityMetadata: { capabilities: ['retrieval'] },
          }),
          result: { hits: ['doc-1'] },
        },
      ])
      const restarted = composeSqliteBackend({
        filePath,
        migrationsDir: MIGRATIONS,
        modelProvider: new QueuedModelProvider().nextText('Recovered after restart.'),
        toolProvider: freshTools,
      })
      try {
        const recovered = await restarted.recovery.recoverAfterRestart(ownerId)
        expect(recovered.map((record) => record.executionId)).toContain(sourceId)
        const source = await restarted.executionStore.get(sourceId, ownerId)
        expect(source?.status).toBe('cancelled')

        const resumed = await restarted.recovery.resumeExecution({ ownerId, executionId: sourceId })
        expect(resumed.replayed).toBe(false)
        expect(resumed.execution.parentExecutionId).toBe(sourceId)
        expect(resumed.execution.lineageRootId).toBe(sourceId)
        const done = await restarted.executions.waitForExecution(resumed.execution.executionId, ownerId, {
          timeoutMs: 3000,
        })
        expect(done.status).toBe('completed')
        expect(done.outputSummary).toBe('Recovered after restart.')
        // The already-succeeded side effect was replayed from the durable
        // invocation record, never re-executed on the fresh provider.
        expect(freshTools.invoked).toHaveLength(0)
        const invocations = await restarted.toolInvocationStore.listByLineageRoot(ownerId, sourceId)
        expect(invocations).toHaveLength(1)
        expect(invocations[0]?.status).toBe('succeeded')
      } finally {
        restarted.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails an execution on provider failure rather than hiding it behind fallback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-release-provider-failure-'))
    const filePath = join(dir, 'nora.sqlite')
    const tools = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('search', { capabilityMetadata: { capabilities: ['retrieval'] } }),
        result: { hits: ['doc-1'] },
      },
    ])
    try {
      const backend = composeSqliteBackend({
        filePath,
        migrationsDir: MIGRATIONS,
        modelProvider: new QueuedModelProvider()
          .nextToolCalls([{ toolId: 'search', arguments: { q: 'release notes' } }])
          .nextError(new NoraError({ category: 'provider_error', message: 'provider unavailable' })),
        toolProvider: tools,
      })
      try {
        const ownerId = OwnerIdOf.create()
        const created = await backend.personalBots.createBot({
          displayName: 'Provider Failure Bot',
          instructions: 'You are Nora.',
          ownerId,
        })
        await backend.personalBots.updateConfiguration(created.bot.id, ownerId, {
          toolPermissions: [{ toolId: 'search', allowed: true }],
          changeNote: 'allow search',
        })
        const submitted = await backend.executions.submitMessage({
          ownerId,
          botId: created.bot.id,
          message: 'first search then report',
        })
        const failed = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, {
          timeoutMs: 3000,
        })
        expect(failed.status).toBe('failed')
        expect(tools.invoked).toHaveLength(1)
      } finally {
        backend.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
