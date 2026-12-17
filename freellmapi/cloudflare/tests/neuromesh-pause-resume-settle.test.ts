/**
 * Pause → resume lifecycle of a NeuroMesh mission.
 *
 * Every case drives the production control handler (`handleNeuromesh`), the
 * production `runMission` and the real D1 schema on an in-memory SQLite. The
 * seam is the team-run launcher, exactly as in production: the launcher hands
 * its supervisor back through `onSupervisor`, and the frames it streams are the
 * engine's own protocol.
 *
 * The regressions pinned here:
 * - a pause the supervisor refused is not written as applied (`mission.pause_pending`),
 * - a resume releases the live handle immediately instead of waiting for the poll,
 * - a paused run never trips the stall watchdog,
 * - pause/resume/cancel/settle/park write through compare-and-set, so a terminal
 *   row is never overwritten and its terminal event is never written twice,
 * - a resume whose claim loses is not left `queued` with no runner.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { NeuromeshStore, type MissionStatus } from '../src/neuromesh/store';
import { liveHandles, runMission } from '../src/neuromesh/runner';
import { MissionSupervisor } from '../src/agent-core/mission-supervisor';
import { createMemoryDb } from './helpers/d1-memory';

const migration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href), 'utf8'),
].join('\n');

function freshDb(): { db: D1Database; store: NeuromeshStore } {
  const db = createMemoryDb([migration]);
  return { db, store: new NeuromeshStore(db) };
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function deps(
  launch: NeuromeshDeps['launch'],
  pending: Promise<unknown>[] = [],
  releaseCliSession?: NeuromeshDeps['releaseCliSession'],
): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
    releaseCliSession,
  };
}

interface FrameFixture {
  type: string;
  data: Record<string, unknown>;
  run_id?: string;
}

function sse(...frames: FrameFixture[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

interface ControlledStream {
  response: Response;
  send(frame: FrameFixture): void;
  close(): void;
}

/** A stream the test keeps open, so a run can be paused while it is live. */
function controlledStream(): ControlledStream {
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

function completedFinal(runId = 'run-completed-1'): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    { type: 'task_completed', run_id: runId, data: { task_id: 't1', status: 'completed', artifact: 'answer' } },
    { type: 'verification_completed', run_id: runId, data: { task_id: 't1', status: 'verified', evidence: { ok: true } } },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'completed',
        task_results: [{ task_id: 't1', status: 'completed' }],
        review: { verdict: 'approved', reasons: [], review_received: true },
        mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      },
    },
  );
}

function budgetFinal(runId = 'run-budget-1'): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'budget_exceeded',
        budget: {
          stop: { limit: 'tool_calls', detail: '3 of 3 used' },
          configured: 3,
          consumed: 3,
          remaining: 0,
        },
      },
    },
  );
}

function approvalFinal(runId = 'run-approval-1'): Response {
  const blocked = 'task requires unavailable tools: shell.exec (not granted on this run): shell.exec';
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    { type: 'task_blocked', run_id: runId, data: { task_id: 't1', status: 'blocked', error: blocked } },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'blocked',
        task_results: [{ task_id: 't1', status: 'blocked', error: blocked }],
        mission_state: { status: 'paused' },
        approval_required: { tools: ['shell.exec'], resume_run_id: runId },
        error: `Run blocked: t1 (${blocked})`,
      },
    },
  );
}

function createRequest(objective = 'answer the probe'): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective, mode: 'pro', acceptance_criteria: ['the answer is returned'] }),
  });
}

function controlRequest(missionId: string, action: 'pause' | 'resume' | 'cancel'): Request {
  return new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(25);
  }
  throw new Error('condition was not met in time');
}

async function kinds(store: NeuromeshStore, missionId: string): Promise<string[]> {
  return (await store.events(missionId, 0, 1000)).map((row) => row.kind);
}

function countOf(list: string[], kind: string): number {
  return list.filter((entry) => entry === kind).length;
}

async function seedMission(
  store: NeuromeshStore,
  id: string,
  status: MissionStatus = 'paused',
  runId: string | null = null,
): Promise<void> {
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro',
      objective: 'seeded mission',
      outcomes: [],
      acceptance_criteria: ['a real answer'],
      constraints: [],
      domains: [],
      model_route: 'freepi:particle',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    '2026-12-13T00:00:00.000Z',
  );
  if (runId) await store.attachRun(id, runId, '2026-12-13T00:00:01.000Z');
  await store.setStatus(id, status, {}, '2026-12-13T00:00:02.000Z');
}

type SupervisorOptions = ConstructorParameters<typeof MissionSupervisor>[0];

const SUPERVISOR_PLAN = {
  objective: 'probe',
  mode: 'single_agent',
  direct_response: null,
  tasks: [],
} as unknown as SupervisorOptions['plan'];

