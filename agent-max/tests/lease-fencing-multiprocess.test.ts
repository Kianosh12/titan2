/**
 * Multi-process verification of tool invocation leases and fencing on real
 * SQLite: every racing operation runs in a separate Node.js OS process.
 */
import { execFileSync, fork, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OwnerId } from '../domain/identifiers.js'
import { OwnerIdOf } from '../domain/identifiers.js'
import { SqliteToolInvocationStore } from '../infrastructure/persistence/sqlite-tool-invocation-store.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))
const TSC_BIN = fileURLToPath(new URL('../../node_modules/.bin/tsc', import.meta.url))
const AGENT_MAX_ROOT = fileURLToPath(new URL('..', import.meta.url))

const T0 = '2026-12-16T00:00:00.000Z'
const T5 = '2026-12-16T00:00:05.000Z'
const T9 = '2026-12-16T00:00:09.000Z'
const T10 = '2026-12-16T00:00:10.000Z'
const T15 = '2026-12-16T00:00:15.000Z'
const TTL = 10_000

const WORKER_SOURCE = `
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [outDir, migrationsDir, dbPath] = process.argv.slice(2)
const storeModule = await import(
  pathToFileURL(join(outDir, 'infrastructure/persistence/sqlite-tool-invocation-store.js')).href
)
const store = storeModule.SqliteToolInvocationStore.open(dbPath, migrationsDir)

let pendingTask = null
let stopping = false

function send(message, onSent) {
  if (process.connected) process.send(message, onSent)
  else if (onSent) onSent()
}

async function handle(task) {
  const { op, args } = task
  if (op === 'claim') return store.claim(args)
  if (op === 'complete') return store.complete(args.ownerId, args.invocationId, args.completion)
  if (op === 'renewLease') {
    return store.renewLease(args.ownerId, args.invocationId, args.now, args.fencingToken, args.leaseTtlMs)
  }
  if (op === 'markOutcomeUnknown') {
    return store.markOutcomeUnknown(args.ownerId, args.invocationId, args.now, args.fencingToken)
  }
  if (op === 'getByKey') return store.getByKey(args.ownerId, args.idempotencyKey)
  if (op === 'crashAfterClaim') {
    const claimed = await store.claim(args)
    return {
      __crash: true,
      claimed: claimed.claimed,
      invocationId: claimed.record.invocationId,
      fencingToken: claimed.fencingToken,
      status: claimed.record.status,
      leaseOwner: claimed.record.leaseOwner,
    }
  }
  throw new Error('unknown op ' + op)
}

process.on('message', (message) => {
  if (message.type === 'task') {
    pendingTask = message
    return
  }
  if (message.type === 'go' && pendingTask !== null) {
    const task = pendingTask
    pendingTask = null
    handle(task).then(
      (result) => {
        if (result && result.__crash === true) {
          const { __crash: _c, ...payload } = result
          send({ type: 'result', id: task.id, ok: true, result: payload }, () => process.exit(137))
          return
        }
        send({ type: 'result', id: task.id, ok: true, result })
      },
      (error) => {
        send({
          type: 'result',
          id: task.id,
          ok: false,
          name: error && error.name ? error.name : String(error),
          error: error && error.message ? error.message : String(error),
        })
      },
    )
    return
  }
  if (message.type === 'shutdown' && !stopping) {
    stopping = true
    try { store.close() } catch {}
    process.exit(0)
  }
})

send({ type: 'ready' })
`

interface WorkerOutcome {
  readonly ok: boolean
  readonly result?: any
  readonly name?: string
  readonly error?: string
}

class WorkerProc {
  readonly child: ChildProcess
  readonly ready: Promise<void>
  readonly exited: Promise<number | null>
  private nextId = 1
  private pending = new Map<number, (outcome: WorkerOutcome) => void>()
  private stderr = ''

  constructor(scriptPath: string, args: string[]) {
    this.child = fork(scriptPath, args, {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    })
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr += chunk.toString('utf8')
    })
    this.ready = new Promise<void>((resolve, reject) => {
      this.child.on('message', (message: any) => {
        if (message?.type === 'ready') resolve()
        if (message?.type === 'result') {
          const resolver = this.pending.get(message.id)
          this.pending.delete(message.id)
          resolver?.(message)
        }
      })
      this.child.once('exit', (code) =>
        reject(new Error(`worker exited before ready (${code}): ${this.stderr}`)),
      )
    })
    this.exited = new Promise<number | null>((resolve) => {
      this.child.once('exit', (code) => resolve(code))
    })
  }

  sendTask(op: string, args: unknown): Promise<WorkerOutcome> {
    const id = this.nextId++
    return new Promise<WorkerOutcome>((resolve) => {
      this.pending.set(id, resolve)
      this.child.send({ type: 'task', id, op, args })
    })
  }

  go(): void {
    this.child.send({ type: 'go' })
  }

  async shutdown(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    try {
      this.child.send({ type: 'shutdown' })
    } catch {
      this.child.kill('SIGTERM')
    }
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1000)
    await this.exited
    clearTimeout(timer)
  }
}

