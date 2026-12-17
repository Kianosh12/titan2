/**
 * Phase F — persistent mission storage & restart recovery.
 *
 * Three layers, all against a real SQLite database (better-sqlite3 behind a
 * D1-shaped adapter) with the real 0001 + 0002 migrations applied twice:
 *   1. the MissionStore repository: round trip, revisions, dedup, leases;
 *   2. a real restart: a fresh TeamOrchestrator + fresh MissionSupervisor
 *      resume a mission seeded exactly as a dead process leaves it;
 *   3. the Worker route: auth on POST /v1/missions/:id/resume and the
 *      not-found / terminal answers.
 *
 * Nothing is stubbed except the external model channel (SpecialistCaller),
 * which is the same seam every orchestrator test uses.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
// Resumes fail closed without the durable budget ledger (0017), so the fixture
// carries the applied migration the production schema has.
const migration17 = readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8');

/** D1-shaped adapter over better-sqlite3 (prepare/bind/first/run/all). */
function d1(db: Database.Database): D1Database {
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

function freshDb(): { db: Database.Database; env: D1Database } {
  const db = new Database(':memory:');
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  db.exec(migration17);
  db.exec(migration2); // re-applying the additive migration must be a no-op
  return { db, env: d1(db) };
}

const MISSION = 'mission-phase-f';
const RUN_ID = 'run-stored-1';

const plan: ExecutionPlan = {
  objective: 'document the rate limiter',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'research_engineer',
      objective: 'research the limiter',
      expected_output: 'findings',
      depends_on: [],
      acceptance_criteria: ['evidence cited'],
    },
    {
      task_id: 't2',
      agent_id: 'documentation_engineer',
      objective: 'write the docs',
      expected_output: 'doc',
      depends_on: ['t1'],
      acceptance_criteria: ['doc exists'],
    },
  ],
};

const completedT1: TaskResult = {
  task_id: 't1',
  agent_id: 'research_engineer',
  content: 'persisted t1 findings',
  status: 'completed',
  error: null,
  attempts: 1,
  duration_ms: 120,
  execution_status: 'executed',
};

async function startMission(store: MissionStore, lifecycle: 'created' | 'running' = 'created') {
  await store.startMission({
    mission_id: MISSION,
    run_id: RUN_ID,
    objective: plan.objective,
    lifecycle_status: lifecycle,
    legacy_status: 'draft',
  });
}

/**
 * Seed a mission exactly as a Worker that died mid-task leaves it: plan and
 * completed results are on disk, t2 was `running` when the process vanished.
 */
async function seedCrashedMission(store: MissionStore, opts: { degraded?: boolean } = {}) {
  await startMission(store, 'running');
  await store.saveDocument(MISSION, 'plan', { plan });
  await store.saveRuntimeState(MISSION, {
    lifecycle_status: 'running',
    run_id: RUN_ID,
    degraded: opts.degraded ?? false,
    degraded_reason: opts.degraded ? 'specification validation failed; legacy planning path' : null,
  });
  await store.saveTaskResult(MISSION, 1, completedT1);
  await store.beginAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'research_engineer' });
  await store.finishAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'completed' });
  await store.saveTaskState({
    mission_id: MISSION,
    plan_version: 1,
    task_id: 't2',
    status: 'running',
    agent_id: 'documentation_engineer',
    attempts: 1,
    started_at: '2026-11-28T00:00:00.000Z',
  });
}

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function recordingCaller(): SpecialistCaller & { profiles: string[] } {
  const profiles: string[] = [];
  return {
    profiles,
    call: async (opts) => {
      profiles.push(opts.profile.id);
      const content = opts.profile.id === 'project_manager'
        ? 'final summary built from the persisted findings'
        : `${opts.profile.id} executed`;
      return {
        content,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: [],
      };
    },
  };
}

/** A completely fresh orchestrator — the process-restart analogue. */
function freshOrchestrator(env: D1Database, caller: SpecialistCaller, store: MissionStore): TeamOrchestrator {
  const { registry, prompts } = setup();
  return new TeamOrchestrator(registry, prompts, {
    db: env,
    env: {} as never,
    request: plan.objective,
    requestedModel: null,
    specialistCaller: caller,
    missionStore: store,
    resumeMissionId: MISSION,
    // A brand-new supervisor is built and restored from the stored snapshot.
    supervisor: {},
  } as never);
}