describe('pause and resume — a pause is applied only when it is real', () => {
  it('holds a pause the supervisor refused, applies it at running, and resumes the live handle directly', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const stream = controlledStream();
    const supervisor = new MissionSupervisor({ mission_id: 'probe', objective: 'probe', plan: SUPERVISOR_PLAN });
    const launch: NeuromeshDeps['launch'] = async (_body, overrides) => {
      overrides?.onSupervisor?.(supervisor);
      stream.send({ type: 'run_started', run_id: 'run-live-1', data: {} });
      return stream.response;
    };
    const api = deps(launch, pending);

    const created = await handleNeuromesh(createRequest(), db, api);
    expect(created.status).toBe(202);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await waitFor(async () => (await store.get(missionId))?.status === 'running');
    await waitFor(async () => liveHandles(missionId)?.supervisor === supervisor);

    // Planning is not an interruptible state: the supervisor refuses the pause.
    supervisor.beginMission();
    supervisor.recordPreparation({ ok: false });
    const refused = await handleNeuromesh(controlRequest(missionId, 'pause'), db, api);
    expect(refused.status).toBe(200);
    expect((await store.get(missionId))?.status).toBe('running');
    let seen = await kinds(store, missionId);
    expect(seen).toContain('mission.pause_pending');
    expect(countOf(seen, 'mission.paused')).toBe(0);

    // Once execution starts, the live run applies the recorded pause itself.
    supervisor.acceptPlan();
    supervisor.beginRun();
    await waitFor(async () => (await store.get(missionId))?.status === 'paused');
    expect(supervisor.isPaused).toBe(true);
    seen = await kinds(store, missionId);
    expect(countOf(seen, 'mission.paused')).toBe(1);

    // The resume goes through the live handle: the row is running when the
    // response returns, not one control poll later.
    const resumed = await handleNeuromesh(controlRequest(missionId, 'resume'), db, api);
    expect(resumed.status).toBe(200);
    expect((await store.get(missionId))?.status).toBe('running');
    expect(supervisor.isPaused).toBe(false);
    expect(countOf(await kinds(store, missionId), 'mission.resumed')).toBe(1);

    await handleNeuromesh(controlRequest(missionId, 'cancel'), db, api);
    stream.close();
    await Promise.all(pending);
    expect((await store.get(missionId))?.status).toBe('cancelled');
  });

  it('keeps the Agent Lite contract: without a supervisor the row is the handle, and a duplicate resume writes once', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const stream = controlledStream();
    let launches = 0;
    const launch: NeuromeshDeps['launch'] = async () => {
      launches += 1;
      stream.send({ type: 'run_started', run_id: 'run-light-1', data: {} });
      return stream.response;
    };
    const api = deps(launch, pending);

    const created = await handleNeuromesh(createRequest(), db, api);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await waitFor(async () => (await store.get(missionId))?.status === 'running');
    expect(liveHandles(missionId)?.supervisor).toBeNull();

    const paused = await handleNeuromesh(controlRequest(missionId, 'pause'), db, api);
    expect(paused.status).toBe(200);
    expect((await store.get(missionId))?.status).toBe('paused');

    const first = await handleNeuromesh(controlRequest(missionId, 'resume'), db, api);
    const second = await handleNeuromesh(controlRequest(missionId, 'resume'), db, api);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await store.get(missionId))?.status).toBe('running');
    const seen = await kinds(store, missionId);
    expect(countOf(seen, 'mission.paused')).toBe(1);
    expect(countOf(seen, 'mission.resumed')).toBe(1);
    expect(launches).toBe(1);

    await handleNeuromesh(controlRequest(missionId, 'cancel'), db, api);
    stream.close();
    await Promise.all(pending);
  });
});

describe('resume — the right run, once', () => {
  it('resumes an interrupted paused mission from its stored run id, once', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const bodies: Record<string, unknown>[] = [];
    const launch: NeuromeshDeps['launch'] = async (body) => {
      bodies.push(body);
      return completedFinal('run-interrupted-1');
    };
    await seedMission(store, 'msn_interrupted', 'paused', 'run-interrupted-1');

    const api = deps(launch, pending);
    const [first, second] = await Promise.all([
      handleNeuromesh(controlRequest('msn_interrupted', 'resume'), db, api),
      handleNeuromesh(controlRequest('msn_interrupted', 'resume'), db, api),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    await Promise.all(pending);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.resume_run_id).toBe('run-interrupted-1');
    expect((await store.get('msn_interrupted'))?.status).toBe('completed');
    expect(countOf(await kinds(store, 'msn_interrupted'), 'mission.resume_refused')).toBe(0);
  });

  it('never leaves a refused claim queued: the mission goes back to paused with an explicit event', async () => {
    const { db, store } = freshDb();
    // A paused row carrying a stale cancel request: `claim` refuses it, so the
    // relaunched run cannot execute the mission.
    await seedMission(store, 'msn_no_claim', 'paused');
    await store.requestControl('msn_no_claim', 'cancel', '2026-12-13T00:00:03.000Z');

    const pending: Promise<unknown>[] = [];
    let launches = 0;
    const launch: NeuromeshDeps['launch'] = async () => {
      launches += 1;
      return completedFinal();
    };
    const api = deps(launch, pending);
    const resumed = await handleNeuromesh(controlRequest('msn_no_claim', 'resume'), db, api);
    expect(resumed.status).toBe(200);
    await Promise.all(pending);

    expect(launches).toBe(0);
    expect((await store.get('msn_no_claim'))?.status).toBe('paused');
    const seen = await kinds(store, 'msn_no_claim');
    expect(seen).toContain('mission.queued');
    expect(seen).toContain('mission.resume_refused');
  });

  it('refuses a resume on a terminal mission and writes no resume event', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_cancelled', 'cancelled');

    const response = await handleNeuromesh(
      controlRequest('msn_cancelled', 'resume'),
      db,
      deps(async () => completedFinal()),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('mission_terminal');
    const seen = await kinds(store, 'msn_cancelled');
    expect(countOf(seen, 'mission.resumed')).toBe(0);
    expect(countOf(seen, 'mission_cancelled')).toBe(0);
    expect((await store.get('msn_cancelled'))?.status).toBe('cancelled');
  });

  it('resumes a parked approval through its grant, never through the control route', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const api = deps(async () => approvalFinal(), pending);

    const created = await handleNeuromesh(createRequest(), db, api);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);
    expect((await store.get(missionId))?.status).toBe('paused');
    expect(await kinds(store, missionId)).toContain('mission_approval_required');

    const refused = await handleNeuromesh(controlRequest(missionId, 'resume'), db, deps(async () => approvalFinal(), []));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('approval_required');
    expect(countOf(await kinds(store, missionId), 'mission.resumed')).toBe(0);
  });
});

