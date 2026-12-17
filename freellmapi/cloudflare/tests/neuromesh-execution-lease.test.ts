/**
 * S4.2 — durable mission execution lease and fenced writes.
 *
 * Every case runs the real migration SQL (0001 + 0002 + 0008 + 0016 + 0017 + 0018) on an in-memory
 * SQLite behind the D1-shaped adapter, so the lease statements are the ones
 * production runs: the atomic acquire upsert, the owner-matched renew/release
 * and the fence predicate inside each execution-owned write.
 *
 * The lease never claims that a CLI turn stopped; the recovery gate over the
 * bridge's `session_status` is the only path that may replace an expired lease,
 * and it parks on everything short of a recorded, finished turn.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ExecutionOwnershipLostError, MissionStore } from '../src/agent-core/mission-store';
import type { BudgetUsage } from '../src/agent-core/budget';
import {
  MissionLeaseOwner,
  MissionLeaseStore,
  OwnershipLostError,
  fenceStore,
  leaseTimestamp,
} from '../src/neuromesh/lease';
import { recoveryGate } from '../src/neuromesh/recovery-gate';
import { runMission } from '../src/neuromesh/runner';
import { NeuromeshStore, type ExecutionMode } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = [
  '0001_missions.sql',
  '0002_mission_recovery.sql',
  '0008_neuromesh.sql',
  '0016_mission_cli_sessions.sql',
  '0017_mission_budget_ledger.sql',
  '0018_mission_execution_lease.sql',
].map((name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'));

const T0 = '2026-12-13T03:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const TTL = 60_000;

let seeded = 0;

function fresh(): { db: D1Database; store: NeuromeshStore; lease: MissionLeaseStore } {
  const db = createMemoryDb(migrations);
  return { db, store: new NeuromeshStore(db), lease: new MissionLeaseStore(db) };
}

async function seed(store: NeuromeshStore, mode: ExecutionMode = 'pro'): Promise<string> {
  const id = `msn_lease_${++seeded}`;
  await store.create(
    {
      id,
      idempotency_key: null,
      mode,
      objective: 'deliver a dark login form page',
      outcomes: ['a dark login form page'],
      acceptance_criteria: ['the page is delivered'],
      constraints: [],
      domains: ['backend'],
      model_route: 'freepi:particle',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    T0,
  );
  return id;
}

const nonLaunchingChat = () => {
  let calls = 0;
  const launch = (async () => {
    calls += 1;
    throw new Error('the engine must not be launched');
  }) as never;
  return { launch, calls: () => calls };
};

const usage = (overrides: Partial<BudgetUsage> = {}): BudgetUsage => ({
  attempted_calls: 3,
  confirmed_invocations: 3,
  unknown_outcomes: 0,
  transport_failures: 0,
  retries: 0,
  tool_calls: 2,
  prompt_tokens: 900,
  completion_tokens: 300,
  estimated_tokens: 0,
  missing_usage_records: 0,
  ...overrides,
});

describe('mission execution lease — atomic acquire', () => {
  it('acquires a free mission and records the attempt', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    const result = await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });
    expect(result).toMatchObject({ acquired: true, outcome: 'acquired', holder_attempt_id: 'a1' });
    const row = await lease.current(missionId);
    expect(row).toMatchObject({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1' });
    expect(row?.expires_at).toBe(at(TTL));
  });

  it('lets exactly one of two concurrent attempts win', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    const [first, second] = await Promise.all([
      lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0 }),
      lease.acquire({ mission_id: missionId, attempt_id: 'a2', owner: 'runner-2', now: T0 }),
    ]);
    const winners = [first, second].filter((entry) => entry.acquired);
    expect(winners).toHaveLength(1);
    const row = await lease.current(missionId);
    expect([first, second].find((entry) => entry.acquired)?.holder_attempt_id).toBe(row?.attempt_id);
    expect(row?.attempt_id).toBe(row?.attempt_id === 'a1' ? 'a1' : 'a2');
  });

  it('never replaces an unexpired lease, even when asked to replace an expired one', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });
    const second = await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(1_000),
      replace_expired: true,
    });
    expect(second).toMatchObject({ acquired: false, outcome: 'held_by_other', expired: false });
    expect((await lease.current(missionId))?.attempt_id).toBe('a1');
  });

  it('reports an expired lease as held until the explicit recovery gate allows replacement', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: 1_000 });

    const plain = await lease.acquire({ mission_id: missionId, attempt_id: 'a2', owner: 'runner-2', now: at(5_000) });
    expect(plain).toMatchObject({ acquired: false, outcome: 'held_by_other', expired: true });

    // The clock alone never authorizes takeover: without the gate's consent the
    // caller does not even ask for a replacement, so the row is untouched.
    expect(recoveryGate(null).decision).toBe('park');
    expect((await lease.current(missionId))?.attempt_id).toBe('a1');

    // With the gate's explicit consent the same statement replaces only the
    // expired row.
    const replaced = await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(5_000),
      replace_expired: true,
    });
    expect(replaced).toMatchObject({ acquired: true, outcome: 'acquired' });
    expect((await lease.current(missionId))?.attempt_id).toBe('a2');
  });

  it('fails closed when the lease table cannot be read', async () => {
    const db = createMemoryDb([
      readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
    ]); // 0008 only: no 0018
    const store = new NeuromeshStore(db);
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    await expect(
      lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0 }),
    ).rejects.toThrow(/mission_execution_lease acquire failed/);
  });
});

describe('mission execution lease — renew and release', () => {
  it('renews only for the owning attempt', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });
    expect(await lease.renew({ mission_id: missionId, attempt_id: 'a1', now: at(30_000), ttl_ms: TTL })).toBe(true);
    expect((await lease.current(missionId))?.expires_at).toBe(at(90_000));
    expect(await lease.renew({ mission_id: missionId, attempt_id: 'stale', now: at(30_000), ttl_ms: TTL })).toBe(false);
    // A lease left to expire is a lost lease: renewal never revives it.
    expect(await lease.renew({ mission_id: missionId, attempt_id: 'a1', now: at(500_000), ttl_ms: TTL })).toBe(false);
  });

  it('never lets a stale attempt release a newer attempt’s lease', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: 1_000 });
    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(5_000),
      replace_expired: true,
    });
    expect(await lease.release(missionId, 'a1')).toBe(false);
    expect((await lease.current(missionId))?.attempt_id).toBe('a2');
    expect(await lease.release(missionId, 'a2')).toBe(true);
    expect(await lease.current(missionId)).toBeNull();
  });
});

describe('fenced execution writes', () => {
  /** An owner whose fence clock the test controls. */
  const ownerOf = (
    lease: MissionLeaseStore,
    missionId: string,
    attemptId: string,
    clockMs: number,
    ttl: number = 60_000,
  ) => new MissionLeaseOwner(lease, missionId, attemptId, ttl, () => at(clockMs));

  it('stops a stale attempt from changing mission status', async () => {
    const { store, db } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: 1_000 });
    const staleStore = fenceStore(store, ownerOf(lease, missionId, 'a1', 0, 1_000), () => undefined);
    expect(await staleStore.claim(missionId, T0)).toBe(true);

    // A newer attempt takes the mission over after expiry.
    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(5_000),
      replace_expired: true,
    });
    await expect(staleStore.transition(missionId, 'completed', {}, { status: 'running' }, at(6_000))).rejects.toBeInstanceOf(
      OwnershipLostError,
    );
    await expect(staleStore.setStatus(missionId, 'failed', {}, at(6_000))).rejects.toBeInstanceOf(OwnershipLostError);
    expect((await store.get(missionId))?.status).toBe('running');
  });

  it('places the fence after the optional arguments a caller omits', async () => {
    const { store, db } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });
    const fenced = fenceStore(store, ownerOf(lease, missionId, 'a1', 0, TTL), () => undefined);
    expect(await fenced.claim(missionId, T0)).toBe(true);

    // `transition(id, status, patch, expect)` omits the optional `now`, the way
    // the runner applies a pause or cancellation. The fence must not land there.
    expect(await fenced.transition(missionId, 'paused', {}, { status: ['running', 'paused'] })).toBe(true);
    expect((await store.get(missionId))?.status).toBe('paused');

    // The same shorter call stays fenced once the attempt loses ownership.
    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(TTL + 5_000),
      replace_expired: true,
    });
    await expect(
      fenced.transition(missionId, 'cancelled', {}, { status: ['paused'] }),
    ).rejects.toBeInstanceOf(OwnershipLostError);
    expect((await store.get(missionId))?.status).toBe('paused');
  });

  it('stops a stale attempt from appending execution events and evidence', async () => {
    const { store, db } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: 1_000 });
    const staleStore = fenceStore(store, ownerOf(lease, missionId, 'a1', 0, 1_000), () => undefined);
    await staleStore.appendEvent(missionId, 'mission.running', {}, T0);

    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(5_000),
      replace_expired: true,
    });
    const before = await store.events(missionId, 0, 100);
    await expect(
      staleStore.appendEvent(missionId, 'mission.failed', { reason: 'stale' }, at(6_000)),
    ).rejects.toBeInstanceOf(OwnershipLostError);
    await expect(
      staleStore.recordEvidence(missionId, [{ task_id: 't1', status: 'verified' }], at(6_000)),
    ).rejects.toBeInstanceOf(OwnershipLostError);
    const after = await store.events(missionId, 0, 100);
    expect(after).toHaveLength(before.length);
    expect(await store.evidence(missionId)).toHaveLength(0);
  });

  it('does not touch the database for a write refused before it starts', async () => {
    const { db } = fresh();
    let prepares = 0;
    const counted = {
      prepare: () => {
        prepares += 1;
        throw new Error('no statement should be prepared for a lost attempt');
      },
    } as unknown as D1Database;
    const store = new NeuromeshStore(counted);
    const lease = new MissionLeaseStore(db);
    const owner = new MissionLeaseOwner(lease, 'msn_missing', 'a1', TTL);
    owner.markLost('lease_renew_failed');
    const fenced = fenceStore(store, owner, () => undefined);
    await expect(fenced.appendEvent('msn_missing', 'mission.failed', {}, T0)).rejects.toBeInstanceOf(OwnershipLostError);
    await expect(fenced.setStatus('msn_missing', 'failed', {}, T0)).rejects.toBeInstanceOf(OwnershipLostError);
    expect(prepares).toBe(0);
  });
});

