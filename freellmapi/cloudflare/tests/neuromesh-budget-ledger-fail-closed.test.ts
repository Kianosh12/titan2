/**
 * Agent Pro budget — fail closed when the durable ledger is unusable.
 *
 * The durable ledger is the only record of what a mission already spent. When
 * migration 0017 has not been applied (or the database fails), Agent Pro must
 * refuse to create, start, resume or extend a mission — never run against a
 * fabricated zero — and must keep the existing consumption for when the ledger
 * comes back. Every test below drives the production store, route, runner or
 * Worker handler over real SQLite behind the in-memory D1 fixture.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MissionStore } from '../src/agent-core/mission-store';
import { AGENT_PRO_BUDGET } from '../src/agent-core/budget';
import { DEFAULT_BUDGET } from '../src/agent-core/contracts';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { runMission, missionSessionKey, type TeamRunLauncher } from '../src/neuromesh/runner';
import { NeuromeshStore } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';
import type { BudgetUsage } from '../src/agent-core/budget';

const HERE = dirname(fileURLToPath(import.meta.url));
const sql = (name: string) => readFileSync(resolve(HERE, '../d1/migrations', name), 'utf8');

/** The host surface (missions, events) plus the engine tables the ledger reads. */
const baseNames = ['0001_missions.sql', '0002_mission_recovery.sql', '0008_neuromesh.sql', '0018_mission_execution_lease.sql'];
const base = baseNames.map(sql);
const withLedger = [...baseNames, '0017_mission_budget_ledger.sql'].map(sql);

const NOW = '2026-12-12T00:00:00.000Z';
const MISSION = 'msn_fail_closed';
const ENGINE_MISSION = 'eng_fail_closed';
const RUN_ID = 'run-fail-closed';

function deps(over: Partial<NeuromeshDeps> = {}): NeuromeshDeps {
  return {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: false },
    launch: async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    waitUntil: () => {},
    now: () => NOW,
    ...over,
  };
}

function usage(over: Partial<BudgetUsage> = {}): BudgetUsage {
  return {
    attempted_calls: 0,
    confirmed_invocations: 0,
    transport_failures: 0,
    unknown_outcomes: 0,
    retries: 0,
    tool_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    estimated_tokens: 0,
    missing_usage_records: 0,
    ...over,
  };
}

async function seedHostMission(db: D1Database, mode: 'pro' | 'light' | 'chat' = 'pro', id = MISSION) {
  const store = new NeuromeshStore(db);
  await store.create(
    {
      id,
      idempotency_key: null,
      mode,
      objective: 'Fail-closed fixture mission',
      outcomes: [],
      acceptance_criteria: [],
      constraints: [],
      domains: ['backend'],
      model_route: 'auto',
      execution: { default_analysis_level: 'balanced' },
      model_assignments: {},
      max_parallel: null,
    },
    NOW,
  );
  await store.setStatus(id, 'running', { runner_run_id: RUN_ID }, NOW);
  return store;
}

async function seedEngineMission(db: D1Database) {
  const engine = new MissionStore(db);
  await engine.startMission({
    mission_id: ENGINE_MISSION,
    run_id: RUN_ID,
    objective: 'Fail-closed fixture mission',
    lifecycle_status: 'running',
    legacy_status: 'running',
  });
  return engine;
}

function createRequest(mode: 'pro' | 'light'): Request {
  return new Request('https://worker.test/v1/neuromesh/missions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode, objective: 'Add an invoice export endpoint.' }),
  });
}