describe('Phase F — MissionStore round trip and idempotency', () => {
  it('round-trips mission, brief/spec/plan, tasks, attempts, events and evidence', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await startMission(store);
    await store.saveDocument(MISSION, 'brief', { goal: 'g' });
    await store.saveDocument(MISSION, 'specification', { requirements: [] });
    await store.saveDocument(MISSION, 'plan', { plan });
    await store.saveRuntimeState(MISSION, { lifecycle_status: 'planning', run_id: RUN_ID });
    await store.saveTaskResult(MISSION, 1, completedT1);
    await store.beginAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'research_engineer' });
    await store.finishAttempt({ mission_id: MISSION, plan_version: 1, task_id: 't1', attempt_no: 1, status: 'completed' });

    // A different MissionStore instance over the same database = reload from disk.
    const reloaded = new MissionStore(env);
    const mission = await reloaded.loadMission(MISSION);
    expect(mission).not.toBeNull();
    expect(mission!.runtime!.run_id).toBe(RUN_ID);
    expect(mission!.plan!.payload).toEqual({ plan });
    expect(mission!.brief!.payload).toEqual({ goal: 'g' });
    expect((await reloaded.getTasks(MISSION, 1)).find((t) => t.task_id === 't1')!.result).toEqual(completedT1);
    expect(await reloaded.getAttempts(MISSION, 1)).toHaveLength(1);
  });

  it('keeps revision history and treats an identical re-save as a no-op', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await startMission(store);

    expect(await store.saveDocument(MISSION, 'plan', { plan })).toBe(1);
    expect(await store.saveDocument(MISSION, 'plan', { plan })).toBe(1); // replay
    const planV2 = { plan: { ...plan, objective: 'replanned' } };
    expect(await store.saveDocument(MISSION, 'plan', planV2, 'replan')).toBe(2);

    const history = await store.getDocumentHistory(MISSION, 'plan');
    expect(history.map((h) => h.version)).toEqual([1, 2]);
    expect(history[1]!.reason).toBe('replan');
    // The old revision is still readable after the pointer moved on.
    expect(await store.getDocument(MISSION, 'plan', 1)).toEqual({ plan });
  });

  it('dedups replayed events and evidence and persists the degraded / fallback reason', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await startMission(store);
    await store.saveRuntimeState(MISSION, {
      lifecycle_status: 'ready',
      degraded: true,
      degraded_reason: 'specification failed Phase C validation; legacy planning path',
    });

    const event = {
      event_id: 'evt-1',
      run_id: RUN_ID,
      seq: 1,
      type: 'mission_started' as const,
      mission_id: MISSION,
    };
    expect(await store.appendEvent(MISSION, event as never)).toBe(true);
    expect(await store.appendEvent(MISSION, event as never)).toBe(false);

    const evidence = {
      plan_version: 1,
      criterion_id: 'REQ-1.AC-1',
      task_id: 't1',
      kind: 'artifact' as const,
      tool_id: 'shell',
      tool_call_id: 'call-9',
      artifact_path: 'reports/x.txt',
      detail: 'suite green',
    };
    expect(await store.recordEvidence(MISSION, evidence)).toBe(true);
    expect(await store.recordEvidence(MISSION, evidence)).toBe(false);

    const runtime = (await new MissionStore(env).getRuntime(MISSION))!;
    expect(runtime.degraded).toBe(true);
    expect(runtime.degraded_reason).toBe('specification failed Phase C validation; legacy planning path');
  });

  it('prepareResume flips running → unknown once and returns completed results', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);

    const first = (await store.prepareResume(MISSION))!;
    expect(first.plan.tasks.map((t) => t.task_id)).toEqual(['t1', 't2']);
    expect(first.results.map((r) => r.task_id)).toEqual(['t1']);
    expect(first.unknown_task_ids).toEqual(['t2']);
    expect(first.run_id).toBe(RUN_ID);

    // Idempotent: a second prepare sees one unknown task, not a growing list.
    const second = (await store.prepareResume(MISSION))!;
    expect(second.unknown_task_ids).toEqual(['t2']);
    expect((await store.getTasks(MISSION, 1)).filter((t) => t.status === 'unknown')).toHaveLength(1);
  });

  it('claims a resume lease once and refuses a finished mission', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);

    expect((await store.claimResume('missing', 'lease-0')).status).toBe('missing');
    const claim = await store.claimResume(MISSION, 'lease-1');
    expect(claim.status).toBe('claimed');
    await store.completeResume(MISSION, 'lease-1', 'completed');
    expect((await store.claimResume(MISSION, 'lease-2')).status).toBe('terminal');

    await store.saveRuntimeState(MISSION, { lifecycle_status: 'completed' });
    expect((await store.claimResume(MISSION, 'lease-3')).status).toBe('terminal');
  });

  it('lets exactly one of two concurrent workers claim the same mission', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);

    const claims = await Promise.all([
      store.claimResume(MISSION, 'lease-a'),
      store.claimResume(MISSION, 'lease-b'),
    ]);
    expect(claims.map((c) => c.status).sort()).toEqual(['busy', 'claimed']);
    const winner = claims.find((c) => c.status === 'claimed')!;
    expect(winner.status === 'claimed' && winner.attempt_count).toBe(1);
    const winnerLease = winner.status === 'claimed' ? winner.lease_id : '';

    // The winner finishing releases the race: the loser is then refused, not re-run.
    await store.completeResume(MISSION, winnerLease, 'running');
    expect((await store.claimResume(MISSION, 'lease-c')).status).toBe('terminal');
  });

  it('refuses the second worker when two connections share one database file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mission-lease-'));
    const file = join(dir, 'missions.sqlite');
    const first = new Database(file);
    first.exec(migration1);
    first.exec(migration2);
    first.exec(migration3);
    const second = new Database(file);
    try {
      const storeA = new MissionStore(d1(first));
      await seedCrashedMission(storeA);

      const storeB = new MissionStore(d1(second));
      const claims = await Promise.all([
        storeA.claimResume(MISSION, 'worker-a'),
        storeB.claimResume(MISSION, 'worker-b'),
      ]);
      expect(claims.map((c) => c.status).sort()).toEqual(['busy', 'claimed']);
      const row = second
        .prepare('SELECT attempt_count FROM mission_resume_leases WHERE mission_id = ?')
        .get(MISSION) as { attempt_count: number };
      expect(row.attempt_count).toBe(1);
    } finally {
      first.close();
      second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reclaims a lease only after it goes stale, so a dead resumer cannot block forever', async () => {
    const { env } = freshDb();
    let now = new Date('2026-01-01T00:00:00.000Z');
    const store = new MissionStore(env, { now: () => now, lease_ttl_ms: 60_000 });
    await seedCrashedMission(store);

    expect((await store.claimResume(MISSION, 'lease-a')).status).toBe('claimed');
    now = new Date('2026-01-01T00:00:30.000Z');
    expect((await store.claimResume(MISSION, 'lease-b')).status).toBe('busy');
    now = new Date('2026-01-01T00:02:00.000Z');
    const reclaimed = await store.claimResume(MISSION, 'lease-c');
    expect(reclaimed.status).toBe('claimed');
    expect(reclaimed.status === 'claimed' && reclaimed.attempt_count).toBe(2);
  });
});

