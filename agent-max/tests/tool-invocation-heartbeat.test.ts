import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf, type ExecutionId } from '../domain/identifiers.js'
import { NoraError } from '../domain/errors.js'
import { normalizeProviderError } from '../engine/contracts/model-provider.js'
import type { ToolDescriptor, ToolInvocation, ToolInvocationResult, ToolProvider } from '../engine/contracts/tool-provider.js'
import { composeSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import { QueuedModelProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

class DelayedToolProvider implements ToolProvider {
  readonly providerId = 'test-delayed-tools'
  readonly invoked: ToolInvocation[] = []

  constructor(
    private readonly descriptor: ToolDescriptor,
    private readonly delayMs: number,
  ) {}

  listTools(): readonly ToolDescriptor[] {
    return [this.descriptor]
  }

  async invoke(call: ToolInvocation): Promise<ToolInvocationResult> {
    this.invoked.push(call)
    await new Promise((resolve) => setTimeout(resolve, this.delayMs))
    return { ok: true, output: { done: true }, durationMs: this.delayMs }
  }

  normalizeError(error: unknown, executionId?: ExecutionId): NoraError {
    return normalizeProviderError(this.providerId, error, executionId)
  }
}

async function runDelayedTool(options: {
  readonly delayMs: number
  readonly leaseTtlMs: number
  readonly breakHeartbeat?: boolean
}) {
  const dir = mkdtempSync(join(tmpdir(), 'nora-heartbeat-'))
  const filePath = join(dir, 'nora.sqlite')
  const toolProvider = new DelayedToolProvider(makeToolDescriptor('slow-tool'), options.delayMs)
  const model = new QueuedModelProvider()
    .nextToolCalls([{ toolId: 'slow-tool', arguments: { q: 'x' } }])
    .nextText('done')
  const backend = composeSqliteBackend({
    filePath,
    migrationsDir: MIGRATIONS,
    modelProvider: model,
    toolProvider,
    runtimeOptions: { toolInvocationLeaseTtlMs: options.leaseTtlMs },
  })
  if (options.breakHeartbeat === true) {
    Object.assign(backend.toolInvocationStore, {
      renewLease: async () => {
        throw new Error('simulated heartbeat failure')
      },
    })
  }
  const ownerId = OwnerIdOf.create()
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName: 'Heartbeat Bot',
    instructions: 'You are Nora.',
  })
  await backend.personalBots.updateConfiguration(created.bot.id, ownerId, {
    toolPermissions: [{ toolId: 'slow-tool', allowed: true }],
    changeNote: 'allow slow tool',
  })
  const submitted = await backend.executions.submitMessage({
    ownerId,
    botId: created.bot.id,
    message: 'run slow-tool',
  })
  const finished = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, {
    timeoutMs: 5000,
  })
  const rows = backend.db
    .prepare(
      `SELECT i.status AS status, i.attempt AS attempt, l.fencing_token AS fencing_token
       FROM tool_invocations i
       JOIN tool_invocation_leases l ON l.invocation_id = i.invocation_id`,
    )
    .all() as Array<{
    status: string
    attempt: number
    fencing_token: number
  }>
  const leases = backend.db
    .prepare('SELECT COUNT(*) AS count FROM tool_invocation_leases')
    .get() as { count: number }
  backend.close()
  rmSync(dir, { recursive: true, force: true })
  return { finished, rows, leaseRows: Number(leases.count), invoked: toolProvider.invoked.length }
}

describe('Tool invocation lease heartbeat', () => {
  it('keeps the lease alive while a tool runs longer than the TTL and completes once', async () => {
    const result = await runDelayedTool({ delayMs: 450, leaseTtlMs: 150 })
    expect(result.finished.status).toBe('completed')
    expect(result.invoked).toBe(1)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]?.status).toBe('succeeded')
    expect(result.rows[0]?.attempt).toBe(1)
    expect(result.rows[0]?.fencing_token).toBe(1)
    expect(result.leaseRows).toBe(1)
  })

  it('fails closed without recording a result when heartbeat stops mid-execution', async () => {
    const result = await runDelayedTool({ delayMs: 450, leaseTtlMs: 150, breakHeartbeat: true })
    expect(result.finished.status).toBe('completed')
    expect(result.invoked).toBe(1)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]?.status).toBe('running')
    expect(result.rows[0]?.fencing_token).toBe(1)
  })
})
