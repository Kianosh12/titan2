/**
 * Phase 9 — runtime concurrency, cancellation and recovery reporting.
 *
 * These tests sit on the real scheduler in TeamOrchestrator (the same seam the
 * Phase 8 tests use: a real plan, a real concurrency budget, a real EventBus).
 * Only the external model channel (SpecialistCaller) and, for the recovery
 * case, the SQLite-backed D1 adapter are substituted.
 *
 *   1. a cancel is observed while a long specialist turn is still in flight —
 *      queued tasks are dropped immediately instead of after that turn ends;
 *   2. with a real concurrency limit of 1, a queued short task runs as soon as
 *      the long one frees the slot (FIFO, no starvation) and both complete;
 *   3. a task the previous process left `running` is reported as ambiguous on
 *      resume: `task_execution_ambiguous` + `recovery_required`, never guessed.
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
import type { AgentEvent } from '../src/agent-core/events';
import type { ExecutionPlan, TaskResult } from '../src/agent-core/contracts';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function planOf(tasks: ExecutionPlan['tasks']): ExecutionPlan {
  return { objective: 'phase 9 runtime', mode: 'team_workflow', direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

function fakePlanner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  };
}

const twoIndependent: ExecutionPlan['tasks'] = [
  { task_id: 'long', agent_id: 'research_engineer', objective: 'long turn', expected_output: 'findings', depends_on: [], acceptance_criteria: ['cited'] },
  { task_id: 'short', agent_id: 'data_analyst', objective: 'short turn', expected_output: 'numbers', depends_on: [], acceptance_criteria: ['computed'] },
  { task_id: 's1', agent_id: 'project_manager', objective: 'synthesize', expected_output: 'summary', depends_on: ['long', 'short'], acceptance_criteria: ['covers all'] },
];

describe('Phase 9 — cancellation reaches the scheduler while a turn is in flight', () => {
  it('settles as cancelled and never starts the queued task, without waiting for the long turn', async () => {
    const { registry, prompts } = setup();
    const calls: string[] = [];
    let release: () => void = () => {};
    const hanging = new Promise<void>((r) => { release = r; });
    const caller: SpecialistCaller = {
      call: async (opts) => {
        calls.push(opts.profile.id);
        // The first specialist turn never finishes on its own — exactly the
        // "long provider turn" case; the run must still stop on cancel.
        await hanging;
        return { content: 'late output', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const cancellation = { cancelled: false };
    const orchestrator = new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'phase 9 cancel',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: fakePlanner(planOf(twoIndependent.map((t) => ({ ...t, depends_on: [] })))) as never,
      // One real slot: `short` is queued behind `long`.
      budget: { max_concurrency: 1 } as never,
      cancellation,
    });

    const started = Date.now();
    const running = orchestrator.run();
    // Cancel only after the first turn is definitely in flight.
    await new Promise((r) => setTimeout(r, 150));
    expect(calls).toEqual(['research_engineer']);
    cancellation.cancelled = true;

    const run = await running;
    const elapsed = Date.now() - started;
    release();

    expect(run.status).toBe('cancelled');
    // The queued short task was never handed to a model.
    expect(calls).toEqual(['research_engineer']);
    // The loop reacted to the cancel, it did not wait for the hanging turn
    // (which never resolves on its own).
    expect(elapsed).toBeLessThan(3_000);
  });

  it('runs a queued short task as soon as the long one frees the only slot (FIFO)', async () => {
    const { registry, prompts } = setup();
    const order: { profile: string; at: number }[] = [];
    const caller: SpecialistCaller = {
      call: async (opts) => {
        const at = Date.now();
        if (opts.profile.id === 'research_engineer') await new Promise((r) => setTimeout(r, 200));
        order.push({ profile: opts.profile.id, at });
        // The legacy quality gate reads a real verdict from the reviewer.
        const content = opts.profile.id === 'qa_engineer'
          ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
          : opts.profile.id === 'project_manager' ? 'synthesis' : `${opts.profile.id} out`;
        return { content, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const run = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'phase 9 queue',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: fakePlanner(planOf(twoIndependent)) as never,
      budget: { max_concurrency: 1 } as never,
    }).run();

    expect(run.status).toBe('completed');
    const byId = new Map(run.task_results.map((r) => [r.task_id, r]));
    expect(byId.get('long')!.status).toBe('completed');
    expect(byId.get('short')!.status).toBe('completed');
    // Both specialists ran, and the short one started only after the long
    // turn's slot was released — the queue is FIFO, not dropped.
    expect(order.map((o) => o.profile).filter((p) => p === 'research_engineer' || p === 'data_analyst'))
      .toEqual(['research_engineer', 'data_analyst']);
    expect(Date.parse(byId.get('short')!.started_at!)).toBeGreaterThanOrEqual(Date.parse(byId.get('long')!.completed_at!) - 5);
  });
});

/* ── recovery reporting on a real database ─────────────────────────────── */

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
// The Agent Pro launch/resume gates fail closed without the durable budget
// ledger, so the fixture applies the migration the production schema has.
const migration17 = readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8');