function budgetRequest(method: 'GET' | 'POST', body?: unknown): Request {
  return new Request(`https://worker.test/v1/neuromesh/missions/${MISSION}/budget`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A D1 that fails every ledger query with the given error (a transient D1 failure). */
function failingLedger(error: string): (db: D1Database) => D1Database {
  return (db) =>
    ({
      prepare(query: string) {
        if (/mission_budget_ledger/i.test(query)) throw new Error(error);
        return (db as unknown as { prepare: (q: string) => unknown }).prepare(query);
      },
    }) as unknown as D1Database;
}

/**
 * The real HTTP control route for the fixture mission, as the Worker routes it.
 */
function controlRoute(db: D1Database, action: 'cancel' | 'pause' | 'resume', over: Partial<NeuromeshDeps> = {}) {
  return handleNeuromesh(
    new Request(`https://worker.test/v1/neuromesh/missions/${MISSION}/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }),
    db,
    deps(over),
  );
}

async function eventKinds(db: D1Database, missionId: string): Promise<string[]> {
  const rows = await db
    .prepare('SELECT kind FROM neuromesh_mission_events WHERE mission_id = ? ORDER BY seq')
    .bind(missionId)
    .all<{ kind: string }>();
  return rows.results.map((row) => row.kind);
}

describe('ledger availability', () => {
  it('names a missing migration as `missing`, never as an empty ledger', async () => {
    const db = createMemoryDb(base);
    expect(await new MissionStore(db).budgetLedgerStatus()).toEqual({
      state: 'missing',
      detail: expect.stringMatching(/no such table: mission_budget_ledger/i),
    });
    // Reading spend must throw, not answer null: null is what resume adopted as zero.
    await expect(new MissionStore(db).getBudgetLedger(ENGINE_MISSION)).rejects.toThrow(/0017_mission_budget_ledger/);
    await expect(new MissionStore(db).saveBudgetLedger(ENGINE_MISSION, usage(), null)).rejects.toThrow(
      /0017_mission_budget_ledger/,
    );
  });

  it('separates a transient database failure from a missing table', async () => {
    const db = createMemoryDb(withLedger);
    const status = await new MissionStore(failingLedger('D1_ERROR: Network connection lost.')(db)).budgetLedgerStatus();
    expect(status.state).toBe('unavailable');
    expect(status.detail).toMatch(/Network connection lost/);
    // The healthy database is still available, so the difference is the error,
    // not the schema.
    expect((await new MissionStore(db).budgetLedgerStatus()).state).toBe('available');
  });
});

describe('fail closed at mission creation', () => {
  it('refuses an Agent Pro mission with 503 budget_ledger_unavailable and creates nothing', async () => {
    const db = createMemoryDb(base);
    const response = await handleNeuromesh(createRequest('pro'), db, deps());
    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('budget_ledger_unavailable');
    expect(body.error.ledger).toEqual({ status: 'missing', detail: expect.any(String) });
    expect(body.ledger.status).toBe('missing');
    // No mission row and no launch: creation was refused before anything ran.
    const rows = await db.prepare('SELECT COUNT(*) AS n FROM neuromesh_missions').first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect((await handleNeuromesh(createRequest('pro'), db, deps({ launch: () => Promise.reject(new Error('launched')) }))).status).toBe(503);
  });

  it('does not gate a chat/light mission on the ledger', async () => {
    const db = createMemoryDb(base);
    const response = await handleNeuromesh(createRequest('light'), db, deps());
    const body = (await response.json().catch(() => ({}))) as any;
    // Whatever this fixture database answers next (model availability 503), it
    // is never the Agent Pro ledger refusal, and no ledger state is reported.
    expect(response.status === 503 ? body?.error?.code : null).not.toBe('budget_ledger_unavailable');
    expect(body?.ledger).toBeUndefined();
  });
});

describe('fail closed at execution startup', () => {
  it('does not launch a pro mission while the ledger is missing, and leaves it untouched', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'queued', {}, NOW);
    let launches = 0;
    await runMission(
      { store, launch: async () => (launches++, new Response('{}', { headers: { 'content-type': 'application/json' } })) },
      MISSION,
      {},
    );
    expect(launches).toBe(0);
    expect((await store.get(MISSION))?.status).toBe('queued');
    expect(await eventKinds(db, MISSION)).toContain('mission.budget_ledger_unavailable');
    const payload = await db
      .prepare(
        "SELECT payload FROM neuromesh_mission_events WHERE mission_id = ? AND kind = 'mission.budget_ledger_unavailable'",
      )
      .bind(MISSION)
      .first<{ payload: string }>();
    expect(JSON.parse(payload!.payload)).toMatchObject({ code: 'budget_ledger_unavailable', state: 'missing' });
  });

  it('still starts a non-pro mission (Agent Lite is not blocked by this gate)', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db, 'light');
    // Whatever this fixture's model lookup does later, the launch gate must let
    // the mission through: the claim turns it `running`.
    await runMission({ store, launch: async () => new Response('{}') }, MISSION, {}).catch(() => undefined);
    expect((await store.get(MISSION))?.status).not.toBe('queued');
    expect(await eventKinds(db, MISSION)).not.toContain('mission.budget_ledger_unavailable');
  });
});

/**
 * A store whose ledger probe blocks until the test releases it. The claim has
 * already been taken when `reached` resolves, so a cancel can be landed inside
 * the real preflight window instead of racing the runner by luck.
 */
function gatedLedgerProbe(store: NeuromeshStore): {
  store: NeuromeshStore;
  reached: Promise<void>;
  release: () => void;
} {
  let entered = () => {};
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wrapped = new Proxy(store, {
    get(target, property, receiver) {
      if (property === 'budgetLedgerStatus') {
        return async () => {
          entered();
          await gate;
          return target.budgetLedgerStatus();
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as NeuromeshStore;
  return { store: wrapped, reached, release };
}

/** One SSE channel that stays open until the runner aborts it, as the bridge does. */
function heldChannel(): { launch: TeamRunLauncher; aborted: () => boolean } {
  const encoder = new TextEncoder();
  let aborted = false;
  let close = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'run_started' })}\n\n`));
      close = () => {
        try {
          controller.close();
        } catch {
          // already closed by the abort path
        }
      };
    },
  });
  const launch: TeamRunLauncher = async (_body, overrides) => {
    overrides?.cancellation?.signal?.addEventListener('abort', () => {
      aborted = true;
      close();
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { launch, aborted: () => aborted };
}

describe('execution startup — claim before the ledger gate', () => {
  it('settles a cancel that lands during the ledger preflight once, and starts no model call', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'queued', {}, NOW);
    const gated = gatedLedgerProbe(store);
    let launches = 0;
    const running = runMission(
      { store: gated.store, launch: async () => (launches++, new Response('{}')) },
      MISSION,
      {},
    );

    await gated.reached;
    // The mission is claimed while the probe runs: the cancellation must not be
    // able to make the claim fail, and must survive the give-back untouched.
    expect((await store.get(MISSION))?.status).toBe('running');
    await store.requestControl(MISSION, 'cancel', NOW);
    gated.release();
    await running;

    const mission = await store.get(MISSION);
    expect(launches).toBe(0);
    expect(mission?.status).toBe('cancelled');
    expect(mission?.error?.code).toBe('cancelled');
    expect(mission?.finished_at).toBeTruthy();
    const kinds = await eventKinds(db, MISSION);
    expect(kinds).toContain('mission.budget_ledger_unavailable');
    expect(kinds).not.toContain('mission.running');
    expect(kinds.filter((kind) => kind === 'mission_cancelled')).toHaveLength(1);

    // A repeated cancel settles nothing further.
    await store.requestControl(MISSION, 'cancel', NOW);
    await runMission({ store, launch: async () => (launches++, new Response('{}')) }, MISSION, {});
    expect(launches).toBe(0);
    expect((await eventKinds(db, MISSION)).filter((kind) => kind === 'mission_cancelled')).toHaveLength(1);
  });

  it('aborts the in-flight channel when a cancel lands during the ledger preflight', async () => {
    const db = createMemoryDb(withLedger);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'queued', {}, NOW);
    const gated = gatedLedgerProbe(store);
    const channel = heldChannel();
    const running = runMission({ store: gated.store, launch: channel.launch }, MISSION, { stallMs: 60_000 });

    await gated.reached;
    await store.requestControl(MISSION, 'cancel', NOW);
    gated.release();
    await running;

    expect(channel.aborted()).toBe(true);
    const mission = await store.get(MISSION);
    expect(mission?.status).toBe('cancelled');
    expect(mission?.error?.code).toBe('cancelled');
    expect((await eventKinds(db, MISSION)).filter((kind) => kind === 'mission_cancelled')).toHaveLength(1);
  });

  it('gives the claim back so the same mission starts once the ledger is applied', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'queued', {}, NOW);
    let launches = 0;
    const launch: TeamRunLauncher = async () => {
      launches++;
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    };

    await runMission({ store, launch }, MISSION, {});
    const refused = await store.get(MISSION);
    expect(refused?.status).toBe('queued');
    expect(refused?.started_at).toBeNull();
    expect(refused?.cancellation_requested).toBe(false);
    expect(refused?.runner_run_id).toBe(RUN_ID);
    expect(launches).toBe(0);

    await db.exec(sql('0017_mission_budget_ledger.sql'));
    await runMission({ store, launch }, MISSION, {}).catch(() => undefined);
    expect(launches).toBe(1);
  });
});

