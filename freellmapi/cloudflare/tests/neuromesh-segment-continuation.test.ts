/**
 * Segment continuation — a long mission runs as a chain of recoverable
 * segments. A segment that exhausts its wall-clock budget stops at a clean
 * task boundary: the host mission parks `paused` with its result, plan and
 * lease released, and the next run replays the finished work instead of
 * redoing it.
 *
 * Two levels are covered:
 * - the host settle (`runner.ts`): a `segment_exhausted` final is a pause, not
 *   a failure, and the resume relaunches the stored run id;
 * - the engine (`team-orchestrator.ts`): the segment boundary stops launching
 *   new tasks, completed tasks are not executed again, and the durable budget
 *   ledger carries spend across segments.
 *
 * A passing single segment does NOT prove multi-hour execution; it proves the
 * boundary behaves.
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { OrchestratorEvent } from '../src/tools/protocol';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

// ---------------------------------------------------------------------------
// Host level: the runner's settle of a segment stop.
// ---------------------------------------------------------------------------

const hostMigration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href), 'utf8'),
].join('\n');

function hostDb(): { db: D1Database; store: NeuromeshStore } {
  const db = createMemoryDb([hostMigration]);
  return { db, store: new NeuromeshStore(db) };
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function deps(launch: NeuromeshDeps['launch'], pending: Promise<unknown>[] = []): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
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

const createRequest = () =>
  new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective: 'ship the release notes', mode: 'pro', acceptance_criteria: ['notes shipped'] }),
  });

const controlRequest = (missionId: string, action: 'pause' | 'resume' | 'cancel') =>
  new Request(`${BASE}/v1/neuromesh/missions/${encodeURIComponent(missionId)}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });

const SEGMENT_PLAN = {
  objective: 'ship the release notes',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    { task_id: 't1', agent_id: 'software_engineer', objective: 'draft', expected_output: 'draft', depends_on: [] },
    { task_id: 't2', agent_id: 'software_engineer', objective: 'polish', expected_output: 'polish', depends_on: ['t1'] },
  ],
};

function segmentFinal(runId: string): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    { type: 'task_completed', run_id: runId, data: { task_id: 't1', status: 'completed' } },
    { type: 'run_segment_boundary', run_id: runId, data: { segment_budget_ms: 5, completed_tasks: 1, pending_tasks: 1 } },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'segment_exhausted',
        task_results: [{ task_id: 't1', status: 'completed' }],
        plan: SEGMENT_PLAN,
        budget: {
          stop: { limit: 'segment_ms', detail: 'segment budget reached' },
          configured: 5,
          consumed: 12,
          remaining: 0,
        },
        mission_state: { status: 'segment_exhausted' },
      },
    },
  );
}

function completedFinal(runId: string): Response {
  return sse(
    { type: 'run_started', run_id: runId, data: {} },
    {
      type: 'run_final',
      run_id: runId,
      data: {
        status: 'completed',
        task_results: [
          { task_id: 't1', status: 'completed' },
          { task_id: 't2', status: 'completed' },
        ],
        plan: SEGMENT_PLAN,
        review: { verdict: 'approved', reasons: [], review_received: true },
        mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      },
    },
  );
}

async function kinds(store: NeuromeshStore, missionId: string): Promise<string[]> {
  return (await store.events(missionId, 0, 500)).map((event) => event.kind);
}

describe('host segment settle — a boundary is a pause, not a failure', () => {
  it('parks paused with the plan and result, releases the lease, and resumes the stored run', async () => {
    const { db, store } = hostDb();
    const pending: Promise<unknown>[] = [];
    const bodies: Record<string, unknown>[] = [];
    let launches = 0;
    const launch: NeuromeshDeps['launch'] = async (body) => {
      bodies.push(body);
      launches += 1;
      return launches === 1 ? segmentFinal('run-segment-1') : completedFinal('run-segment-2');
    };

    const api = deps(launch, pending);
    const created = await handleNeuromesh(createRequest(), db, api);
    expect(created.status).toBe(202);
    const missionId = ((await created.json()) as { mission: { id: string } }).mission.id;
    await Promise.all(pending);

    // The segment boundary is reported to the engine with a positive budget.
    expect(typeof bodies[0]?.segment_budget_ms).toBe('number');
    expect(bodies[0]?.segment_budget_ms as number).toBeGreaterThan(0);

    const parked = await store.get(missionId);
    const parkedResult = parked?.result as { status?: string } | null | undefined;
    const parkedPlan = parked?.plan as { tasks: Array<{ task_id: string }> } | null | undefined;
    expect(parked?.status).toBe('paused');
    expect(parkedResult?.status).toBe('segment_exhausted');
    expect(parked?.error?.code).toBe('segment_exhausted');
    expect(parked?.finished_at ?? null).toBeNull();
    // The checkpoint survives: the plan and the finished task stay on the row.
    expect(parkedPlan?.tasks.map((task) => task.task_id)).toEqual(['t1', 't2']);

    const seen = await kinds(store, missionId);
    expect(seen).toContain('mission.segment_exhausted');
    expect(seen).not.toContain('mission_failed');

    // The run gave its lease back, so the next segment can take it.
    const lease = await db
      .prepare('SELECT attempt_id FROM mission_execution_lease WHERE mission_id = ?')
      .bind(missionId)
      .first();
    expect(lease).toBeNull();

    const resumed = await handleNeuromesh(controlRequest(missionId, 'resume'), db, deps(launch, pending));
    expect(resumed.status).toBe(200);
    await Promise.all(pending);

    expect(launches).toBe(2);
    expect(bodies[1]?.resume_run_id).toBe('run-segment-1');
    expect((await store.get(missionId))?.status).toBe('completed');
    // The boundary is explained once; the continuation is not a failure.
    const after = await kinds(store, missionId);
    expect(after.filter((kind) => kind === 'mission.segment_exhausted')).toHaveLength(1);
    expect(after).not.toContain('mission_failed');
  });
});

// ---------------------------------------------------------------------------
// Engine level: the boundary itself, and what a continuation re-executes.
// ---------------------------------------------------------------------------

const engineMigration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0016_mission_cli_sessions.sql', import.meta.url).href), 'utf8'),
  readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8'),
];

function engineDb(): D1Database {
  const db = new Database(':memory:');
  for (const sql of engineMigration) db.exec(sql);
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

const toolEvent = (
  seq: number,
  type: 'tool_call' | 'tool_result',
  data: Record<string, unknown>,
): OrchestratorEvent => ({
  seq,
  run_id: 'run-test',
  type,
  at: '2026-01-01T00:00:00.000Z',
  agent_id: null,
  model_id: null,
  platform: null,
  data,
});

const ENGINE_PLAN: ExecutionPlan = {
  objective: 'ship the release notes',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'software_engineer',
      objective: 'draft the notes',
      expected_output: 'draft',
      depends_on: [],
      acceptance_criteria: ['draft written'],
    },
    {
      task_id: 't2',
      agent_id: 'software_engineer',
      objective: 'polish the notes',
      expected_output: 'polish',
      depends_on: ['t1'],
      acceptance_criteria: ['notes polished'],
    },
  ] as ExecutionPlan['tasks'],
};

/** Records each task turn's prompt; optional delay makes a segment run out. */
function taskCaller(delayMs = 0) {
  const prompts: string[] = [];
  const caller: SpecialistCaller = {
    call: async (opts) => {
      const isTask = opts.tools.length > 0;
      if (isTask) {
        prompts.push(opts.user);
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return {
        content: isTask
          ? 'task done'
          : JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] }),
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: isTask
          ? [
              toolEvent(1, 'tool_call', { call_id: 'c0', tool: 'read_file', arguments: {} }),
              toolEvent(2, 'tool_result', { call_id: 'c0', status: 'success', output: 'ok' }),
            ]
          : [],
        cli_session_id: 'cli-segment',
      };
    },
  };
  return { caller, prompts };
}