describe('recovery gate over bridge session status', () => {
  it('blocks on a busy bridge', () => {
    expect(recoveryGate({ state: 'busy' })).toEqual({ decision: 'block', reason: 'bridge_busy' });
  });

  it('parks on an unknown bridge state', () => {
    expect(recoveryGate({ state: 'unknown', reason: 'transcript_unreadable' })).toEqual({
      decision: 'park',
      reason: 'bridge_unknown:transcript_unreadable',
    });
  });

  it('does not accept pane-only idle as proof a turn stopped', () => {
    expect(recoveryGate({ state: 'idle', turn_identity: 'unknown' })).toEqual({
      decision: 'park',
      reason: 'pane_only_idle',
    });
    expect(
      recoveryGate({ state: 'idle', turn_identity: 'known', active_turn: null }),
    ).toEqual({ decision: 'park', reason: 'pane_only_idle' });
  });

  it('parks on a stale or unconfirmed recorded turn and on registry loss', () => {
    expect(
      recoveryGate({
        state: 'idle',
        turn_identity: 'known',
        active_turn: { turn_id: 'turn-1', stale: true },
        evidence: { turn_completed: true },
      }),
    ).toEqual({ decision: 'park', reason: 'stale_turn' });
    expect(
      recoveryGate({
        state: 'idle',
        turn_identity: 'known',
        active_turn: { turn_id: 'turn-1' },
        evidence: { turn_completed: null },
      }),
    ).toEqual({ decision: 'park', reason: 'turn_end_unconfirmed' });
    expect(recoveryGate({ state: 'unknown', reason: 'registry_lost' })).toEqual({
      decision: 'park',
      reason: 'bridge_unknown:registry_lost',
    });
    expect(
      recoveryGate({ state: 'idle', turn_identity: 'unknown', evidence: { registry_lost: true } }),
    ).toEqual({ decision: 'park', reason: 'registry_lost' });
  });

  it('proceeds only on idle plus a recorded, finished turn', () => {
    expect(
      recoveryGate({
        state: 'idle',
        turn_identity: 'known',
        active_turn: { turn_id: 'turn-1' },
        evidence: { turn_completed: true },
      }),
    ).toEqual({ decision: 'proceed', reason: 'turn_confirmed_finished' });
    expect(recoveryGate(null)).toEqual({ decision: 'park', reason: 'probe_unavailable' });
  });
});