describe('HTTP cancellation during the ledger preflight', () => {
  it('settles the mission once through the real control route and launches nothing', async () => {
    // The ledger is available here: the probe is held open by the gate, not by a
    // missing table, so the runner is genuinely inside its startup window.
    const db = createMemoryDb(withLedger);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'queued', {}, NOW);
    const gated = gatedLedgerProbe(store);
    let launches = 0;
    const releases: string[] = [];
    const releaseSession = async (key: string) => {
      releases.push(key);
    };
    const running = runMission(
      {
        store: gated.store,
        launch: async () => (launches++, new Response('{}', { headers: { 'content-type': 'application/json' } })),
        releaseSession,
      },
      MISSION,
      {},
    );

    await gated.reached;
    expect((await store.get(MISSION))?.status).toBe('running');
    // The control route runs in an isolate that holds no live handle for this
    // run, so it settles the row itself: status, terminal event, release.
    const cancelled = await controlRoute(db, 'cancel', { releaseCliSession: releaseSession });
    expect(cancelled.status).toBe(200);
    gated.release();
    await running;

    // No model call, no channel, and nothing appended after the cancellation.
    expect(launches).toBe(0);
    const mission = await store.get(MISSION);
    expect(mission?.status).toBe('cancelled');
    // The route settled it: finished, and no launch ever took the row back.
    expect(mission?.finished_at).toBe(NOW);
    const kinds = await eventKinds(db, MISSION);
    expect(kinds).not.toContain('mission.running');
    expect(kinds.filter((kind) => kind === 'mission_cancelled')).toHaveLength(1);
    // One conversation release: the route's. A run that launched behind it would
    // give the session back a second time from its stale settle.
    expect(releases).toEqual([missionSessionKey(MISSION)]);

    // A repeated cancel is refused as terminal and records nothing further.
    const again = await controlRoute(db, 'cancel', { releaseCliSession: releaseSession });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).error.code).toBe('mission_terminal');
    expect((await eventKinds(db, MISSION)).filter((kind) => kind === 'mission_cancelled')).toHaveLength(1);
    expect(releases).toHaveLength(1);
    expect((await store.get(MISSION))?.status).toBe('cancelled');
  });
});