let tempRoot = ''
let outDir = ''
let workerScript = ''
let dbPath = ''
let migrationsDir = ''
let store: SqliteToolInvocationStore
let verifyDb: DatabaseSync

function countRows(sql: string, ...params: Array<string | number>): number {
  const row = verifyDb.prepare(sql).get(...params) as { count: number }
  return Number(row.count)
}

function makeBaseClaim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ownerId: OwnerIdOf.create(),
    executionId: `exc_${Math.random().toString(16).slice(2)}`,
    lineageRootId: `exc_${Math.random().toString(16).slice(2)}`,
    planStepId: 'step_1',
    toolId: 'test-tool',
    idempotencyKey: 'key-1',
    argsDigest: 'abcdef01',
    idempotent: true,
    now: T0,
    leaseTtlMs: TTL,
    ...overrides,
  }
}

async function spawnWorkers(count: number): Promise<WorkerProc[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const worker = new WorkerProc(workerScript, [outDir, migrationsDir, dbPath])
      await worker.ready
      return worker
    }),
  )
}

async function runConcurrent(
  ops: readonly { readonly op: string; readonly args: unknown }[],
): Promise<{ readonly outcomes: WorkerOutcome[]; readonly durationMs: number }> {
  const workers = await spawnWorkers(ops.length)
  const started = Date.now()
  try {
    const results = workers.map((worker, index) => {
      const outcome = worker.sendTask(ops[index]!.op, ops[index]!.args)
      return outcome
    })
    for (const worker of workers) worker.go()
    const outcomes = await Promise.all(results)
    return { outcomes, durationMs: Date.now() - started }
  } finally {
    await Promise.all(workers.map((worker) => worker.shutdown()))
  }
}

async function withWorkers(
  count: number,
  fn: (workers: WorkerProc[]) => Promise<void>,
): Promise<void> {
  const workers = await spawnWorkers(count)
  try {
    await fn(workers)
  } finally {
    await Promise.all(workers.map((worker) => worker.shutdown()))
  }
}

async function runBarrier(
  workers: WorkerProc | WorkerProc[],
  ops: readonly { readonly op: string; readonly args: unknown }[],
): Promise<WorkerOutcome[]> {
  const list = Array.isArray(workers) ? workers : [workers]
  const results = list.map((worker, index) => worker.sendTask(ops[index]!.op, ops[index]!.args))
  for (const worker of list) worker.go()
  return Promise.all(results)
}

