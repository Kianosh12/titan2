/**
 * Stage 6 — mission lifecycle reconciliation.
 *
 * Every case runs the production handler (`handleNeuromesh`), the production
 * `runMission` translation and the real 0008 SQL on an in-memory SQLite behind
 * a D1-shaped adapter. Only the engine stream is supplied by the test, exactly
 * as the Worker's own `deps.launch` seam does.
 *
 * The reported defect: a run parked on a sensitive-tool approval was persisted
 * as `failed`, so the mission became terminal, lost its run id and could never
 * be granted or resumed.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import { lifecycleStatusOf } from '../src/neuromesh/lifecycle';
import { createMemoryDb } from './helpers/d1-memory';

const migration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  // The Agent Pro launch gate fails closed without the durable budget ledger,
  // so the fixture applies the migration the production schema has.
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href),
    'utf8',
  ),
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href),
    'utf8',
  ),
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

const BLOCKED_ERROR = 'task requires unavailable tools: shell.exec (not granted on this run): shell.exec';

/** The engine's real approval-park shape: blocked task, paused state, tools. */
function approvalFinal(runId = 'run-apr-1'): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    { type: 'task_blocked', run_id: runId, data: { task_id: 't1', status: 'blocked', error: BLOCKED_ERROR } },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'blocked',
        task_results: [{ task_id: 't1', status: 'blocked', error: BLOCKED_ERROR }],
        mission_state: { status: 'paused' },
        approval_required: { tools: ['shell.exec'], resume_run_id: runId },
        error: `Run blocked: t1 (${BLOCKED_ERROR})`,
      },
    },
  );
}

function completedFinal(runId = 'run-apr-1'): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    { type: 'task_completed', run_id: runId, data: { task_id: 't1', status: 'completed', artifact: 'granted answer' } },
    { type: 'verification_completed', run_id: runId, data: { task_id: 't1', status: 'verified', evidence: { ok: true } } },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'completed',
        plan: { objective: 'answer with the granted tool', mode: 'single_agent', direct_response: null, tasks: [] },
        task_results: [{ task_id: 't1', status: 'completed' }],
        review: { verdict: 'approved', reasons: [], review_received: true },
        mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      },
    },
  );
}

function failedFinal(): Response {
  return sse(
    { type: 'run_started', run_id: 'run-failed-1', data: {} },
    { type: 'run_failed', run_id: 'run-failed-1', data: { error: 'provider refused the run' } },
  );
}

const completedButUnverified = (): Response =>
  sse(
    { type: 'run_started', run_id: 'run-unverified-1', data: {} },
    {
      type: 'run_final',
      run_id: 'run-unverified-1',
      data: {
        status: 'completed',
        task_results: [{ task_id: 't1', status: 'completed' }],
        mission_state: { status: 'completed', verification: { ok: false } },
      },
    },
  );

function createRequest(objective: string, execution: Record<string, unknown> = {}): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective, mode: 'pro', acceptance_criteria: ['the answer is returned'], execution }),
  });
}

function controlRequest(missionId: string, action: 'pause' | 'resume' | 'cancel'): Request {
  return new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
}