describe('Phase F — restart recovery through the real TeamOrchestrator', () => {
  it('replays completed work, never re-executes it, and refuses the unknown task', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);
    await store.prepareResume(MISSION);

    const caller = recordingCaller();
    const run = await freshOrchestrator(env, caller, store).run();

    // Same stored run, not a new mission.
    expect(run.run_id).toBe(RUN_ID);
    // Neither pre-crash specialist ran again; only synthesis asked a model.
    expect(caller.profiles).not.toContain('research_engineer');
    expect(caller.profiles).not.toContain('documentation_engineer');

    const t1 = run.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('completed');
    expect(t1.content).toBe('persisted t1 findings');

    const t2 = run.task_results.find((r) => r.task_id === 't2')!;
    // The contract records an unknown-outcome task as blocked, never executed.
    expect(t2.status).toBe('blocked');
    expect(t2.error).toMatch(/unknown state after restart/);

    // The blocked unknown task is not silently rewritten as completed.
    const stored = (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 't2')!;
    expect(stored.status).toBe('unknown');
    expect(stored.result).toBeNull();
  });

  it('a repeated recovery attempt is a no-op: nothing re-executes and no row is rewritten', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);
    await store.prepareResume(MISSION);

    const first = recordingCaller();
    const run = await freshOrchestrator(env, first, store).run();
    expect(run.status).toBe('failed'); // the blocked unknown task fails the mission
    const afterFirst = {
      t1: (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 't1')!,
      t2: (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 't2')!,
      attempts: await store.getAttempts(MISSION, 1),
      runtime: (await store.getRuntime(MISSION))!,
    };

    // The settled mission is terminal, so a second recovery is refused before
    // any task could run — recovery never runs completed work twice.
    const second = recordingCaller();
    await expect(freshOrchestrator(env, second, store).run()).rejects.toThrow(/terminal status/);
    expect(second.profiles).toHaveLength(0);

    const afterSecond = {
      t1: (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 't1')!,
      t2: (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 't2')!,
      attempts: await store.getAttempts(MISSION, 1),
      runtime: (await store.getRuntime(MISSION))!,
    };
    expect(afterSecond.t1.result).toEqual(afterFirst.t1.result);
    expect(afterSecond.t2.status).toBe('unknown');
    expect(afterSecond.attempts).toEqual(afterFirst.attempts);
    expect(afterSecond.runtime.lifecycle_status).toBe(afterFirst.runtime.lifecycle_status);

    // prepareResume is idempotent too: same single unknown task, no duplicates.
    const replay = (await store.prepareResume(MISSION))!;
    expect(replay.unknown_task_ids).toEqual(['t2']);
  });

  it('keeps the degraded / legacy fallback record through a restart', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store, { degraded: true });
    const resumed = (await store.prepareResume(MISSION))!;
    expect(resumed.runtime.degraded).toBe(true);
    expect(resumed.runtime.degraded_reason).toMatch(/legacy planning path/);

    const caller = recordingCaller();
    await freshOrchestrator(env, caller, store).run();
    const runtime = (await new MissionStore(env).getRuntime(MISSION))!;
    expect(runtime.degraded).toBe(true);
    expect(runtime.degraded_reason).toMatch(/legacy planning path/);
  });

  it('a resumed mission of a legacy (spec-less) plan still runs the stored plan', async () => {
    const { env } = freshDb();
    const store = new MissionStore(env);
    await seedCrashedMission(store);
    const resumed = (await store.prepareResume(MISSION))!;
    expect(resumed.specification).toBeNull();

    const caller = recordingCaller();
    const run = await freshOrchestrator(env, caller, store).run();
    expect(run.run_id).toBe(RUN_ID);
    expect(run.task_results.map((r) => r.task_id).sort()).toEqual(['t1', 't2']);
  });
});