describe('Tool invocation lease/fencing across independent OS processes', { timeout: 120_000 }, () => {
  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'nora-multiprocess-'))
    outDir = join(tempRoot, 'build')
    migrationsDir = MIGRATIONS
    dbPath = join(tempRoot, 'nora.sqlite')
    workerScript = join(tempRoot, 'worker.mjs')
    writeFileSync(workerScript, WORKER_SOURCE, 'utf8')
    execFileSync(
      TSC_BIN,
      [
        '--outDir',
        outDir,
        '--noEmit',
        'false',
        '--module',
        'nodenext',
        '--moduleResolution',
        'nodenext',
        '--rootDir',
        '.',
      ],
      { cwd: AGENT_MAX_ROOT, stdio: 'pipe' },
    )
    store = SqliteToolInvocationStore.open(dbPath, migrationsDir)
    verifyDb = new DatabaseSync(dbPath)
  })

  afterAll(() => {
    verifyDb?.close()
    store?.close()
    if (tempRoot.length > 0) rmSync(tempRoot, { recursive: true, force: true })
  })

  it('50 processes racing one invocation ID and key yield exactly one active owner', async () => {
    const base = makeBaseClaim({ idempotent: true })
    const { outcomes, durationMs } = await runConcurrent(
      Array.from({ length: 50 }, (_, index) => ({
        op: 'claim',
        args: { ...base, leaseOwner: `proc-${index}` },
      })),
    )
    const claimed = outcomes.filter((outcome) => outcome.ok && outcome.result?.claimed === true)
    const rejected = outcomes.filter((outcome) => !outcome.ok)
    const invocationIds = new Set(
      outcomes
        .filter((outcome) => outcome.ok)
        .map((outcome) => outcome.result?.record?.invocationId),
    )
    expect(rejected).toHaveLength(0)
    expect(claimed).toHaveLength(1)
    expect(claimed[0]!.result.fencingToken).toBe(1)
    expect(invocationIds.size).toBe(1)
    const winnerLeaseOwner = claimed[0]!.result.record.leaseOwner
    for (const outcome of outcomes) {
      expect(outcome.result.record.leaseOwner).toBe(winnerLeaseOwner)
      expect(outcome.result.record.status).toBe('running')
    }
    const rowsCount = countRows('SELECT COUNT(*) AS count FROM tool_invocations')
    const leasesCount = countRows('SELECT COUNT(*) AS count FROM tool_invocation_leases')
    expect(rowsCount).toBe(1)
    expect(leasesCount).toBe(1)

    // Only the winner can complete; every duplicate request then replays the result.
    const invocationId = claimed[0]!.result.record.invocationId as string
    const completion = await runConcurrent([
      {
        op: 'complete',
        args: {
          ownerId: base.ownerId,
          invocationId,
          completion: { status: 'succeeded', result: { value: 42 }, now: T5, fencingToken: 1 },
        },
      },
    ])
    expect(completion.outcomes[0]?.ok).toBe(true)
    const final = await store.getByKey(base.ownerId as OwnerId, base.idempotencyKey as string)
    expect(final?.status).toBe('succeeded')
    expect(final?.result).toEqual({ value: 42 })
    console.log(
      `[multiprocess] S1 same-key: processes=50 claimed=${claimed.length} rejected=${rejected.length} invocationRows=${rowsCount} durationMs=${durationMs}`,
    )
  })

  it('50 processes claiming distinct keys own independent invocations', async () => {
    const ownerId = OwnerIdOf.create()
    const executionId = `exc_${Math.random().toString(16).slice(2)}`
    const { outcomes, durationMs } = await runConcurrent(
      Array.from({ length: 50 }, (_, index) => ({
        op: 'claim',
        args: {
          ownerId,
          executionId,
          lineageRootId: executionId,
          planStepId: `step_${index}`,
          toolId: 'test-tool',
          idempotencyKey: `distinct-${index}`,
          argsDigest: index.toString(16).padStart(8, '0'),
          idempotent: true,
          now: T0,
          leaseTtlMs: TTL,
          leaseOwner: `proc-${index}`,
        },
      })),
    )
    const claimed = outcomes.filter((outcome) => outcome.ok && outcome.result?.claimed === true)
    const rejected = outcomes.filter((outcome) => !outcome.ok)
    const invocationIds = new Set(claimed.map((outcome) => outcome.result.record.invocationId))
    const owners = new Set(claimed.map((outcome) => outcome.result.record.leaseOwner))
    expect(rejected).toHaveLength(0)
    expect(claimed).toHaveLength(50)
    expect(invocationIds.size).toBe(50)
    expect(owners.size).toBe(50)
    for (const outcome of claimed) {
      expect(outcome.result.fencingToken).toBe(1)
      expect(outcome.result.record.ownerId).toBe(ownerId)
    }
    console.log(
      `[multiprocess] S2 distinct-keys: processes=50 claimed=${claimed.length} rejected=${rejected.length} durationMs=${durationMs}`,
    )
  })

  it('races complete against reclaim across independent processes without overwriting', async () => {
    let completeWins = 0
    let reclaimWins = 0
    const started = Date.now()
    await withWorkers(2, async ([ownerA, ownerB]) => {
      for (let index = 0; index < 20; index += 1) {
        const base = makeBaseClaim({ idempotent: true, idempotencyKey: `race-complete-${index}` })
        const claimed = await runBarrier(ownerA!, [
          { op: 'claim', args: { ...base, leaseOwner: 'owner-a' } },
        ])
        expect(claimed[0]?.ok && claimed[0]?.result?.claimed).toBe(true)
        const invocationId = claimed[0]!.result.record.invocationId as string
        const [completeOutcome, reclaimOutcome] = await runBarrier(
          [ownerA!, ownerB!],
          [
            {
              op: 'complete',
              args: {
                ownerId: base.ownerId,
                invocationId,
                completion: { status: 'succeeded', result: { by: 'a', index }, now: T10, fencingToken: 1 },
              },
            },
            { op: 'claim', args: { ...base, now: T10, leaseOwner: 'owner-b' } },
          ],
        )
        const record = await store.getByKey(base.ownerId as OwnerId, base.idempotencyKey as string)
        if (completeOutcome?.ok === true) {
          expect(reclaimOutcome?.ok).toBe(true)
          expect(reclaimOutcome?.result?.claimed).toBe(false)
          expect(record?.status).toBe('succeeded')
          expect(record?.fencingToken).toBe(1)
          expect(record?.leaseOwner).toBe('owner-a')
          completeWins += 1
        } else {
          expect(reclaimOutcome?.ok).toBe(true)
          expect(reclaimOutcome?.result?.claimed).toBe(true)
          expect(reclaimOutcome?.result?.fencingToken).toBe(2)
          expect(record?.status).toBe('running')
          expect(record?.fencingToken).toBe(2)
          expect(record?.leaseOwner).toBe('owner-b')
          reclaimWins += 1
        }
      }
    })
    expect(completeWins + reclaimWins).toBe(20)
    console.log(
      `[multiprocess] S3 complete-vs-reclaim: iterations=20 completeWins=${completeWins} reclaimWins=${reclaimWins} durationMs=${Date.now() - started}`,
    )
  })

  it('rejects the previous owner and old fencing token after reclaim', async () => {
    await withWorkers(2, async ([ownerA, ownerB]) => {
      const base = makeBaseClaim({ idempotent: true, idempotencyKey: 'old-owner-after-reclaim' })
      const claimedA = await runBarrier(ownerA!, [
        { op: 'claim', args: { ...base, leaseOwner: 'owner-a' } },
      ])
      expect(claimedA[0]?.result?.claimed).toBe(true)
      expect(claimedA[0]?.result?.fencingToken).toBe(1)
      const invocationId = claimedA[0]!.result.record.invocationId as string

      const reclaimed = await runBarrier(ownerB!, [
        { op: 'claim', args: { ...base, now: T10, leaseOwner: 'owner-b' } },
      ])
      expect(reclaimed[0]?.result?.claimed).toBe(true)
      expect(reclaimed[0]?.result?.fencingToken).toBe(2)
      expect(reclaimed[0]?.result?.record.leaseOwner).toBe('owner-b')

      const oldComplete = await runBarrier(ownerA!, [
        {
          op: 'complete',
          args: {
            ownerId: base.ownerId,
            invocationId,
            completion: { status: 'succeeded', result: { by: 'stale-a' }, now: T10, fencingToken: 1 },
          },
        },
      ])
      const oldRenew = await runBarrier(ownerA!, [
        {
          op: 'renewLease',
          args: { ownerId: base.ownerId, invocationId, now: T10, fencingToken: 1, leaseTtlMs: TTL },
        },
      ])
      expect(oldComplete[0]?.ok).toBe(false)
      expect(oldRenew[0]?.ok).toBe(false)

      const renewedB = await runBarrier(ownerB!, [
        {
          op: 'renewLease',
          args: { ownerId: base.ownerId, invocationId, now: T15, fencingToken: 2, leaseTtlMs: TTL },
        },
      ])
      expect(renewedB[0]?.ok).toBe(true)
      expect(renewedB[0]?.result?.fencingToken).toBe(2)

      const completeB = await runBarrier(ownerB!, [
        {
          op: 'complete',
          args: {
            ownerId: base.ownerId,
            invocationId,
            completion: { status: 'succeeded', result: { by: 'b' }, now: T15, fencingToken: 2 },
          },
        },
      ])
      expect(completeB[0]?.ok).toBe(true)
      const final = await store.getByKey(base.ownerId as OwnerId, base.idempotencyKey as string)
      expect(final?.status).toBe('succeeded')
      expect(final?.result).toEqual({ by: 'b' })
      expect(final?.fencingToken).toBe(2)
    })
  })

  it('recovers after owner process crash mid-invocation for idempotent and non-idempotent tools', async () => {
    const started = Date.now()
    const idempotentBase = makeBaseClaim({ idempotent: true, idempotencyKey: 'crash-idempotent' })
    const crashWorkers = await spawnWorkers(1)
    const crashWorker = crashWorkers[0]!
    const crashOutcome = crashWorker.sendTask('crashAfterClaim', {
      ...idempotentBase,
      leaseOwner: 'crashed-owner',
    })
    crashWorker.go()
    const crashed = { outcome: await crashOutcome, exitCode: await crashWorker.exited }
    await crashWorker.shutdown()
    expect(crashed.outcome.ok).toBe(true)
    expect(crashed.outcome.result?.claimed).toBe(true)
    expect(crashed.outcome.result?.fencingToken).toBe(1)
    expect(crashed.exitCode).toBe(137)

    const recovered = await runConcurrent([
      { op: 'claim', args: { ...idempotentBase, now: T10, leaseOwner: 'new-owner' } },
    ])
    expect(recovered.outcomes[0]?.result?.claimed).toBe(true)
    expect(recovered.outcomes[0]?.result?.fencingToken).toBe(2)
    expect(recovered.outcomes[0]?.result?.record.leaseOwner).toBe('new-owner')

    const nonIdempotentBase = makeBaseClaim({
      idempotent: false,
      idempotencyKey: 'crash-non-idempotent',
      toolId: 'charge-card',
    })
    const crashNonWorkers = await spawnWorkers(1)
    const crashNonWorker = crashNonWorkers[0]!
    const crashNonOutcome = crashNonWorker.sendTask('crashAfterClaim', {
      ...nonIdempotentBase,
      leaseOwner: 'crashed-owner-2',
    })
    crashNonWorker.go()
    expect((await crashNonOutcome).result?.claimed).toBe(true)
    expect(await crashNonWorker.exited).toBe(137)
    await crashNonWorker.shutdown()
    const ambiguous = await runConcurrent([
      { op: 'claim', args: { ...nonIdempotentBase, now: T10, leaseOwner: 'retry-owner' } },
    ])
    expect(ambiguous.outcomes[0]?.ok).toBe(true)
    expect(ambiguous.outcomes[0]?.result?.claimed).toBe(false)
    expect(ambiguous.outcomes[0]?.result?.record?.status).toBe('outcome_unknown')
    expect(ambiguous.outcomes[0]?.result?.fencingToken).toBeUndefined()
    const secondTry = await runConcurrent([
      { op: 'claim', args: { ...nonIdempotentBase, now: T15, leaseOwner: 'retry-owner-2' } },
    ])
    expect(secondTry.outcomes[0]?.result?.claimed).toBe(false)
    expect(secondTry.outcomes[0]?.result?.record?.status).toBe('outcome_unknown')
    console.log(
      `[multiprocess] S5 crash-recovery: crashedExit=137 idempotentReclaimedToken=2 nonIdempotentStatus=outcome_unknown durationMs=${Date.now() - started}`,
    )
  })

  it('persists invocation state across process restart and completes after reclaim', async () => {
    const base = makeBaseClaim({ idempotent: true, idempotencyKey: 'restart-recovery' })
    const first = await runConcurrent([
      { op: 'claim', args: { ...base, leaseOwner: 'process-1' } },
    ])
    expect(first.outcomes[0]?.result?.claimed).toBe(true)
    const invocationId = first.outcomes[0]!.result.record.invocationId as string

    const reader = await runConcurrent([
      { op: 'getByKey', args: { ownerId: base.ownerId, idempotencyKey: base.idempotencyKey } },
    ])
    expect(reader.outcomes[0]?.result?.status).toBe('running')
    expect(reader.outcomes[0]?.result?.leaseOwner).toBe('process-1')
    expect(reader.outcomes[0]?.result?.fencingToken).toBe(1)

    const otherOwnerId = OwnerIdOf.create()
    const crossOwnerRead = await runConcurrent([
      { op: 'getByKey', args: { ownerId: otherOwnerId, idempotencyKey: base.idempotencyKey } },
    ])
    expect(crossOwnerRead.outcomes[0]?.result).toBeNull()
    const crossOwnerComplete = await runConcurrent([
      {
        op: 'complete',
        args: {
          ownerId: otherOwnerId,
          invocationId,
          completion: { status: 'succeeded', result: { stolen: true }, now: T5, fencingToken: 1 },
        },
      },
    ])
    expect(crossOwnerComplete.outcomes[0]?.ok).toBe(false)

    const activeClaim = await runConcurrent([
      { op: 'claim', args: { ...base, now: T5, leaseOwner: 'process-2' } },
    ])
    expect(activeClaim.outcomes[0]?.result?.claimed).toBe(false)
    const reclaim = await runConcurrent([
      { op: 'claim', args: { ...base, now: T10, leaseOwner: 'process-2' } },
    ])
    expect(reclaim.outcomes[0]?.result?.claimed).toBe(true)
    expect(reclaim.outcomes[0]?.result?.fencingToken).toBe(2)
    const complete = await runConcurrent([
      {
        op: 'complete',
        args: {
          ownerId: base.ownerId,
          invocationId,
          completion: { status: 'succeeded', result: { restarted: true }, now: T15, fencingToken: 2 },
        },
      },
    ])
    expect(complete.outcomes[0]?.ok).toBe(true)
    const finalRead = await runConcurrent([
      { op: 'getByKey', args: { ownerId: base.ownerId, idempotencyKey: base.idempotencyKey } },
    ])
    expect(finalRead.outcomes[0]?.result?.status).toBe('succeeded')
    expect(finalRead.outcomes[0]?.result?.result).toEqual({ restarted: true })
    expect(finalRead.outcomes[0]?.result?.ownerId).toBe(base.ownerId)
  })

  it('allows exactly one process to record the result of an invocation', async () => {
    const base = makeBaseClaim({ idempotent: true, idempotencyKey: 'multi-complete' })
    const claimed = await runConcurrent([
      { op: 'claim', args: { ...base, leaseOwner: 'owner-1' } },
    ])
    const invocationId = claimed.outcomes[0]!.result.record.invocationId as string
    const started = Date.now()
    const outcomes = await runConcurrent(
      Array.from({ length: 20 }, (_, index) => ({
        op: 'complete',
        args: {
          ownerId: base.ownerId,
          invocationId,
          completion: {
            status: 'succeeded',
            result: { index },
            now: T5,
            fencingToken: 1,
          },
        },
      })),
    )
    const successes = outcomes.outcomes.filter((outcome) => outcome.ok)
    const rejected = outcomes.outcomes.filter((outcome) => !outcome.ok)
    expect(successes).toHaveLength(1)
    expect(rejected).toHaveLength(19)
    const final = await store.getByKey(base.ownerId as OwnerId, base.idempotencyKey as string)
    expect(final?.status).toBe('succeeded')
    expect(final?.result).toBeDefined()
    const completedCount = countRows(
      "SELECT COUNT(*) AS count FROM tool_invocations WHERE status = 'succeeded' AND invocation_id = ?",
      invocationId,
    )
    expect(completedCount).toBe(1)
    console.log(
      `[multiprocess] S7 multi-complete: processes=20 successes=${successes.length} rejected=${rejected.length} durationMs=${Date.now() - started}`,
    )
  })

  it('keeps renew-vs-reclaim races consistent across processes', async () => {
    let renewFirst = 0
    let reclaimFirst = 0
    await withWorkers(2, async ([ownerA, ownerB]) => {
      for (let index = 0; index < 20; index += 1) {
        const base = makeBaseClaim({ idempotent: true, idempotencyKey: `race-renew-${index}` })
        const claimed = await runBarrier(ownerA!, [
          { op: 'claim', args: { ...base, leaseOwner: 'owner-a' } },
        ])
        const invocationId = claimed[0]!.result.record.invocationId as string
        const [renewOutcome, reclaimOutcome] = await runBarrier(
          [ownerA!, ownerB!],
          [
            {
              op: 'renewLease',
              args: { ownerId: base.ownerId, invocationId, now: T9, fencingToken: 1, leaseTtlMs: TTL },
            },
            { op: 'claim', args: { ...base, now: T10, leaseOwner: 'owner-b' } },
          ],
        )
        const record = await store.getByKey(base.ownerId as OwnerId, base.idempotencyKey as string)
        if (renewOutcome?.ok === true) {
          expect(reclaimOutcome?.result?.claimed).toBe(false)
          expect(record?.fencingToken).toBe(1)
          expect(record?.leaseOwner).toBe('owner-a')
          expect(record?.leaseExpiresAt).toBe('2026-12-16T00:00:19.000Z')
          renewFirst += 1
        } else {
          expect(reclaimOutcome?.result?.claimed).toBe(true)
          expect(record?.fencingToken).toBe(2)
          expect(record?.leaseOwner).toBe('owner-b')
          reclaimFirst += 1
        }
      }
    })
    expect(renewFirst + reclaimFirst).toBe(20)
    console.log(
      `[multiprocess] renew-vs-reclaim: iterations=20 renewFirst=${renewFirst} reclaimFirst=${reclaimFirst}`,
    )
  })
})