function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => { params = args; return stmt; },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

function freshDb(): { db: Database.Database; env: D1Database; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'phase9-'));
  const db = new Database(join(dir, 'test.sqlite'));
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  db.exec(migration17);
  return { db, env: d1(db), cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const MISSION = 'mission-phase-9';
const RUN_ID = 'run-phase-9';

const recoveryPlan: ExecutionPlan = {
  objective: 'recover the mission',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    { task_id: 'done', agent_id: 'research_engineer', objective: 'finished before the crash', expected_output: 'findings', depends_on: [], acceptance_criteria: ['cited'] },
    { task_id: 'ambiguous', agent_id: 'documentation_engineer', objective: 'was running when the process died', expected_output: 'doc', depends_on: ['done'], acceptance_criteria: ['written'] },
  ],
};

const completedDone: TaskResult = {
  task_id: 'done',
  agent_id: 'research_engineer',
  content: 'persisted findings',
  status: 'completed',
  error: null,
  attempts: 1,
  duration_ms: 90,
  execution_status: 'executed',
};

describe('Phase 9 — resume reports an ambiguous task instead of guessing', () => {
  it('emits task_execution_ambiguous and recovery_required, re-executes nothing, keeps the stored run', async () => {
    const { env, cleanup } = freshDb();
    try {
      const store = new MissionStore(env);
      await store.startMission({ mission_id: MISSION, run_id: RUN_ID, objective: recoveryPlan.objective, lifecycle_status: 'running', legacy_status: 'draft' });
      await store.saveDocument(MISSION, 'plan', { plan: recoveryPlan });
      await store.saveRuntimeState(MISSION, { lifecycle_status: 'running', run_id: RUN_ID, degraded: false, degraded_reason: null });
      await store.saveTaskResult(MISSION, 1, completedDone);
      await store.beginAttempt({ mission_id: MISSION, plan_version: 1, task_id: 'done', attempt_no: 1, agent_id: 'research_engineer' });
      await store.finishAttempt({ mission_id: MISSION, plan_version: 1, task_id: 'done', attempt_no: 1, status: 'completed' });
      await store.saveTaskState({
        mission_id: MISSION,
        plan_version: 1,
        task_id: 'ambiguous',
        status: 'running',
        agent_id: 'documentation_engineer',
        attempts: 1,
        started_at: '2026-12-04T00:00:00.000Z',
      });
      await store.prepareResume(MISSION);

      const events: AgentEvent[] = [];
      const called: string[] = [];
      const caller: SpecialistCaller = {
        call: async (opts) => {
          called.push(opts.profile.id);
          return {
            content: opts.profile.id === 'project_manager' ? 'summary' : 'output',
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            model_id: 'm',
            platform: 'p',
            tool_events: [],
          };
        },
      };
      const { registry, prompts } = setup();
      const run = await new TeamOrchestrator(registry, prompts, {
        db: env,
        env: {} as never,
        request: recoveryPlan.objective,
        requestedModel: null,
        specialistCaller: caller,
        missionStore: store,
        resumeMissionId: MISSION,
        supervisor: {},
        onEvent: (ev: AgentEvent) => events.push(ev),
      } as never).run();

      // Same stored identifiers, no new mission.
      expect(run.run_id).toBe(RUN_ID);
      // Neither pre-crash specialist ran again.
      expect(called).not.toContain('research_engineer');
      expect(called).not.toContain('documentation_engineer');

      const ambiguous = events.find((e) => e.type === 'task_execution_ambiguous')!;
      expect(ambiguous).toBeTruthy();
      expect(ambiguous.task_id).toBe('ambiguous');
      expect((ambiguous.data as Record<string, unknown>).re_executed).toBe(false);

      const required = events.find((e) => e.type === 'recovery_required')!;
      expect(required).toBeTruthy();
      expect((required.data as Record<string, unknown>).task_ids).toEqual(['ambiguous']);

      // The unknown outcome is never rewritten as a success or a failure.
      const stored = (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 'ambiguous')!;
      expect(stored.status).toBe('unknown');
      expect(stored.result).toBeNull();
      // The completed task kept its persisted output.
      const done = (await store.getTasks(MISSION, 1)).find((t) => t.task_id === 'done')!;
      expect(done.result).toEqual(completedDone);
    } finally {
      cleanup();
    }
  });
});