describe('settle — compare-and-set, one terminal event', () => {
  it('refuses a stale settle token and never overwrites a terminal status', async () => {
    const { store } = freshDb();
    await seedMission(store, 'msn_settle', 'running', 'run-settle-1');
    const observed = await store.get('msn_settle');
    expect(observed).not.toBeNull();
    const token = {
      status: observed?.status,
      pause_requested: observed?.pause_requested,
      cancellation_requested: observed?.cancellation_requested,
      runner_run_id: observed?.runner_run_id,
    };

    // Another writer cancels the mission first.
    expect(await store.transition('msn_settle', 'cancelled', {}, { notTerminal: true })).toBe(true);
    // The stale settle (the runner's view from before the cancel) loses.
    expect(await store.transition('msn_settle', 'completed', {}, token)).toBe(false);
    expect(await store.transition('msn_settle', 'failed', {}, { notTerminal: true })).toBe(false);

    const row = await store.get('msn_settle');
    expect(row?.status).toBe('cancelled');
  });

  it('keeps a budget stop paused, explains it, and resumes into a second run', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    let launches = 0;
    const launch: NeuromeshDeps['launch'] = async () => {
      launches += 1;
      return launches === 1 ? budgetFinal() : completedFinal('run-budget-2');
    };

    const api = deps(launch, pending);
    const created = await handleNeuromesh(createRequest(), db, api);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);

    expect((await store.get(missionId))?.status).toBe('paused');
    expect(await kinds(store, missionId)).toContain('mission.budget_exhausted');

    const resumed = await handleNeuromesh(controlRequest(missionId, 'resume'), db, deps(launch, pending));
    expect(resumed.status).toBe(200);
    await Promise.all(pending);
    expect(launches).toBe(2);
    expect((await store.get(missionId))?.status).toBe('completed');
  });
});

describe('the stall watchdog — paused time is not idle time', () => {
  it('counts no stall across a pause longer than the whole stall budget', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_stall', 'queued');
    const stream = controlledStream();
    stream.send({ type: 'run_started', run_id: 'run-stall-1', data: {} });
    const run = runMission({ store, launch: async () => stream.response }, 'msn_stall', { stallMs: 120 });

    await waitFor(async () => (await store.get('msn_stall'))?.status === 'running');
    // The pause is applied by the control route: this run has no supervisor, so
    // the watchdog has to consult the row instead of a flag.
    await handleNeuromesh(controlRequest('msn_stall', 'pause'), db, deps(async () => stream.response));
    await waitFor(async () => (await store.get('msn_stall'))?.status === 'paused');

    await sleep(500);
    expect(await kinds(store, 'msn_stall')).not.toContain('mission.stalled');
    expect((await store.get('msn_stall'))?.status).toBe('paused');

    // A run that ends while paused settles paused: the mission stays resumable.
    stream.close();
    expect(await run).toBe(true);
    expect((await store.get('msn_stall'))?.status).toBe('paused');
  });
});

describe('one lifecycle — the NeuroMesh surface owns it', () => {
  it('does not serve the engine resume route, and leaves the NeuroMesh row untouched', async () => {
    const { db, store } = freshDb();
    await seedMission(store, 'msn_engine', 'paused');
    const response = await handleNeuromesh(
      new Request(`${BASE}/v1/missions/msn_engine/resume`, { method: 'POST' }),
      db,
      deps(async () => completedFinal()),
    );
    expect(response.status).toBe(404);
    expect((await store.get('msn_engine'))?.status).toBe('paused');
  });
});