function orchestrator(opts: {
  db: D1Database;
  store: MissionStore;
  caller: SpecialistCaller;
  segmentBudgetMs?: number;
  resumeMissionId: string | null;
  resumeRunId?: string;
}) {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const profile of defaultProfiles()) {
    registry.register(profile);
    prompts.register(profile);
  }
  return new TeamOrchestrator(registry, prompts, {
    db: opts.db,
    env: {} as never,
    request: ENGINE_PLAN.objective,
    requestedModel: null,
    specialistCaller: opts.caller,
    plannerModel: {
      complete: async () => ({
        content: JSON.stringify(ENGINE_PLAN),
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        cli_session_id: null,
      }),
    },
    missionStore: opts.store,
    supervisor: {},
    missionCliSession: { key: 'mission:segment-host' },
    resumeMissionId: opts.resumeMissionId,
    ...(opts.resumeRunId ? { resumeRunId: opts.resumeRunId } : {}),
    ...(typeof opts.segmentBudgetMs === 'number' ? { segmentBudgetMs: opts.segmentBudgetMs } : {}),
  } as never);
}

describe('engine segment boundary — finished work is replayed, not repeated', () => {
  it('stops at a clean boundary, keeps the checkpoint, and the continuation runs only the rest', async () => {
    const db = engineDb();
    const store = new MissionStore(db);

    // Segment 1: t1 takes longer than the whole segment budget (5 ms).
    const first = taskCaller(15);
    const run1 = await orchestrator({
      db,
      store,
      caller: first.caller,
      segmentBudgetMs: 5,
      resumeMissionId: null,
    }).run();

    expect(run1.status).toBe('segment_exhausted');
    expect(run1.task_results.find((task) => task.task_id === 't1')?.status).toBe('completed');
    // The drain closes t2 without executing it; that is not a completion.
    expect(run1.task_results.find((task) => task.task_id === 't2')?.status).not.toBe('completed');
    // t2 was never launched: the boundary stops new work, it never cuts a task.
    expect(first.prompts.some((prompt) => prompt.includes('draft the notes'))).toBe(true);
    expect(first.prompts.some((prompt) => prompt.includes('polish the notes'))).toBe(false);

    const storedMissionId = await store.findMissionIdByRun(run1.run_id);
    expect(storedMissionId).toBeTruthy();
    const tasksAfterFirst = await store.getTasks(storedMissionId as string);
    expect(tasksAfterFirst.find((task) => task.task_id === 't1')?.status).toBe('completed');
    expect(tasksAfterFirst.find((task) => task.task_id === 't2')?.status).not.toBe('completed');
    const spendAfterFirst = await store.getBudgetLedger(storedMissionId as string);
    expect(spendAfterFirst?.consumed.attempted_calls).toBeGreaterThan(0);

    // Segment 2 is a fresh segment: its own wall-clock budget, the same plan.
    const second = taskCaller();
    const run2 = await orchestrator({
      db,
      store,
      caller: second.caller,
      segmentBudgetMs: 1_000,
      resumeMissionId: storedMissionId,
      resumeRunId: run1.run_id,
    }).run();

    expect(run2.status).toBe('completed');
    // The completed task is replayed from the checkpoint, never executed twice.
    expect(second.prompts.some((prompt) => prompt.includes('draft the notes'))).toBe(false);
    expect(second.prompts.some((prompt) => prompt.includes('polish the notes'))).toBe(true);

    const spendAfterSecond = await store.getBudgetLedger(storedMissionId as string);
    expect(spendAfterSecond?.consumed.attempted_calls as number).toBeGreaterThan(
      spendAfterFirst?.consumed.attempted_calls as number,
    );
  });
});
