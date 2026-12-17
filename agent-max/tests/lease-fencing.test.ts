import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { ExecutionIdOf, OwnerIdOf } from '../domain/identifiers.js'
import { NoraError } from '../domain/errors.js'
import type { ToolInvocationClaimInput } from '../domain/tools/tool-invocation.js'
import { SqliteToolInvocationStore } from '../infrastructure/persistence/sqlite-tool-invocation-store.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))
const T0 = '2026-12-16T00:00:00.000Z'
const T10 = '2026-12-16T00:00:10.000Z'
const T20 = '2026-12-16T00:00:20.000Z'

function makeTemp(): { readonly dir: string; readonly filePath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'nora-lease-'))
  return { dir, filePath: join(dir, 'nora.sqlite') }
}

function baseClaim(overrides: Partial<ToolInvocationClaimInput> = {}): ToolInvocationClaimInput {
  const ownerId = OwnerIdOf.create()
  const executionId = ExecutionIdOf.create()
  return {
    ownerId,
    executionId,
    lineageRootId: executionId,
    planStepId: 'step-1',
    toolId: 'charge-card',
    idempotencyKey: 'key-1',
    argsDigest: 'digest-1',
    idempotent: true,
    now: T0,
    leaseTtlMs: 10_000,
    ...overrides,
  }
}