describe('runner ownership integration', () => {
  it('does not launch the engine when another attempt holds the lease', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'holder', owner: 'runner-1', now: T0 });
    const chat = nonLaunchingChat();
    const ran = await runMission({ store, launch: chat.launch }, missionId);
    expect(ran).toBe(false);
    expect(chat.calls()).toBe(0);
    expect((await store.get(missionId))?.status).toBe('queued');
    expect((await lease.current(missionId))?.attempt_id).toBe('holder');
  });

  it('releases only its own lease when the mission claim is refused', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await store.transition(missionId, 'completed', {}, { status: 'queued' }, T0);
    const chat = nonLaunchingChat();
    const ran = await runMission({ store, launch: chat.launch }, missionId);
    expect(ran).toBe(false);
    expect(chat.calls()).toBe(0);
    expect(await lease.current(missionId)).toBeNull();
  });

  it('parks an expired lease while the bridge reports busy and does not launch', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    // A lease that expired long ago by the runner's real clock.
    await lease.acquire({ mission_id: missionId, attempt_id: 'old', owner: 'runner-1', now: '2020-01-01T00:00:00.000Z', ttl_ms: 1_000 });
    const chat = nonLaunchingChat();
    const ran = await runMission(
      { store, launch: chat.launch, sessionStatus: async () => ({ state: 'busy' }) },
      missionId,
    );
    expect(ran).toBe(false);
    expect(chat.calls()).toBe(0);
    expect((await lease.current(missionId))?.attempt_id).toBe('old');
    expect((await store.get(missionId))?.status).toBe('queued');
  });
});