function approvalRequest(missionId: string, body: Record<string, unknown>): Request {
  return new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/approval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function missionRequest(missionId: string): Request {
  return new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}`, { method: 'GET' });
}

async function startMission(
  db: D1Database,
  launch: NeuromeshDeps['launch'],
  pending: Promise<unknown>[],
  execution: Record<string, unknown> = {},
): Promise<string> {
  const api = deps(launch, pending);
  const created = await handleNeuromesh(createRequest('answer the probe', execution), db, api);
  expect(created.status).toBe(202);
  const body = (await created.json()) as { mission: { id: string } };
  await Promise.all(pending);
  return body.mission.id;
}

interface MissionBody {
  status: string;
  lifecycle_status: string;
  terminal: boolean;
  resumable: boolean;
  pending_approval: { approval_id: string; run_id: string; tools: string[]; reason: string } | null;
  runner_run_id: string | null;
}

describe('mission lifecycle — approval is not failure', () => {
  it('parks a sensitive-tool run as approval_required and keeps the run id', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(approvalFinal()), pending);

    const response = await handleNeuromesh(missionRequest(missionId), db, deps(() => Promise.reject(new Error('no launch'))));
    const body = (await response.json()) as { mission: MissionBody };
    expect(body.mission.lifecycle_status).toBe('approval_required');
    expect(body.mission.status).toBe('paused');
    expect(body.mission.terminal).toBe(false);
    expect(body.mission.resumable).toBe(false);
    expect(body.mission.runner_run_id).toBe('run-apr-1');
    expect(body.mission.pending_approval).toMatchObject({
      approval_id: 'apr_run-apr-1',
      run_id: 'run-apr-1',
      tools: ['shell.exec'],
    });
    expect(body.mission.pending_approval?.reason).toContain('shell.exec');

    // Nothing terminal was written: no finish time, no failure error.
    const record = await store.get(missionId);
    expect(record?.status).toBe('paused');
    expect(record?.finished_at).toBeNull();
    expect(record?.error).toBeNull();

    // The approval is durable: a second store over the same database (a reload)
    // still sees it.
    const reloaded = new NeuromeshStore(db);
    const again = await reloaded.get(missionId);
    expect(again && lifecycleStatusOf(again)).toBe('approval_required');

    const events = (await store.events(missionId, 0, 200)).map((event) => event.kind);
    expect(events).toContain('mission_approval_required');
    expect(events).not.toContain('mission_failed');
  });

  it('does not let a plain resume bypass a pending approval', async () => {
    const { db } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(approvalFinal()), pending);

    const response = await handleNeuromesh(controlRequest(missionId, 'resume'), db, deps(() => Promise.reject(new Error('no launch'))));
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('approval_required');
    expect(body.error.message).toContain('apr_run-apr-1');
  });

  it('a failed mission stays terminal and refuses every control', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(failedFinal()), pending);
    expect((await store.get(missionId))?.status).toBe('failed');

    for (const action of ['resume', 'pause', 'cancel'] as const) {
      const response = await handleNeuromesh(controlRequest(missionId, action), db, deps(() => Promise.reject(new Error('no launch'))));
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('mission_terminal');
    }
    expect((await store.get(missionId))?.status).toBe('failed');
  });

  it('a nominal completion with refused verification is still a failed mission', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(completedButUnverified()), pending);
    const record = await store.get(missionId);
    expect(record?.status).toBe('failed');
    expect(record && lifecycleStatusOf(record)).toBe('failed');
  });
});

describe('mission lifecycle — grant and reject', () => {
  it('grant writes only the requested tools and resumes the same run to completion', async () => {
    const { db, store } = freshDb();
    const launches: { body: Record<string, unknown> }[] = [];
    const pending: Promise<unknown>[] = [];
    const launch: NeuromeshDeps['launch'] = async (body) => {
      launches.push({ body: body as Record<string, unknown> });
      return launches.length === 1 ? approvalFinal() : completedFinal();
    };
    const missionId = await startMission(db, launch, pending);
    expect(launches).toHaveLength(1);

    const granted = await handleNeuromesh(
      approvalRequest(missionId, {
        decision: 'grant',
        approval_id: 'apr_run-apr-1',
        tools: ['shell.exec'],
      }),
      db,
      deps(launch, pending),
    );
    expect(granted.status).toBe(200);
    await Promise.all(pending);

    // The continuation names the same run and carries the grant.
    expect(launches).toHaveLength(2);
    expect(launches[1]?.body.resume_run_id).toBe('run-apr-1');
    expect(launches[1]?.body.allow_sensitive).toBe(true);
    expect(launches[1]?.body.approved_tools).toEqual(['shell.exec']);

    const record = await store.get(missionId);
    expect(record?.status).toBe('completed');
    expect(record?.runner_run_id).toBe('run-apr-1');

    const events = await store.events(missionId, 0, 200);
    expect(events.map((event) => event.kind)).toContain('approval.granted');
    // One run only: the resume continued it rather than starting a second one.
    const running = events
      .filter((event) => event.kind === 'mission.running')
      .map((event) => (event.payload as { run_id?: string | null }).run_id);
    expect(new Set(running)).toEqual(new Set([undefined, 'run-apr-1']));
    expect(running.filter((id) => id === 'run-apr-1')).toHaveLength(2);
  });

  it('refuses a grant that widens the requested tool set', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(approvalFinal()), pending);

    const response = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'grant', approval_id: 'apr_run-apr-1', tools: ['shell.exec', 'secrets.read'] }),
      db,
      deps(() => Promise.reject(new Error('no launch'))),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('unknown_tool');
    expect(body.error.message).toContain('secrets.read');
    expect((await store.get(missionId))?.status).toBe('paused');
  });

  it('an unknown approval id is a stale approval, not a grant', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(approvalFinal()), pending);

    const response = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'grant', approval_id: 'apr_run-other', tools: ['shell.exec'] }),
      db,
      deps(() => Promise.reject(new Error('no launch'))),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('stale_approval');
    expect((await store.get(missionId))?.status).toBe('paused');
  });

  it('a duplicate grant is refused and never relaunches', async () => {
    const { db } = freshDb();
    const pending: Promise<unknown>[] = [];
    let launches = 0;
    const launch: NeuromeshDeps['launch'] = async () => {
      launches += 1;
      return launches === 1 ? approvalFinal() : completedFinal();
    };
    const missionId = await startMission(db, launch, pending);
    const api = deps(launch, pending);

    const first = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'grant', approval_id: 'apr_run-apr-1', tools: ['shell.exec'] }),
      db,
      api,
    );
    expect(first.status).toBe(200);
    await Promise.all(pending);
    expect(launches).toBe(2);

    const second = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'grant', approval_id: 'apr_run-apr-1', tools: ['shell.exec'] }),
      db,
      api,
    );
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe('approval_not_pending');
    expect(launches).toBe(2);
  });

  it('reject records a truthful cancelled state and a later grant is stale', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const missionId = await startMission(db, () => Promise.resolve(approvalFinal()), pending);

    const rejected = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'reject', approval_id: 'apr_run-apr-1' }),
      db,
      deps(() => Promise.reject(new Error('no launch'))),
    );
    expect(rejected.status).toBe(200);
    const record = await store.get(missionId);
    expect(record?.status).toBe('cancelled');
    expect(record && lifecycleStatusOf(record)).toBe('cancelled');
    expect((record?.result as { approval_required?: { decided?: string } }).approval_required?.decided).toBe('rejected');

    const late = await handleNeuromesh(
      approvalRequest(missionId, { decision: 'grant', approval_id: 'apr_run-apr-1', tools: ['shell.exec'] }),
      db,
      deps(() => Promise.reject(new Error('no launch'))),
    );
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: { code: string } }).error.code).toBe('approval_not_pending');
  });
});

describe('mission lifecycle — pause, resume and interrupted runs', () => {
  it('pause and resume keep the live run instead of launching a second one', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    let launches = 0;
    // A run that stays open: the mission is genuinely executing.
    const launch: NeuromeshDeps['launch'] = async () => {
      launches += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"run_started","run_id":"run-live-1"}\n\n'));
            // A real long run: frames keep coming. The stream closes on its own
            // so the test turn ends; all assertions run well inside the window.
            setTimeout(() => {
              try {
                controller.close();
              } catch {
                // Already closed by the runner.
              }
            }, 600);
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    const api = deps(launch, pending);
    const created = await handleNeuromesh(createRequest('answer the probe'), db, api);
    expect(created.status).toBe(202);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;

    // The run announces its id and stays open; do not await the never-ending run.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await store.get(missionId))?.runner_run_id === 'run-live-1') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await store.get(missionId))?.status).toBe('running');
    expect((await store.get(missionId))?.runner_run_id).toBe('run-live-1');

    const paused = await handleNeuromesh(controlRequest(missionId, 'pause'), db, api);
    expect(paused.status).toBe(200);
    expect((await store.get(missionId))?.status).toBe('paused');

    const resumed = await handleNeuromesh(controlRequest(missionId, 'resume'), db, api);
    expect(resumed.status).toBe(200);
    expect(launches).toBe(1);
    expect((await store.get(missionId))?.runner_run_id).toBe('run-live-1');

    const events = await store.events(missionId, 0, 200);
    const running = events
      .filter((event) => event.kind === 'mission.running')
      .map((event) => (event.payload as { run_id?: string | null }).run_id);
    // Every announcement names the same run: resume never started a second one.
    expect(new Set(running)).toEqual(new Set([undefined, 'run-live-1']));
    expect(events.map((event) => event.kind)).toContain('mission.resumed');

    // Release the open run so the turn ends and the pending work settles.
    await handleNeuromesh(controlRequest(missionId, 'cancel'), db, api);
    await Promise.all(pending);
    expect((await store.get(missionId))?.status).toBe('cancelled');
  });

  it('a cancel gives the mission CLI conversation back, and a release failure never fails the cancel', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const released: string[] = [];
    // No live handle: this is the shape after a Worker restart, where nothing
    // else can settle the run and close the pane.
    const api = deps(() => Promise.reject(new Error('no launch')), pending, async (key) => {
      released.push(key);
      return { released: true, inflight: 0 };
    });

    const created = await handleNeuromesh(
      new Request(`${BASE}/v1/neuromesh/missions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ objective: 'write a file', mode: 'pro', model_route: 'freepi:particle' }),
      }),
      db,
      api,
    );
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    // The rejected launch already released once (the runner releases on its own
    // terminal outcome too); start from a clean record.
    await Promise.all(pending);
    released.length = 0;
    await store.setStatus(missionId, 'running', { runner_run_id: 'run-orphan-1' });

    const cancelled = await handleNeuromesh(controlRequest(missionId, 'cancel'), db, api);
    expect(cancelled.status).toBe(200);
    expect((await store.get(missionId))?.status).toBe('cancelled');
    // The key is the mission's own, so the bridge drops exactly that entry.
    expect(released).toEqual([`mission:${missionId}`]);

    // A bridge that cannot answer must not turn the cancel into a failure.
    const orphanPending: Promise<unknown>[] = [];
    const failing = deps(
      () => Promise.reject(new Error('no launch')),
      orphanPending,
      () => Promise.reject(new Error('bridge_unreachable')),
    );
    const orphan = await handleNeuromesh(
      new Request(`${BASE}/v1/neuromesh/missions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ objective: 'write another file', mode: 'pro', model_route: 'freepi:particle' }),
      }),
      db,
      failing,
    );
    const orphanId = ((await orphan.json()) as { mission: { id: string } }).mission.id;
    // The creation run has already failed (its launch rejects); wait for it so
    // the forced status below is not raced by that run's terminal write.
    await Promise.all(orphanPending);
    await store.setStatus(orphanId, 'running', { runner_run_id: 'run-orphan-2' });
    const second = await handleNeuromesh(controlRequest(orphanId, 'cancel'), db, failing);
    expect(second.status).toBe(200);
    expect((await store.get(orphanId))?.status).toBe('cancelled');
  });

  it('an interrupted paused mission resumes from its stored run id, once', async () => {
    const { db, store } = freshDb();
    const pending: Promise<unknown>[] = [];
    const bodies: Record<string, unknown>[] = [];
    const launch: NeuromeshDeps['launch'] = async (body) => {
      bodies.push(body as Record<string, unknown>);
      return completedFinal('run-interrupted-1');
    };
    // The mission was running under another isolate and is now stale: no live
    // handle here, a stored run id, status paused.
    await store.create(
      {
        id: 'msn_interrupted',
        idempotency_key: null,
        mode: 'pro',
        objective: 'answer after a restart',
        outcomes: [],
        acceptance_criteria: ['a real answer'],
        constraints: [],
        domains: [],
        model_route: 'freepi:particle',
        execution: {},
        model_assignments: {},
        max_parallel: null,
      },
      '2026-12-09T00:00:00.000Z',
    );
    await store.attachRun('msn_interrupted', 'run-interrupted-1', '2026-12-09T00:00:01.000Z');
    await store.setStatus('msn_interrupted', 'paused', {});

    const api = deps(launch, pending);
    // Two resumes in a row: the queued claim is single-flight.
    const [first, second] = await Promise.all([
      handleNeuromesh(controlRequest('msn_interrupted', 'resume'), db, api),
      handleNeuromesh(controlRequest('msn_interrupted', 'resume'), db, api),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    await Promise.all(pending);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.resume_run_id).toBe('run-interrupted-1');
    expect((await store.get('msn_interrupted'))?.status).toBe('completed');
  });

  it('a legacy projection cannot contradict the authoritative lifecycle', async () => {
    const { db, store } = freshDb();
    await store.create(
      {
        id: 'msn_legacy',
        idempotency_key: null,
        mode: 'pro',
        objective: 'legacy row',
        outcomes: [],
        acceptance_criteria: ['a real answer'],
        constraints: [],
        domains: [],
        model_route: 'freepi:particle',
        execution: {},
        model_assignments: {},
        max_parallel: null,
      },
      '2026-12-09T00:00:00.000Z',
    );
    // The exact shape the old runner wrote: status failed plus a parked result.
    await store.setStatus('msn_legacy', 'failed', {
      result: {
        status: 'blocked',
        approval_required: {
          approval_id: 'apr_run-legacy',
          run_id: 'run-legacy',
          tools: ['shell.exec'],
          reason: BLOCKED_ERROR,
          requested_at: '2026-12-09T00:00:02.000Z',
        },
      },
      error: { code: 'mission_failed', message: `Run blocked: t1 (${BLOCKED_ERROR})` },
      finished_at: '2026-12-09T00:00:02.000Z',
    });

    const record = await store.get('msn_legacy');
    // The parked result is what makes it resumable; the terminal flag written by
    // the old runner is a projection and does not outrank the approval contract.
    expect(record && lifecycleStatusOf(record)).toBe('approval_required');
    const response = await handleNeuromesh(missionRequest('msn_legacy'), db, deps(() => Promise.reject(new Error('no launch'))));
    const body = (await response.json()) as { mission: MissionBody };
    expect(body.mission.lifecycle_status).toBe('approval_required');
    expect(body.mission.terminal).toBe(false);
  });

  it('reports the stored run result and its task list on the mission view', async () => {
    // Measured live: a completed mission stored 24 kB of result, yet the read
    // view carried neither `result` nor `task_results`, so the deliverable could
    // not be verified by any client. Both are in the published schema.
    const { db, store } = freshDb();
    await store.create(
      {
        id: 'msn_completed',
        idempotency_key: null,
        mode: 'pro',
        objective: 'run the probe',
        outcomes: [],
        acceptance_criteria: ['the answer is returned'],
        constraints: [],
        domains: [],
        model_route: 'freepi:particle',
        execution: {},
        model_assignments: {},
        max_parallel: null,
      },
      '2026-12-09T00:00:00.000Z',
    );
    await store.setStatus('msn_completed', 'completed', {
      result: {
        status: 'completed',
        task_results: [{ task_id: 't1', status: 'completed', execution_status: 'executed_and_verified' }],
      },
      finished_at: '2026-12-09T00:00:09.000Z',
    });

    const response = await handleNeuromesh(missionRequest('msn_completed'), db, deps(() => Promise.reject(new Error('no launch'))));
    const body = (await response.json()) as { mission: { result: { status: string } | null; task_results: { task_id: string; status: string }[] } };
    expect(body.mission.result?.status).toBe('completed');
    expect(body.mission.task_results).toEqual([
      expect.objectContaining({ task_id: 't1', status: 'completed' }),
    ]);
  });
});