async function expectFencingRejection(action: Promise<unknown>): Promise<NoraError> {
  let caught: unknown
  try {
    await action
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(NoraError)
  expect((caught as NoraError).category).toBe('invalid_state_transition')
  return caught as NoraError
}

describe('Tool invocation lease and fencing on real SQLite', () => {
  it('grants exactly one active owner for 50 concurrent duplicate idempotent claims', async () => {
    const { dir, filePath } = makeTemp()
    const first = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    const second = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true })
      const claims = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          (i % 2 === 0 ? first : second).claim({ ...base, leaseOwner: `requester-${i}` }),
        ),
      )
      const winners = claims.filter((claim) => claim.claimed)
      expect(winners).toHaveLength(1)
      expect(winners[0]!.fencingToken).toBe(1)
      expect(winners[0]!.record.attempt).toBe(1)
      expect(winners[0]!.record.status).toBe('running')
      const winnerLeaseOwner = winners[0]!.record.leaseOwner
      expect(winnerLeaseOwner).toMatch(/^requester-\d+$/)
      for (const loser of claims.filter((claim) => !claim.claimed)) {
        expect(loser.record.status).toBe('running')
        expect(loser.record.invocationId).toBe(winners[0]!.record.invocationId)
        expect(loser.record.attempt).toBe(1)
        expect(loser.record.leaseOwner).toBe(winnerLeaseOwner)
      }

      const check = new DatabaseSync(filePath)
      try {
        const invocations = check.prepare('SELECT COUNT(*) AS count FROM tool_invocations').get() as { count: number }
        const leases = check.prepare('SELECT COUNT(*) AS count FROM tool_invocation_leases').get() as { count: number }
        expect(Number(invocations.count)).toBe(1)
        expect(Number(leases.count)).toBe(1)
      } finally {
        check.close()
      }
    } finally {
      first.close()
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps ownership independent for 50 concurrent claims with distinct keys', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const shared = baseClaim({ idempotent: false })
      const claims = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          store.claim({
            ...shared,
            idempotencyKey: `distinct-${i}`,
            argsDigest: `digest-${i}`,
            planStepId: `step-${i}`,
            leaseOwner: `owner-${i}`,
          }),
        ),
      )
      expect(claims.every((claim) => claim.claimed)).toBe(true)
      expect(claims.every((claim) => claim.fencingToken === 1)).toBe(true)
      expect(new Set(claims.map((claim) => claim.record.invocationId)).size).toBe(50)
      expect(new Set(claims.map((claim) => claim.record.leaseOwner)).size).toBe(50)
      expect(claims.every((claim) => claim.record.attempt === 1)).toBe(true)
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reclaims only after lease expiry and increments the fencing token', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const initial = await store.claim(base)
      expect(initial.claimed).toBe(true)
      expect(initial.fencingToken).toBe(1)
      expect(initial.record.leaseExpiresAt).toBe(T10)

      const stillActive = await store.claim({ ...base, now: '2026-12-16T00:00:09.999Z', leaseOwner: 'owner-b' })
      expect(stillActive.claimed).toBe(false)
      expect(stillActive.record.leaseOwner).toBe('owner-a')
      expect(stillActive.fencingToken).toBeUndefined()

      const reclaimed = await store.claim({ ...base, now: T10, leaseOwner: 'owner-b' })
      expect(reclaimed.claimed).toBe(true)
      expect(reclaimed.fencingToken).toBe(2)
      expect(reclaimed.record.attempt).toBe(2)
      expect(reclaimed.record.leaseOwner).toBe('owner-b')
      expect(reclaimed.record.leaseExpiresAt).toBe(T20)
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects stale fencing tokens and prevents expired owners from recording a result', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const initial = await store.claim(base)
      const invocationId = initial.record.invocationId

      // Expired owner cannot complete even before any reclaim.
      const expired = await expectFencingRejection(
        store.complete(base.ownerId, invocationId, {
          status: 'succeeded',
          result: { stale: true },
          now: T10,
          fencingToken: initial.fencingToken!,
        }),
      )
      expect(expired.message).toContain('lease expired')
      expect((await store.getByKey(base.ownerId, base.idempotencyKey))?.status).toBe('running')

      const reclaimed = await store.claim({ ...base, now: T10, leaseOwner: 'owner-b' })
      expect(reclaimed.claimed).toBe(true)
      expect(reclaimed.fencingToken).toBe(2)

      // Old owner's token is now stale and cannot overwrite the invocation.
      const stale = await expectFencingRejection(
        store.complete(base.ownerId, invocationId, {
          status: 'succeeded',
          result: { stale: true },
          now: '2026-12-16T00:00:11.000Z',
          fencingToken: initial.fencingToken!,
        }),
      )
      expect(stale.message).toContain('fencing token')
      const invalid = await expectFencingRejection(
        store.complete(base.ownerId, invocationId, {
          status: 'succeeded',
          result: { forged: true },
          now: '2026-12-16T00:00:11.000Z',
          fencingToken: 999,
        }),
      )
      expect(invalid.message).toContain('fencing token')
      const stillRunning = await store.getByKey(base.ownerId, base.idempotencyKey)
      expect(stillRunning?.status).toBe('running')
      expect(stillRunning?.result).toBeUndefined()

      // Only the current lease holder can complete.
      await store.complete(base.ownerId, invocationId, {
        status: 'succeeded',
        result: { fresh: true },
        now: '2026-12-16T00:00:11.000Z',
        fencingToken: reclaimed.fencingToken!,
      })
      const final = await store.getByKey(base.ownerId, base.idempotencyKey)
      expect(final?.status).toBe('succeeded')
      expect(final?.result).toEqual({ fresh: true })
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('survives crash and restart on a real SQLite file', async () => {
    const { dir, filePath } = makeTemp()
    try {
      let store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
      const nonIdempotent = baseClaim({ idempotent: false, idempotencyKey: 'non-idempotent', leaseOwner: 'owner-a' })
      const idempotent = baseClaim({ idempotent: true, idempotencyKey: 'idempotent', leaseOwner: 'owner-a' })
      let nonIdempotentId: string
      let idempotentId: string
      try {
        const first = await store.claim(nonIdempotent)
        const second = await store.claim(idempotent)
        expect(first.claimed).toBe(true)
        expect(second.claimed).toBe(true)
        nonIdempotentId = first.record.invocationId
        idempotentId = second.record.invocationId
      } finally {
        store.close()
      }

      store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
      try {
        // After lease expiry a crashed non-idempotent call becomes
        // outcome_unknown and is never re-executed.
        const ambiguous = await store.claim({
          ...nonIdempotent,
          executionId: ExecutionIdOf.create(),
          now: T10,
          leaseOwner: 'owner-b',
        })
        expect(ambiguous.claimed).toBe(false)
        expect(ambiguous.record.invocationId).toBe(nonIdempotentId)
        expect(ambiguous.record.status).toBe('outcome_unknown')
        expect(ambiguous.record.attempt).toBe(1)
        const repeated = await store.claim({ ...nonIdempotent, now: T20, leaseOwner: 'owner-c' })
        expect(repeated.claimed).toBe(false)
        expect(repeated.record.status).toBe('outcome_unknown')
        expect(repeated.record.attempt).toBe(1)
        await expectFencingRejection(
          store.complete(nonIdempotent.ownerId, nonIdempotentId, {
            status: 'succeeded',
            result: { late: true },
            now: T20,
            fencingToken: 1,
          }),
        )

        // An idempotent call may be reclaimed after expiry with a new token.
        const reclaimed = await store.claim({
          ...idempotent,
          executionId: ExecutionIdOf.create(),
          now: T10,
          leaseOwner: 'owner-b',
        })
        expect(reclaimed.claimed).toBe(true)
        expect(reclaimed.record.invocationId).toBe(idempotentId)
        expect(reclaimed.fencingToken).toBe(2)
        expect(reclaimed.record.attempt).toBe(2)
        await store.complete(idempotent.ownerId, idempotentId, {
          status: 'succeeded',
          result: { recovered: true },
          now: '2026-12-16T00:00:11.000Z',
          fencingToken: reclaimed.fencingToken!,
        })
      } finally {
        store.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('replays only the persisted final result', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true })
      const claimed = await store.claim(base)
      await store.complete(base.ownerId, claimed.record.invocationId, {
        status: 'succeeded',
        result: { answer: 42 },
        now: '2026-12-16T00:00:01.000Z',
        fencingToken: claimed.fencingToken!,
      })
      const replay = await store.claim({
        ...base,
        executionId: ExecutionIdOf.create(),
        now: T20,
        idempotent: false,
        leaseOwner: 'another',
      })
      expect(replay.claimed).toBe(false)
      expect(replay.fencingToken).toBeUndefined()
      expect(replay.record.status).toBe('succeeded')
      expect(replay.record.result).toEqual({ answer: 42 })
      expect(replay.record.attempt).toBe(1)
      expect(replay.record.leaseOwner).toBe(claimed.record.leaseOwner)
      const replayAgain = await store.claim({ ...base, now: T20 })
      expect(replayAgain.claimed).toBe(false)
      expect(replayAgain.record.result).toEqual({ answer: 42 })
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps outcome_unknown fail-closed for non-idempotent calls after lease expiry', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: false })
      const initial = await store.claim(base)
      // Active lease duplicate: no second owner, no concurrent execution.
      const duplicate = await store.claim({ ...base, leaseOwner: 'duplicate' })
      expect(duplicate.claimed).toBe(false)
      expect(duplicate.record.status).toBe('running')
      expect(duplicate.record.leaseOwner).toBe(initial.record.leaseOwner)

      const expired = await store.claim({ ...base, now: T10, leaseOwner: 'late-owner' })
      expect(expired.claimed).toBe(false)
      expect(expired.record.status).toBe('outcome_unknown')
      expect(expired.record.attempt).toBe(1)
      expect(expired.record.leaseExpiresAt).toBe(T10)

      const afterUnknown = await store.claim({ ...base, now: T20, leaseOwner: 'later-owner' })
      expect(afterUnknown.claimed).toBe(false)
      expect(afterUnknown.record.status).toBe('outcome_unknown')
      expect(afterUnknown.record.attempt).toBe(1)
      await expectFencingRejection(
        store.markOutcomeUnknown(base.ownerId, initial.record.invocationId, T20, initial.fencingToken!),
      )
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles the complete/reclaim race without allowing an expired owner to win', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      // Ordering A: complete arrives at expiry before reclaim.
      const baseA = baseClaim({ idempotent: true, idempotencyKey: 'race-a', leaseOwner: 'owner-a' })
      const claimedA = await store.claim(baseA)
      const resultsA = await Promise.all([
        store
          .complete(baseA.ownerId, claimedA.record.invocationId, {
            status: 'succeeded',
            result: { expired: true },
            now: T10,
            fencingToken: claimedA.fencingToken!,
          })
          .then(() => 'completed' as const)
          .catch((error: unknown) => (error instanceof NoraError ? 'rejected' as const : 'unexpected' as const)),
        store.claim({ ...baseA, now: T10, leaseOwner: 'owner-b' }).then((claim) => claim.claimed),
      ])
      expect(resultsA[0]).toBe('rejected')
      expect(resultsA[1]).toBe(true)
      const afterA = await store.getByKey(baseA.ownerId, baseA.idempotencyKey)
      expect(afterA?.status).toBe('running')
      expect(afterA?.attempt).toBe(2)
      expect(afterA?.fencingToken).toBe(2)
      expect(afterA?.result).toBeUndefined()

      // Ordering B: reclaim arrives at expiry before the stale complete.
      const baseB = baseClaim({ idempotent: true, idempotencyKey: 'race-b', leaseOwner: 'owner-a' })
      const claimedB = await store.claim(baseB)
      const reclaimedB = await store.claim({ ...baseB, now: T10, leaseOwner: 'owner-b' })
      expect(reclaimedB.claimed).toBe(true)
      expect(reclaimedB.fencingToken).toBe(2)
      await expectFencingRejection(
        store.complete(baseB.ownerId, claimedB.record.invocationId, {
          status: 'succeeded',
          result: { stale: true },
          now: '2026-12-16T00:00:11.000Z',
          fencingToken: claimedB.fencingToken!,
        }),
      )
      const afterB = await store.getByKey(baseB.ownerId, baseB.idempotencyKey)
      expect(afterB?.status).toBe('running')
      expect(afterB?.attempt).toBe(2)
      expect(afterB?.fencingToken).toBe(2)
      expect(afterB?.result).toBeUndefined()

      // Complete winning before expiry makes the later claim a replay only.
      const baseC = baseClaim({ idempotent: true, idempotencyKey: 'race-c', leaseOwner: 'owner-a' })
      const claimedC = await store.claim(baseC)
      await store.complete(baseC.ownerId, claimedC.record.invocationId, {
        status: 'succeeded',
        result: { won: true },
        now: '2026-12-16T00:00:09.000Z',
        fencingToken: claimedC.fencingToken!,
      })
      const after = await store.claim({ ...baseC, now: T10, leaseOwner: 'owner-b' })
      expect(after.claimed).toBe(false)
      expect(after.record.status).toBe('succeeded')
      expect(after.record.result).toEqual({ won: true })
      expect(after.record.attempt).toBe(1)
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('renews a lease only for the active holder and extends expiry without rotating the token', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const claimed = await store.claim(base)
      const renewed = await store.renewLease(base.ownerId, claimed.record.invocationId, '2026-12-16T00:00:09.000Z', 1, 10_000)
      expect(renewed.fencingToken).toBe(1)
      expect(renewed.leaseOwner).toBe('owner-a')
      expect(renewed.leaseExpiresAt).toBe('2026-12-16T00:00:19.000Z')
      expect(renewed.attempt).toBe(1)

      // Still owned at T15 because the renewal moved expiry to T19.
      const competing = await store.claim({ ...base, now: '2026-12-16T00:00:15.000Z', leaseOwner: 'owner-b' })
      expect(competing.claimed).toBe(false)
      expect(competing.record.leaseOwner).toBe('owner-a')
      expect(competing.record.fencingToken).toBe(1)

      await store.complete(base.ownerId, claimed.record.invocationId, {
        status: 'succeeded',
        result: { ok: true },
        now: '2026-12-16T00:00:18.000Z',
        fencingToken: 1,
      })
      const done = await store.getByKey(base.ownerId, base.idempotencyKey)
      expect(done?.status).toBe('succeeded')
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects renewal after expiry without reviving the expired lease', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const claimed = await store.claim(base)
      await expectFencingRejection(
        store.renewLease(base.ownerId, claimed.record.invocationId, T10, 1, 10_000),
      )
      const unchanged = await store.getByKey(base.ownerId, base.idempotencyKey)
      expect(unchanged?.leaseExpiresAt).toBe(T10)
      expect(unchanged?.fencingToken).toBe(1)
      const reclaimed = await store.claim({ ...base, now: T10, leaseOwner: 'owner-b' })
      expect(reclaimed.claimed).toBe(true)
      expect(reclaimed.fencingToken).toBe(2)
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects renewal by the previous owner after reclaim', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const claimedA = await store.claim(base)
      const claimedB = await store.claim({ ...base, now: T10, leaseOwner: 'owner-b' })
      expect(claimedB.claimed).toBe(true)
      expect(claimedB.fencingToken).toBe(2)
      await expectFencingRejection(
        store.renewLease(base.ownerId, claimedA.record.invocationId, '2026-12-16T00:00:11.000Z', 1, 10_000),
      )
      const afterRejectedOld = await store.getByKey(base.ownerId, base.idempotencyKey)
      expect(afterRejectedOld?.fencingToken).toBe(2)
      expect(afterRejectedOld?.leaseOwner).toBe('owner-b')
      const renewedB = await store.renewLease(
        base.ownerId,
        claimedB.record.invocationId,
        '2026-12-16T00:00:15.000Z',
        2,
        10_000,
      )
      expect(renewedB.fencingToken).toBe(2)
      expect(renewedB.leaseExpiresAt).toBe('2026-12-16T00:00:25.000Z')
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps renewal and reclaim mutually consistent when they race at the expiry boundary', async () => {
    const { dir, filePath } = makeTemp()
    const first = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    const second = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      for (let i = 0; i < 20; i += 1) {
        const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a', idempotencyKey: `race-${i}` })
        const claimedA = await first.claim(base)
        const [renewResult, reclaimResult] = await Promise.all([
          first
            .renewLease(base.ownerId, claimedA.record.invocationId, '2026-12-16T00:00:09.000Z', 1, 10_000)
            .then(() => 'renewed' as const, () => 'rejected' as const),
          second
            .claim({ ...base, now: T10, leaseOwner: 'owner-b' })
            .then((result) => (result.claimed ? 'reclaimed' as const : 'not-claimed' as const)),
        ])
        if (renewResult === 'renewed') {
          expect(reclaimResult).toBe('not-claimed')
        } else {
          expect(reclaimResult).toBe('reclaimed')
        }
        const record = await first.getByKey(base.ownerId, base.idempotencyKey)
        expect(record?.status).toBe('running')
        expect(record?.fencingToken).toBe(renewResult === 'renewed' ? 1 : 2)
        expect(record?.leaseOwner).toBe(renewResult === 'renewed' ? 'owner-a' : 'owner-b')
      }
    } finally {
      first.close()
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects renewal after the invocation reached a terminal state', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const base = baseClaim({ idempotent: true, leaseOwner: 'owner-a' })
      const claimed = await store.claim(base)
      await store.complete(base.ownerId, claimed.record.invocationId, {
        status: 'succeeded',
        result: { ok: true },
        now: '2026-12-16T00:00:09.000Z',
        fencingToken: 1,
      })
      await expectFencingRejection(
        store.renewLease(base.ownerId, claimed.record.invocationId, '2026-12-16T00:00:11.000Z', 1, 10_000),
      )
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('enforces the lease foreign key on SQLite and passes foreign_key_check', async () => {
    const { dir, filePath } = makeTemp()
    const store = SqliteToolInvocationStore.open(filePath, MIGRATIONS)
    try {
      const check = new DatabaseSync(filePath)
      try {
        check.exec('PRAGMA foreign_keys = ON;')
        expect(() =>
          check
            .prepare(
              `INSERT INTO tool_invocation_leases
                 (invocation_id, owner_id, lease_owner, lease_expires_at, fencing_token, updated_at)
               VALUES ('missing', 'owner', 'lease', ?, 1, ?)`,
            )
            .run(T10, T0),
        ).toThrow(/FOREIGN KEY constraint failed/i)
        const violations = check.prepare('PRAGMA foreign_key_check').all()
        expect(violations).toHaveLength(0)
      } finally {
        check.close()
      }
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