describe('usage accounting outside the fence', () => {
  it('keeps genuine spend monotonic and replay-idempotent across ownership loss', async () => {
    const { db, store, lease } = fresh();
    const missionId = await seed(store);
    const missions = new MissionStore(db);
    // The ledger's FK points at the engine's `missions` row for the same id.
    await db
      .prepare('INSERT INTO missions (mission_id, objective, status) VALUES (?, ?, ?)')
      .bind(missionId, 'deliver a dark login form page', 'running')
      .run();
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0 });
    await missions.saveBudgetLedger(missionId, usage());

    // Ownership moves to a new attempt; the old one replays the same checkpoint
    // and then reports less. Spend must neither disappear nor double.
    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(999_999),
      replace_expired: true,
    }).catch(() => undefined);
    await missions.saveBudgetLedger(missionId, usage());
    await missions.saveBudgetLedger(missionId, usage({ attempted_calls: 1, confirmed_invocations: 1, prompt_tokens: 10 }));

    const ledger = await missions.getBudgetLedger(missionId);
    expect(ledger?.consumed).toMatchObject({ attempted_calls: 3, confirmed_invocations: 3, prompt_tokens: 900 });
  });
});

describe('engine writes are fenced against the same lease', () => {
  const ENGINE = 'msn-engine-1';

  async function engineFixture() {
    const { db, store } = fresh();
    const host = await seed(store);
    const lease = new MissionLeaseStore(db);
    await lease.acquire({ mission_id: host, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });
    const engine = (attempt_id: string) =>
      new MissionStore(db, {
        fence: {
          host_mission_id: host,
          attempt_id,
          now: () => at(0),
          owned: () => lease.owned({ mission_id: host, attempt_id }),
        },
      });
    return { db, host, lease, engine };
  }

  function event(seq: number) {
    return {
      event_id: `evt-${seq}`,
      run_id: `${ENGINE}-run`,
      seq,
      type: 'mission_started' as const,
      mission_id: ENGINE,
      task_id: null,
      agent_id: null,
    } as never;
  }

  it('fences the ledger ceiling to the owning attempt while spend stays credit-only', async () => {
    const { db, host, lease, engine } = await engineFixture();
    // The ledger's FK points at the engine's `missions` row for the same id.
    await db
      .prepare('INSERT INTO missions (mission_id, objective, status) VALUES (?, ?, ?)')
      .bind(ENGINE, 'probe', 'running')
      .run();
    await engine('a1').saveBudgetLedger(ENGINE, usage(), { max_model_calls: 12 });

    await lease.acquire({
      mission_id: host,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(TTL + 1_000),
      replace_expired: true,
    });

    // A stale attempt may still add its own genuine spend (monotonic) — that
    // lands first — but it must not rewrite the mission's execution ceiling,
    // and the refusal surfaces as ownership loss.
    await expect(
      engine('a1').saveBudgetLedger(ENGINE, usage({ attempted_calls: 5 }), { max_model_calls: 1 }),
    ).rejects.toBeInstanceOf(ExecutionOwnershipLostError);

    const ledger = await new MissionStore(db).getBudgetLedger(ENGINE);
    expect(ledger?.consumed.attempted_calls).toBe(5);
    expect(ledger?.configured).toMatchObject({ max_model_calls: 12 });
  });

  it('lets the owning attempt write every execution-owned engine row', async () => {
    const { db, engine } = await engineFixture();
    const owned = engine('a1');
    await owned.startMission({
      mission_id: ENGINE,
      run_id: `${ENGINE}-run`,
      objective: 'probe',
      lifecycle_status: 'created',
      legacy_status: 'running',
    });
    await owned.saveRuntimeState(ENGINE, { lifecycle_status: 'running', run_id: `${ENGINE}-run` });
    await owned.saveTaskState({ mission_id: ENGINE, plan_version: 1, task_id: 't1', status: 'running' });
    await owned.beginAttempt({ mission_id: ENGINE, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'research_engineer' });
    await owned.finishAttempt({ mission_id: ENGINE, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'completed' });
    expect(await owned.appendEvent(ENGINE, event(1))).toBe(true);
    expect(
      await owned.recordEvidence(ENGINE, { plan_version: 1, criterion_id: 'REQ-1', task_id: 't1', kind: 'artifact', detail: 'ok' }),
    ).toBe(true);

    const runtime = await new MissionStore(db).getRuntime(ENGINE);
    expect(runtime?.lifecycle_status).toBe('running');
    expect(runtime?.run_id).toBe(`${ENGINE}-run`);
  });

  it('refuses every execution-owned engine write after the attempt loses the lease', async () => {
    const { db, host, lease, engine } = await engineFixture();
    await engine('a1').startMission({
      mission_id: ENGINE,
      run_id: `${ENGINE}-run`,
      objective: 'probe',
      lifecycle_status: 'created',
      legacy_status: 'running',
    });
    await engine('a1').saveRuntimeState(ENGINE, { lifecycle_status: 'running', run_id: `${ENGINE}-run` });
    await engine('a1').saveTaskState({ mission_id: ENGINE, plan_version: 1, task_id: 't1', status: 'running' });
    await engine('a1').beginAttempt({
      mission_id: ENGINE,
      plan_version: 1,
      task_id: 't1',
      attempt_no: 1,
      agent_id: 'research_engineer',
    });

    // The lease expires and a newer attempt takes the mission over.
    await lease.acquire({
      mission_id: host,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(TTL + 1_000),
      replace_expired: true,
    });
    const current = engine('a2');
    await current.saveRuntimeState(ENGINE, { lifecycle_status: 'paused' });
    await current.saveTaskState({ mission_id: ENGINE, plan_version: 1, task_id: 't1', status: 'blocked' });
    expect(await current.appendEvent(ENGINE, event(3))).toBe(true);

    const stale = engine('a1');
    await expect(stale.saveRuntimeState(ENGINE, { lifecycle_status: 'failed' })).rejects.toBeInstanceOf(
      ExecutionOwnershipLostError,
    );
    await expect(
      stale.saveTaskState({ mission_id: ENGINE, plan_version: 1, task_id: 't1', status: 'failed' }),
    ).rejects.toBeInstanceOf(ExecutionOwnershipLostError);
    await expect(
      stale.beginAttempt({ mission_id: ENGINE, plan_version: 1, task_id: 't2', attempt_no: 1, agent_id: 'x' }),
    ).rejects.toBeInstanceOf(ExecutionOwnershipLostError);
    await expect(
      stale.finishAttempt({ mission_id: ENGINE, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'failed' }),
    ).rejects.toBeInstanceOf(ExecutionOwnershipLostError);
    await expect(stale.appendEvent(ENGINE, event(2))).rejects.toBeInstanceOf(ExecutionOwnershipLostError);
    await expect(
      stale.recordEvidence(ENGINE, { plan_version: 1, criterion_id: 'REQ-2', task_id: 't1', kind: 'artifact', detail: 'stale' }),
    ).rejects.toBeInstanceOf(ExecutionOwnershipLostError);

    // Nothing the stale attempt wrote survives the newer attempt's projection.
    const reloaded = new MissionStore(db);
    expect((await reloaded.getRuntime(ENGINE))?.lifecycle_status).toBe('paused');
    expect((await reloaded.getTasks(ENGINE)).find((task) => task.task_id === 't1')).toMatchObject({ status: 'blocked' });
    expect((await reloaded.listEvents(ENGINE, { limit: 100 })).map((row) => row.event_id)).toEqual(['evt-3']);
    expect(await reloaded.listEvidence(ENGINE, { limit: 100 })).toHaveLength(0);
    expect(await reloaded.getAttempts(ENGINE)).toMatchObject([{ task_id: 't1', attempt_no: 1, status: 'running' }]);

    // Usage accounting stays outside the fence: spend recorded by the stale
    // attempt is genuine and must survive.
    await stale.saveBudgetLedger(ENGINE, usage());
    expect((await reloaded.getBudgetLedger(ENGINE))?.consumed.attempted_calls).toBe(3);
  });
});