describe('resume mode resolution', () => {
  const engineTables = ['0001_missions.sql', '0002_mission_recovery.sql', '0003_mission_tool_budget.sql', '0008_neuromesh.sql'];

  it('names pro and light, and answers unknown for chat, an absent run and a failed lookup', async () => {
    for (const mode of ['pro', 'light', 'chat'] as const) {
      const db = createMemoryDb(engineTables.map(sql));
      const store = await seedHostMission(db, mode);
      expect(await store.runnerRunMode(RUN_ID), mode).toBe(mode === 'chat' ? 'unknown' : mode);
      // The same question asked about a run no host row owns.
      expect(await store.runnerRunMode('run-not-this-one'), mode).toBe('unknown');
    }
    const db = createMemoryDb(engineTables.map(sql));
    const store = await seedHostMission(db);
    expect(await store.runnerRunMode(null)).toBe('unknown');
    // A lookup that fails answers unknown too: it never confirms Agent Lite.
    const broken = failingLedger('D1_ERROR: Network connection lost.')(createMemoryDb(engineTables.map(sql)));
    expect(await new NeuromeshStore(broken).runnerRunMode(RUN_ID)).toBe('unknown');
  });

  it('refuses a chat mission resume on a database without migration 0017', async () => {
    // `chat` is a registered execution mode, but nothing states whether its
    // engine run may resume without durable spend checkpoints, so it is not
    // silently treated as Agent Lite.
    const db = createMemoryDb(engineTables.map(sql));
    const engine = await seedEngineMission(db);
    await engine.saveRuntimeState(ENGINE_MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
    const store = await seedHostMission(db, 'chat');
    const { handleMissionResume } = await import('../src/worker');

    const response = await handleMissionResume(
      new Request('https://worker.test/v1/missions/eng_fail_closed/resume', { method: 'POST', body: '{}' }),
      { DB: db } as never,
      ENGINE_MISSION,
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('budget_ledger_unavailable');
    expect(body.error.mission_mode).toBe('unknown');
    expect(await store.get(MISSION)).toMatchObject({ status: 'running' });
  });
});

describe('fail closed at mission resume', () => {
  it('resumes a confirmed Agent Lite mission on a database without migration 0017', async () => {
    // The engine tables plus the host surface, and deliberately no
    // 0017_mission_budget_ledger: Agent Lite never had a durable ledger.
    const db = createMemoryDb(['0001_missions.sql', '0002_mission_recovery.sql', '0003_mission_tool_budget.sql', '0008_neuromesh.sql'].map(sql));
    const engine = await seedEngineMission(db);
    // A finished mission: the resume must get past the ledger gate and be
    // refused by its real state, which is what makes the scoping observable.
    await engine.saveRuntimeState(ENGINE_MISSION, { lifecycle_status: 'completed', run_id: RUN_ID });
    const store = await seedHostMission(db, 'light');
    expect(await new MissionStore(db).budgetLedgerStatus()).toMatchObject({ state: 'missing' });
    const { handleMissionResume } = await import('../src/worker');

    const response = await handleMissionResume(
      new Request('https://worker.test/v1/missions/eng_fail_closed/resume', { method: 'POST', body: '{}' }),
      { DB: db } as never,
      ENGINE_MISSION,
    );
    // Never the ledger refusal: the stored mission answered for itself.
    expect(response.status).toBe(409);
    const body = (await response.json()) as any;
    expect(body.object).toBe('mission_resume');
    expect(body.resumed).toBe(false);
    expect(body.reason).toMatch(/already finished/);
    // The host mission is untouched by the refused resume.
    expect((await store.get(MISSION))?.status).toBe('running');
  });

  it('still refuses a confirmed Agent Pro mission on the same database shape', async () => {
    const db = createMemoryDb(['0001_missions.sql', '0002_mission_recovery.sql', '0003_mission_tool_budget.sql', '0008_neuromesh.sql'].map(sql));
    const engine = await seedEngineMission(db);
    await engine.saveRuntimeState(ENGINE_MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
    const store = await seedHostMission(db, 'pro');
    const { handleMissionResume } = await import('../src/worker');

    const response = await handleMissionResume(
      new Request('https://worker.test/v1/missions/eng_fail_closed/resume', { method: 'POST', body: '{}' }),
      { DB: db } as never,
      ENGINE_MISSION,
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('budget_ledger_unavailable');
    // The refusal names the confirmed Pro identity it was made for.
    expect(body.error.mission_mode).toBe('pro');
    expect(await store.get(MISSION)).toMatchObject({ status: 'running' });
    const leases = await db
      .prepare('SELECT COUNT(*) AS n FROM mission_resume_leases WHERE mission_id = ?')
      .bind(ENGINE_MISSION)
      .first<{ n: number }>();
    expect(leases?.n).toBe(0);
  });

  it('refuses the Worker resume with 503 and never claims a lease', async () => {
    const db = createMemoryDb([sql('0001_missions.sql'), sql('0002_mission_recovery.sql'), sql('0003_mission_tool_budget.sql')]);
    const engine = await seedEngineMission(db);
    await engine.saveRuntimeState(ENGINE_MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
    const { handleMissionResume } = await import('../src/worker');

    const response = await handleMissionResume(
      new Request('https://worker.test/v1/missions/eng_fail_closed/resume', { method: 'POST', body: '{}' }),
      { DB: db } as never,
      ENGINE_MISSION,
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('budget_ledger_unavailable');
    expect(body.error.ledger.status).toBe('missing');
    // No host row exists for this engine mission, so its mode is unknown — and
    // unknown keeps the Pro requirement on rather than passing as Light.
    expect(body.error.mission_mode).toBe('unknown');

    const leases = await db
      .prepare('SELECT COUNT(*) AS n FROM mission_resume_leases WHERE mission_id = ?')
      .bind(ENGINE_MISSION)
      .first<{ n: number }>();
    expect(leases?.n).toBe(0);
    // The stored mission is exactly where it was: no status change, no lost work.
    const runtime = await engine.getRuntime(ENGINE_MISSION);
    expect(runtime?.lifecycle_status).toBe('running');
  });

  it('reports the ledger state in the resume seed instead of a zero spend', async () => {
    const db = createMemoryDb([sql('0001_missions.sql'), sql('0002_mission_recovery.sql'), sql('0003_mission_tool_budget.sql')]);
    const engine = await seedEngineMission(db);
    await engine.saveRuntimeState(ENGINE_MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
    const seed = await engine.budgetSeedForResume(ENGINE_MISSION);
    expect(seed).toEqual({ budget_consumed: null, budget_configured: null, budget_ledger: 'missing' });
  });

  it('refuses the NeuroMesh resume control with 503, leaving the mission queued', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db);
    await store.setStatus(MISSION, 'paused', {}, NOW);
    const response = await handleNeuromesh(
      new Request(`https://worker.test/v1/neuromesh/missions/${MISSION}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'resume' }),
      }),
      db,
      deps(),
    );
    expect(response.status).toBe(503);
    expect(((await response.json()) as any).error.code).toBe('budget_ledger_unavailable');
    expect((await store.get(MISSION))?.status).toBe('paused');
  });
});

describe('fail closed at budget extension', () => {
  it('refuses GET and POST with 503 and never reports a zero pool', async () => {
    const db = createMemoryDb(base);
    const store = await seedHostMission(db);
    const read = await handleNeuromesh(budgetRequest('GET'), db, deps());
    expect(read.status).toBe(503);
    const readBody = (await read.json()) as any;
    expect(readBody.error.code).toBe('budget_ledger_unavailable');
    expect(readBody.consumed).toBeUndefined();
    expect(readBody.remaining).toBeUndefined();

    const extended = await handleNeuromesh(budgetRequest('POST', { max_model_calls: 5000 }), db, deps());
    expect(extended.status).toBe(503);
    // No ceiling was written against a fabricated zero.
    expect((await store.get(MISSION))?.execution.budget ?? null).toBeNull();
  });

  it('returns `unavailable` rather than `missing` for a transient database failure', async () => {
    const db = createMemoryDb(withLedger);
    await seedHostMission(db);
    const response = await handleNeuromesh(budgetRequest('POST', { max_model_calls: 5000 }), failingLedger('D1_ERROR: too many SQL variables')(db), deps());
    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('budget_ledger_unavailable');
    expect(body.error.ledger).toEqual({ status: 'unavailable', detail: expect.stringMatching(/too many SQL variables/) });
  });
});

describe('persistence and recovery', () => {
  it('keeps the existing consumption across an outage and restores it unchanged', async () => {
    const db = createMemoryDb(withLedger);
    const store = await seedHostMission(db);
    const engine = await seedEngineMission(db);
    await engine.saveBudgetLedger(ENGINE_MISSION, usage({ confirmed_invocations: 12, prompt_tokens: 9000 }), AGENT_PRO_BUDGET);

    // The ledger disappears: the route refuses and never answers "0 spent".
    (db as any).exec('ALTER TABLE mission_budget_ledger RENAME TO mission_budget_ledger_offline');
    expect((await handleNeuromesh(budgetRequest('GET'), db, deps())).status).toBe(503);
    expect((await engine.budgetSeedForResume(ENGINE_MISSION)).budget_ledger).toBe('missing');

    // It comes back: the same row, the same spend, no reset.
    (db as any).exec('ALTER TABLE mission_budget_ledger_offline RENAME TO mission_budget_ledger');
    const read = await handleNeuromesh(budgetRequest('GET'), db, deps());
    expect(read.status).toBe(200);
    const body = (await read.json()) as any;
    expect(body.consumed.confirmed_invocations).toBe(12);
    expect(body.consumed.prompt_tokens).toBe(9000);
    expect(body.remaining.max_model_calls).toBe(AGENT_PRO_BUDGET.max_model_calls - 12);

    const seed = await engine.budgetSeedForResume(ENGINE_MISSION);
    expect(seed.budget_ledger).toBe('available');
    expect(seed.budget_consumed?.confirmed_invocations).toBe(12);
    expect((await store.get(MISSION))?.id).toBe(MISSION);
  });

  it('does not double-count a replay or a duplicate extension', async () => {
    const db = createMemoryDb(withLedger);
    await seedHostMission(db);
    const engine = await seedEngineMission(db);
    await engine.saveBudgetLedger(ENGINE_MISSION, usage({ confirmed_invocations: 12 }), AGENT_PRO_BUDGET);

    for (let i = 0; i < 2; i += 1) {
      const response = await handleNeuromesh(budgetRequest('POST', { max_model_calls: 5000 }), db, deps());
      expect(response.status).toBe(200);
    }
    // A replayed, lower checkpoint can only raise a counter.
    await engine.saveBudgetLedger(ENGINE_MISSION, usage({ confirmed_invocations: 3 }), AGENT_PRO_BUDGET);
    const body = (await (await handleNeuromesh(budgetRequest('GET'), db, deps())).json()) as any;
    expect(body.consumed.confirmed_invocations).toBe(12);
    expect(body.configured.max_model_calls).toBe(5000);
  });
});

describe('Agent Lite compatibility', () => {
  it('keeps the Agent Lite profile and the sleepy team defaults untouched', () => {
    expect(DEFAULT_BUDGET).toMatchObject({
      max_model_calls: 24,
      max_total_tokens: 60_000,
      max_tool_calls: 1000,
      max_retries_per_task: 1,
      max_concurrency: 3,
    });
    // The generous profile still belongs to Agent Pro only.
    expect(AGENT_PRO_BUDGET.max_model_calls).toBe(2000);
    expect(AGENT_PRO_BUDGET.max_total_tokens).toBe(20_000_000);
  });
});