describe('Phase F — Worker route POST /v1/missions/:id/resume', () => {
  const resumeRequest = (missionId: string, key = 'test-key') =>
    new Request(`https://worker.test/v1/missions/${missionId}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: '{}',
    });

  it('requires the inference API key before touching storage', async () => {
    const { env } = freshDb();
    const worker = (await import('../src/worker')).default;
    const res = await worker.fetch(resumeRequest(MISSION, 'wrong-key'), { DB: env, UNIFIED_API_KEY: 'test-key' } as never);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error?: { type?: string } }).error?.type).toBe('authentication_error');
  });

  it('answers 404 for an unknown mission and 409 for a finished one', async () => {
    const { env } = freshDb();
    const { handleMissionResume } = await import('../src/worker');

    const missing = await handleMissionResume(resumeRequest('nope'), { DB: env } as never, 'nope');
    expect(missing.status).toBe(404);

    const store = new MissionStore(env);
    await startMission(store);
    await store.saveDocument(MISSION, 'plan', { plan });
    await store.saveRuntimeState(MISSION, { lifecycle_status: 'completed', run_id: RUN_ID });

    const finished = await handleMissionResume(resumeRequest(MISSION), { DB: env } as never, MISSION);
    expect(finished.status).toBe(409);
    const body = (await finished.json()) as { resumed: boolean; reason: string };
    expect(body.resumed).toBe(false);
    expect(body.reason).toMatch(/already finished/);
  });

  it('answers 409 while another worker still holds the mission lease', async () => {
    const { env } = freshDb();
    const { handleMissionResume } = await import('../src/worker');

    const store = new MissionStore(env);
    await startMission(store);
    await store.saveDocument(MISSION, 'plan', { plan });
    await store.saveRuntimeState(MISSION, { lifecycle_status: 'running', run_id: RUN_ID });
    expect((await store.claimResume(MISSION, 'lease-held')).status).toBe('claimed');

    const busy = await handleMissionResume(resumeRequest(MISSION), { DB: env } as never, MISSION);
    expect(busy.status).toBe(409);
    const body = (await busy.json()) as { resumed: boolean; reason: string };
    expect(body.resumed).toBe(false);
    expect(body.reason).toMatch(/holds its lease/);
  });
});