describe('control and terminal CAS semantics stay intact', () => {
  it('keeps pause/cancel gates and caller control writes outside the fence', async () => {
    const { store, lease } = fresh();
    const missionId = await seed(store);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0 });

    await store.requestControl(missionId, 'pause', T0);
    expect(await store.claim(missionId, T0, { attempt_id: 'a1', now: T0 })).toBe(false);
    expect((await store.get(missionId))?.pause_requested).toBe(true);

    expect(await store.transition(missionId, 'running', {}, { status: 'queued' }, T0)).toBe(true);
    // A CAS against a status the row no longer holds still fails.
    expect(await store.transition(missionId, 'paused', {}, { status: 'queued' }, T0)).toBe(false);
    expect(await store.transition(missionId, 'cancelled', {}, { status: 'running' }, T0)).toBe(true);
    expect((await store.get(missionId))?.status).toBe('cancelled');
  });
});

interface OpenStream {
  response: Response;
  send(frame: { type: string; run_id: string; data: Record<string, unknown> }): void;
  close(): void;
}

function openStream(): OpenStream {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    response: new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
    send(frame) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
    },
    close() {
      controller.close();
    },
  };
}

describe('terminal settlement is fenced by the execution lease', () => {
  const RUN = 'run-settle-fence-1';

  it('refuses terminal status, result and events once another attempt owns the mission', async () => {
    const { db, store } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    const stream = openStream();
    let attached!: () => void;
    const attachedAt = new Promise<void>((resolve) => {
      attached = resolve;
    });
    const launch = (async () => {
      stream.send({ type: 'run_started', run_id: RUN, data: {} });
      return stream.response;
    }) as never;

    const pending = runMission({ store, launch }, missionId, { onLaunched: () => attached() });
    await attachedAt;
    const first = await lease.current(missionId);
    expect(first?.attempt_id).toBeTruthy();

    // The attempt loses the lease while the run is still live — what a stalled
    // runner looks like after a takeover. The final frame then asks to settle.
    await db.prepare('DELETE FROM mission_execution_lease WHERE mission_id = ?').bind(missionId).run();
    await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: new Date().toISOString(),
    });
    stream.send({
      type: 'run_final',
      run_id: RUN,
      data: {
        status: 'completed',
        task_results: [{ task_id: 't1', status: 'completed' }],
        mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      },
    });
    stream.close();

    const ran = await pending.catch((error: unknown) => error);
    expect(ran).toBe(false);

    const row = await store.get(missionId);
    expect(row?.status).toBe('running');
    expect(row?.result ?? null).toBeNull();
    expect(row?.finished_at ?? null).toBeNull();
    const types = (await store.events(missionId, 0, 100)).map((event) => event.kind);
    expect(types).not.toContain('mission_completed');
    expect(types).not.toContain('mission_failed');

    // The dead run must not release the live attempt's ownership.
    expect((await lease.current(missionId))?.attempt_id).toBe('a2');

    // Control-plane writes stay outside the execution fence: pause still lands.
    await store.requestControl(missionId, 'pause', new Date().toISOString());
    expect(await store.transition(missionId, 'paused', {}, { status: 'running' }, new Date().toISOString())).toBe(true);
    expect((await store.get(missionId))?.status).toBe('paused');
  });

  it('holds the store fence parameters to the owning attempt on direct calls', async () => {
    const { db, store } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);
    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });

    // A stale fence on the parameter itself changes nothing...
    expect(await store.transition(missionId, 'completed', {}, { status: 'queued' }, T0, { attempt_id: 'ghost', now: T0 })).toBe(
      false,
    );
    expect(await store.setStatus(missionId, 'failed', {}, T0, { attempt_id: 'ghost', now: T0 })).toBe(false);
    expect((await store.get(missionId))?.status).toBe('queued');

    // ...while the owning attempt's fence applies.
    expect(await store.transition(missionId, 'running', {}, { status: 'queued' }, T0, { attempt_id: 'a1', now: T0 })).toBe(
      true,
    );
    expect(await store.setStatus(missionId, 'running', {}, T0, { attempt_id: 'a1', now: T0 })).toBe(true);
    expect((await store.get(missionId))?.status).toBe('running');

    // An expired fence is stale too, even for the recorded attempt.
    expect(
      await store.transition(missionId, 'failed', {}, { status: 'running' }, at(TTL + 1), { attempt_id: 'a1', now: at(TTL + 1) }),
    ).toBe(false);
    expect((await store.get(missionId))?.status).toBe('running');
  });
});

