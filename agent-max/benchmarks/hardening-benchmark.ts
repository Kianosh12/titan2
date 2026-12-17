import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { NoraError } from '../domain/errors.js'
import type { EventEnvelope, NoraEventType } from '../domain/events/domain-events.js'
import {
  AgentIdOf,
  EventIdOf,
  ExecutionIdOf,
  OwnerIdOf,
  type OwnerId,
} from '../domain/identifiers.js'
import type {
  ModelInvocationRequest,
  ModelInvocationResult,
  ModelProvider,
} from '../engine/contracts/model-provider.js'
import { normalizeProviderError } from '../engine/contracts/model-provider.js'
import type { ToolDescriptor, ToolInvocation, ToolInvocationResult, ToolProvider } from '../engine/contracts/tool-provider.js'
import { composeSqliteBackend, type ComposedSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'

const MIGRATIONS_DIR = process.argv[2] ?? join(process.cwd(), 'migrations')

interface Sample {
  readonly ms: number
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

function summarize(samples: readonly Sample[]) {
  const values = samples.map((sample) => sample.ms)
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    count: values.length,
    p50_ms: round(percentile(values, 50)),
    p95_ms: round(percentile(values, 95)),
    mean_ms: values.length === 0 ? 0 : round(total / values.length),
    max_ms: values.length === 0 ? 0 : round(Math.max(...values)),
  }
}

async function timed<T>(samples: Sample[], fn: () => Promise<T> | T): Promise<T> {
  const started = performance.now()
  const result = await fn()
  samples.push({ ms: performance.now() - started })
  return result
}

type QueueEntry =
  | { readonly kind: 'text'; readonly content: string }
  | { readonly kind: 'tool'; readonly toolId: string; readonly args: unknown }
  | { readonly kind: 'error'; readonly message: string }

class LocalModelProvider implements ModelProvider {
  readonly providerId = 'local-benchmark-model'
  readonly calls: ModelInvocationRequest[] = []
  private readonly queue: QueueEntry[] = []

  enqueueText(content: string): void {
    this.queue.push({ kind: 'text', content })
  }

  enqueueToolCall(toolId: string, args: unknown): void {
    this.queue.push({ kind: 'tool', toolId, args })
  }

  enqueueError(message: string): void {
    this.queue.push({ kind: 'error', message })
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    this.calls.push(request)
    if (request.signal?.aborted === true) {
      throw new NoraError({ category: 'cancellation', message: 'aborted before benchmark invoke', executionId: request.executionId })
    }
    const entry = this.queue.shift() ?? { kind: 'text' as const, content: 'ok' }
    const base = {
      modelId: request.modelId ?? 'local-benchmark-model-1',
      usage: { inputTokens: 1, outputTokens: 1 },
      durationMs: 0,
    }
    if (entry.kind === 'error') {
      throw new NoraError({ category: 'provider_error', message: entry.message, executionId: request.executionId })
    }
    if (entry.kind === 'tool') {
      return {
        ...base,
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [{ toolId: entry.toolId, arguments: entry.args }],
      }
    }
    return { ...base, content: entry.content, finishReason: 'stop' }
  }

  normalizeError(error: unknown, executionId?: Parameters<ModelProvider['normalizeError']>[1]): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

class LocalToolProvider implements ToolProvider {
  readonly providerId = 'local-benchmark-tools'
  readonly invoked: ToolInvocation[] = []
  private readonly descriptor: ToolDescriptor

  constructor(toolId: string) {
    this.descriptor = {
      toolId,
      name: toolId,
      description: `${toolId} local benchmark tool`,
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string' } },
        required: ['q'],
      },
      idempotent: true,
      supportsIdempotencyKey: true,
    }
  }

  listTools(): readonly ToolDescriptor[] {
    return [this.descriptor]
  }

  async invoke(call: ToolInvocation): Promise<ToolInvocationResult> {
    this.invoked.push(call)
    return { ok: true, output: { hits: ['bench'] }, durationMs: 0 }
  }

  normalizeError(error: unknown, executionId?: Parameters<ToolProvider['normalizeError']>[1]): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

function makeEvent(
  ownerId: OwnerId,
  type: NoraEventType,
  occurredAt: string,
  executionId?: ReturnType<typeof ExecutionIdOf.create>,
): EventEnvelope {
  return {
    eventId: EventIdOf.create(),
    type,
    occurredAt,
    schemaVersion: 1,
    ownerId,
    ...(executionId !== undefined && { executionId }),
    payload: {},
  } as EventEnvelope
}

async function run() {
  const dir = mkdtempSync(join(tmpdir(), 'nora-hardening-bench-'))
  const filePath = join(dir, 'nora.sqlite')
  const memoryBefore = process.memoryUsage()
  const result: Record<string, unknown> = {
    environment: {
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      sqlite: 'node:sqlite DatabaseSync with WAL journal mode',
      database: 'real SQLite file (not mocked)',
      cpu_model: (await import('node:os')).cpus()[0]?.model ?? 'unknown',
      cpu_count: (await import('node:os')).cpus().length,
      provider_calls: 'none (local in-process fake providers only for runtime resume path)',
      migrations_dir: MIGRATIONS_DIR,
    },
    config: {
      sqlite_read_samples: 500,
      sqlite_write_samples: 500,
      event_insert_samples: 2000,
      event_growth_batch_size: 500,
      retention_expired_deletable: 3000,
      retention_expired_protected_audit: 100,
      retention_expired_active_execution: 100,
      retention_recent: 200,
      retention_batch_size: 500,
      tool_claim_samples: 300,
      tool_replay_samples: 300,
      tool_concurrent_distinct_claims: 200,
      tool_concurrent_same_key_claims: 50,
      resume_samples: 15,
    },
  }

  try {
    const backend = composeSqliteBackend({
      filePath,
      migrationsDir: MIGRATIONS_DIR,
      now: () => '2026-01-01T00:00:00.000Z',
    })
    try {
      const agentId = AgentIdOf.create()

      // 1. SQLite write/read latency through the real execution store.
      {
        const owner = OwnerIdOf.create()
        const writeSamples: Sample[] = []
        const readSamples: Sample[] = []
        const executions: ReturnType<typeof ExecutionIdOf.create>[] = []
        for (let i = 0; i < 500; i += 1) {
          const executionId = ExecutionIdOf.create()
          executions.push(executionId)
          const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()
          await timed(writeSamples, () =>
            backend.executionStore.save({
              executionId,
              agentId,
              ownerId: owner,
              status: 'queued',
              input: { message: `benchmark write ${i}` },
              createdAt: timestamp,
              updatedAt: timestamp,
            }),
          )
        }
        for (const executionId of executions) {
          await timed(readSamples, async () => {
            const record = await backend.executionStore.get(executionId, owner)
            if (record === null) throw new Error('benchmark read returned null')
          })
        }
        result.sqlite_read_write = {
          write_save_execution: summarize(writeSamples),
          read_get_execution: summarize(readSamples),
        }
      }

      // 2. Event insertion latency, table growth and file growth.
      {
        const owner = OwnerIdOf.create()
        const insertSamples: Sample[] = []
        const growth: { rows: number; batch_ms: number; db_bytes: number }[] = []
        let total = 0
        for (let batch = 0; batch < 4; batch += 1) {
          const batchStart = performance.now()
          for (let i = 0; i < 500; i += 1) {
            total += 1
            const event = makeEvent(owner, 'tool.invoked', new Date(Date.UTC(2025, 11, 20, 0, 0, total)).toISOString())
            await timed(insertSamples, () => backend.eventRecordStore.append(event))
          }
          const countRow = backend.db
            .prepare('SELECT COUNT(*) AS count FROM execution_events WHERE owner_id = ?')
            .get(owner) as Record<string, unknown>
          growth.push({
            rows: Number(countRow['count']),
            batch_ms: round(performance.now() - batchStart),
            db_bytes: statSync(filePath).size,
          })
        }
        result.event_insert_growth = {
          insert: summarize(insertSamples),
          growth,
        }
      }

      // 3. Event retention: real expired rows, protected audit/active rows and recent rows.
      {
        const owner = OwnerIdOf.create()
        const activeExecutionId = ExecutionIdOf.create()
        const oldBase = Date.UTC(2020, 0, 1, 0, 0, 0)
        await backend.executionStore.save({
          executionId: activeExecutionId,
          agentId,
          ownerId: owner,
          status: 'running',
          input: { message: 'active execution for retention benchmark' },
          createdAt: '2020-01-01T00:00:00.000Z',
          updatedAt: '2020-01-01T00:00:00.000Z',
        })
        for (let i = 0; i < 3000; i += 1) {
          await backend.eventRecordStore.append(
            makeEvent(owner, 'tool.invoked', new Date(oldBase + i).toISOString()),
          )
        }
        for (let i = 0; i < 100; i += 1) {
          await backend.eventRecordStore.append(
            makeEvent(owner, 'execution.failed', new Date(oldBase + 10_000 + i).toISOString()),
          )
        }
        for (let i = 0; i < 100; i += 1) {
          await backend.eventRecordStore.append(
            makeEvent(owner, 'execution.state_changed', new Date(oldBase + 20_000 + i).toISOString(), activeExecutionId),
          )
        }
        for (let i = 0; i < 200; i += 1) {
          await backend.eventRecordStore.append(
            makeEvent(owner, 'tool.invoked', new Date(Date.UTC(2025, 11, 31, 23, 0, i)).toISOString()),
          )
        }
        const retentionStarted = performance.now()
        const retention = await backend.eventRetention.applyRetention({
          ownerId: owner,
          policy: { maxAgeMs: 24 * 60 * 60 * 1000, batchSize: 500, maxBatches: 100 },
          now: () => '2026-01-01T00:00:00.000Z',
        })
        const retentionMs = performance.now() - retentionStarted
        const remaining = backend.db
          .prepare('SELECT COUNT(*) AS count FROM execution_events WHERE owner_id = ?')
          .get(owner) as Record<string, unknown>
        result.event_retention = {
          elapsed_ms: round(retentionMs),
          scanned: retention.scanned,
          eligible: retention.eligible,
          deleted: retention.deleted,
          protected_audit: retention.protectedAudit,
          protected_active_execution: retention.protectedActiveExecution,
          batches: retention.batches,
          remaining_rows: Number(remaining['count']),
        }
      }

      // 4. Tool invocation claim/replay/concurrent claim semantics.
      {
        const owner = OwnerIdOf.create()
        const executionId = ExecutionIdOf.create()
        const rootId = ExecutionIdOf.create()
        const claimSamples: Sample[] = []
        const completeSamples: Sample[] = []
        const replaySamples: Sample[] = []
        const keys: string[] = []
        const now = '2026-01-01T00:00:00.000Z'
        for (let i = 0; i < 300; i += 1) {
          const key = `bench-claim-${i}`
          keys.push(key)
          const claimed = await timed(claimSamples, () =>
            backend.toolInvocationStore.claim({
              ownerId: owner,
              executionId,
              lineageRootId: rootId,
              planStepId: `step-${i}`,
              toolId: 'bench-tool',
              idempotencyKey: key,
              argsDigest: `digest-${i}`,
              idempotent: true,
              now,
            }),
          )
          if (!claimed.claimed) throw new Error('fresh benchmark claim was not claimed')
          await timed(completeSamples, () =>
            backend.toolInvocationStore.complete(owner, claimed.record.invocationId, {
              status: 'succeeded',
              result: { ok: true, i },
              now,
              fencingToken: claimed.fencingToken!,
            }),
          )
        }
        for (let i = 0; i < 300; i += 1) {
          const replay = await timed(replaySamples, () =>
            backend.toolInvocationStore.claim({
              ownerId: owner,
              executionId,
              lineageRootId: rootId,
              planStepId: `step-${i}`,
              toolId: 'bench-tool',
              idempotencyKey: keys[i]!,
              argsDigest: `digest-${i}`,
              idempotent: true,
              now,
            }),
          )
          if (replay.claimed || replay.record.status !== 'succeeded') {
            throw new Error('benchmark replay did not return stored success')
          }
        }

        const distinctStart = performance.now()
        const distinctResults = await Promise.all(
          Array.from({ length: 200 }, (_, i) => {
            const start = performance.now()
            return backend.toolInvocationStore
              .claim({
                ownerId: owner,
                executionId,
                lineageRootId: rootId,
                planStepId: `concurrent-${i}`,
                toolId: 'bench-tool',
                idempotencyKey: `bench-concurrent-${i}`,
                argsDigest: `concurrent-${i}`,
                idempotent: false,
                now,
              })
              .then((claim) => ({ claimed: claim.claimed, ms: performance.now() - start }))
          }),
        )
        const distinctElapsed = performance.now() - distinctStart

        const nonIdempotentSameKeyStart = performance.now()
        const nonIdempotentSameKey = await Promise.all(
          Array.from({ length: 50 }, () =>
            backend.toolInvocationStore.claim({
              ownerId: owner,
              executionId,
              lineageRootId: rootId,
              planStepId: 'same-key-non-idempotent',
              toolId: 'bench-tool',
              idempotencyKey: 'bench-same-key-non-idempotent',
              argsDigest: 'same',
              idempotent: false,
              now,
            }),
          ),
        )
        const nonIdempotentSameKeyElapsed = performance.now() - nonIdempotentSameKeyStart

        const idempotentSameKeyStart = performance.now()
        const idempotentSameKey = await Promise.all(
          Array.from({ length: 50 }, () =>
            backend.toolInvocationStore.claim({
              ownerId: owner,
              executionId,
              lineageRootId: rootId,
              planStepId: 'same-key-idempotent',
              toolId: 'bench-tool',
              idempotencyKey: 'bench-same-key-idempotent',
              argsDigest: 'same',
              idempotent: true,
              now,
            }),
          ),
        )
        const idempotentSameKeyElapsed = performance.now() - idempotentSameKeyStart

        result.tool_invocation = {
          claim: summarize(claimSamples),
          complete: summarize(completeSamples),
          replay: summarize(replaySamples),
          concurrent_distinct_claims: {
            count: distinctResults.length,
            claimed_true: distinctResults.filter((entry) => entry.claimed).length,
            total_ms: round(distinctElapsed),
            ops_per_sec: round((distinctResults.length / distinctElapsed) * 1000, 1),
            per_call: summarize(distinctResults.map((entry) => ({ ms: entry.ms }))),
          },
          concurrent_same_key_non_idempotent: {
            count: nonIdempotentSameKey.length,
            claimed_true: nonIdempotentSameKey.filter((entry) => entry.claimed).length,
            outcome_unknown: nonIdempotentSameKey.filter((entry) => entry.record.status === 'outcome_unknown').length,
            total_ms: round(nonIdempotentSameKeyElapsed),
          },
          concurrent_same_key_idempotent: {
            count: idempotentSameKey.length,
            claimed_true: idempotentSameKey.filter((entry) => entry.claimed).length,
            attempts: idempotentSameKey.map((entry) => entry.record.attempt).slice(0, 3),
            total_ms: round(idempotentSameKeyElapsed),
          },
        }
      }

      // 5. Resume/recovery latency through the real recovery service with local fake providers.
      {
        const owner = OwnerIdOf.create()
        const created = await backend.personalBots.createBot({
          ownerId: owner,
          displayName: 'Resume Benchmark Bot',
          instructions: 'Benchmark resume only.',
        })
        await backend.personalBots.updateConfiguration(created.bot.id, owner, {
          toolPermissions: [{ toolId: 'bench-resume-tool', allowed: true }],
          changeNote: 'benchmark allow tool',
        })
        const sourceIds: ReturnType<typeof ExecutionIdOf.create>[] = []
        const sourceSeeds = 15
        const seedingModel = new LocalModelProvider()
        const seedingTools = new LocalToolProvider('bench-resume-tool')
        const seedingBackend = composeSqliteBackend({
          filePath,
          migrationsDir: MIGRATIONS_DIR,
          modelProvider: seedingModel,
          toolProvider: seedingTools,
          now: () => '2026-01-01T00:00:00.000Z',
        })
        try {
          for (let i = 0; i < sourceSeeds; i += 1) {
            seedingModel.enqueueToolCall('bench-resume-tool', { q: `seed-${i}` })
            seedingModel.enqueueError('seed failure')
            const submitted = await seedingBackend.executions.submitMessage({
              ownerId: owner,
              botId: created.bot.id,
              message: `resume benchmark source ${i}`,
            })
            const failed = await seedingBackend.executions.waitForExecution(
              submitted.execution.executionId,
              owner,
              { timeoutMs: 5000 },
            )
            if (failed.status !== 'failed') throw new Error('benchmark seed did not fail')
            const plan = await seedingBackend.planStore.getByExecution(owner, submitted.execution.executionId)
            if (plan === null) throw new Error('benchmark seed plan missing')
            await seedingBackend.planStore.save({
              ...plan,
              status: 'active',
              revision: plan.revision + 1,
              updatedAt: '2026-01-01T00:00:00.000Z',
              steps: plan.steps.map((step) => {
                if (step.toolId !== 'bench-resume-tool') return step
                const { error: _e, startedAt: _s, finishedAt: _f, outputSummary: _o, ...rest } = step
                return { ...rest, status: 'pending' as const }
              }),
            })
            sourceIds.push(submitted.execution.executionId)
          }
        } finally {
          seedingBackend.close()
        }

        const resumeModel = new LocalModelProvider()
        const resumeTools = new LocalToolProvider('bench-resume-tool')
        const resumeBackend = composeSqliteBackend({
          filePath,
          migrationsDir: MIGRATIONS_DIR,
          modelProvider: resumeModel,
          toolProvider: resumeTools,
          now: () => '2026-01-01T00:00:00.000Z',
        })
        try {
          const resumeCallSamples: Sample[] = []
          const resumeTotalSamples: Sample[] = []
          const replayedResumeSamples: Sample[] = []
          for (const sourceId of sourceIds) {
            resumeModel.enqueueToolCall('bench-resume-tool', { q: 'resume' })
            resumeModel.enqueueText('resumed benchmark answer')
            const totalStart = performance.now()
            const resumed = await timed(resumeCallSamples, () =>
              resumeBackend.recovery.resumeExecution({ ownerId: owner, executionId: sourceId }),
            )
            const completed = await resumeBackend.executions.waitForExecution(
              resumed.execution.executionId,
              owner,
              { timeoutMs: 5000 },
            )
            if (completed.status !== 'completed') throw new Error('benchmark resume did not complete')
            resumeTotalSamples.push({ ms: performance.now() - totalStart })
            await timed(replayedResumeSamples, () =>
              resumeBackend.recovery.resumeExecution({ ownerId: owner, executionId: sourceId }),
            )
          }
          result.resume_recovery = {
            samples: sourceIds.length,
            resume_call: summarize(resumeCallSamples),
            resume_to_completion: summarize(resumeTotalSamples),
            idempotent_resume_replay: summarize(replayedResumeSamples),
            stored_tool_invocations: resumeTools.invoked.length,
            model_calls_during_resume: resumeModel.calls.length,
          }
        } finally {
          resumeBackend.close()
        }
      }
    } finally {
      backend.close()
    }

    const memoryAfter = process.memoryUsage()
    result.memory = {
      rss_before_mb: round(memoryBefore.rss / 1024 / 1024, 2),
      rss_after_mb: round(memoryAfter.rss / 1024 / 1024, 2),
      rss_delta_mb: round((memoryAfter.rss - memoryBefore.rss) / 1024 / 1024, 2),
      heap_used_before_mb: round(memoryBefore.heapUsed / 1024 / 1024, 2),
      heap_used_after_mb: round(memoryAfter.heapUsed / 1024 / 1024, 2),
      heap_used_delta_mb: round((memoryAfter.heapUsed - memoryBefore.heapUsed) / 1024 / 1024, 2),
      caveat: 'measured once in one Node process without forced GC; allocator and GC timing affect the delta',
    }
    result.database_file_bytes = statSync(filePath).size
    console.log(JSON.stringify(result, null, 2))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