describe('transition enforces its own execution fence', () => {
  it('refuses a stale direct transition without reaching appendEvent or recordEvidence', async () => {
    const { db, store } = fresh();
    const missionId = await seed(store);
    const lease = new MissionLeaseStore(db);

    // Count the sibling fenced writes: a transition refused by its own fence
    // must never fall through to an event insert or an evidence row.
    const siblings = { appendEvent: 0, recordEvidence: 0 };
    const counted = new Proxy(store, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property === 'appendEvent' || property === 'recordEvidence') {
          const key = property;
          return (...args: unknown[]) => {
            siblings[key] += 1;
            return (value as (...call: unknown[]) => Promise<unknown>).apply(target, args);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as NeuromeshStore;

    await lease.acquire({ mission_id: missionId, attempt_id: 'a1', owner: 'runner-1', now: T0, ttl_ms: TTL });

    // The owning attempt's lease has expired, so the row-level fence predicate
    // matches no lease and the UPDATE lands zero rows.
    const stale = new MissionLeaseOwner(lease, missionId, 'a1', TTL, () => at(TTL + 1));
    const fenced = fenceStore(counted, stale, () => {});
    const rejected = await fenced.transition(missionId, 'running', {}, { status: 'queued' }).catch((error: unknown) => error);

    expect(rejected).toBeInstanceOf(OwnershipLostError);
    expect((rejected as OwnershipLostError).reason).toBe('transition_fenced_out');

    const unchanged = await store.get(missionId);
    expect(unchanged?.status).toBe('queued');
    expect(unchanged?.result ?? null).toBeNull();
    expect(unchanged?.finished_at ?? null).toBeNull();
    expect(siblings).toEqual({ appendEvent: 0, recordEvidence: 0 });

    // Control: the current owner's fence lets the same transition through.
    const takeover = await lease.acquire({
      mission_id: missionId,
      attempt_id: 'a2',
      owner: 'runner-2',
      now: at(TTL + 2),
      ttl_ms: TTL,
      replace_expired: true,
    });
    expect(takeover.acquired).toBe(true);
    const live = new MissionLeaseOwner(lease, missionId, 'a2', TTL, () => at(TTL + 2));
    const liveFenced = fenceStore(counted, live, () => {});

    expect(await liveFenced.transition(missionId, 'running', {}, { status: 'queued' })).toBe(true);
    expect((await store.get(missionId))?.status).toBe('running');
    expect(siblings).toEqual({ appendEvent: 0, recordEvidence: 0 });
  });
});
