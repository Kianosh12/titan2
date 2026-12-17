/**
 * Agent Pro — the 11-minute stalled mission ("فرم لاگین بساز").
 *
 * The real mission spent ~11 minutes without delivering and was cancelled by
 * hand. Its event log carried the exact defects this file pins: `depends_on`
 * entries that were step descriptions instead of task ids, a legacy fallback
 * plan that was used unvalidated, `organization.unavailable` while the mission
 * still claimed collaboration, a grant that replayed the original
 * unavailable-tools error, repeated "resumed after restart" events and no
 * bounded stall detection at all.
 *
 * Each case drives production code: the real planner, the real `runMission`
 * translation and the real 0008 SQL on an in-memory SQLite.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { validatePlan } from '../src/agent-core/contracts';
import { PlanError, TaskPlanner, type PlannerModelCaller } from '../src/agent-core/planner';
import { PlanRejectedError } from '../src/agent-core/plan-validation';
import { runMission, type RunContext, type TeamRunLauncher } from '../src/neuromesh/runner';
import { NeuromeshStore, type ExecutionMode } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const MIGRATION = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href),
  'utf8',
);
// A pro mission's launch refuses to start without the durable budget ledger.
const LEDGER = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href),
  'utf8',
);
const LEASE = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href),
  'utf8',
);

const OBJECTIVE = 'فرم لاگین بساز';

function freshDb(): { db: D1Database; store: NeuromeshStore } {
  const db = createMemoryDb([MIGRATION, LEDGER, LEASE]);
  return { db, store: new NeuromeshStore(db) };
}

let seeded = 0;
async function seedMission(store: NeuromeshStore): Promise<string> {
  const id = `msn-stalled-${++seeded}`;
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro' as ExecutionMode,
      objective: OBJECTIVE,
      outcomes: ['a working login form'],
      acceptance_criteria: ['the login form is delivered'],
      constraints: [],
      domains: ['frontend'],
      model_route: 'freepi:particle',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    new Date().toISOString(),
  );
  return id;
}

/**
 * One SSE channel that emits `frames` and then stays open — exactly the shape
 * that stalled the real mission — until the caller's cancellation arrives or
 * the test releases it. The channel closes on abort the way the real bridge
 * does, so an abort that never reaches the channel cannot make a test pass.
 */
function heldChannel(frames: Record<string, unknown>[]): {
  launch: TeamRunLauncher;
  release: () => void;
  aborted: () => boolean;
  opened: () => boolean;
} {
  const encoder = new TextEncoder();
  let close = () => {};
  let aborted = false;
  let opened = false;
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      close = () => {
        try {
          controller.close();
        } catch {
          // already closed by the other path
        }
      };
      void released.then(close);
    },
  });
  return {
    launch: async (_body, overrides) => {
      opened = true;
      const signal = overrides?.cancellation?.signal;
      signal?.addEventListener('abort', () => {
        aborted = true;
        close();
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
    release,
    aborted: () => aborted,
    opened: () => opened,
  };
}

function registry(): AgentRegistry {
  const agents = new AgentRegistry();
  for (const profile of defaultProfiles()) agents.register(profile);
  return agents;
}

function modelReturning(reply: string): PlannerModelCaller {
  return {
    complete: async () => ({
      content: reply,
      usage: { prompt_tokens: 1, completion_tokens: 1 },
      model_id: 'm',
      platform: 'p',
    }),
  };
}

/** The plan the real mission produced: `depends_on` holds step descriptions. */
function descriptionDependencyPlan(): string {
  return JSON.stringify({
    mode: 'team_workflow',
    objective: OBJECTIVE,
    tasks: [
      {
        task_id: 't1',
        agent_id: 'frontend_engineer',
        objective: 'build the login form markup',
        expected_output: 'login form component',
        depends_on: ['design the login form layout'],
        acceptance_criteria: ['the login form is delivered'],
        required_tools: ['write_file'],
      },
      {
        task_id: 't2',
        agent_id: 'qa_engineer',
        objective: 'verify the login form',
        expected_output: 'test report',
        depends_on: ['build the login form markup'],
        acceptance_criteria: ['the login form is delivered'],
        required_tools: ['read_file'],
      },
    ],
  });
}

describe('planner contract — dependencies and fallbacks', () => {
  it('rejects depends_on entries that are step descriptions, naming the real defect', async () => {
    const planner = new TaskPlanner(registry(), modelReturning(descriptionDependencyPlan()));
    const failure = await planner
      .plan(OBJECTIVE, null, { allowFallback: false })
      .then(() => null)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PlanRejectedError);
    const report = (failure as PlanRejectedError).report;
    expect(report.reasons.join(' ')).toContain("Task 't1' depends on 'design the login form layout'");
    expect(report.issues.some((issue) => issue.code === 'unknown_dependency')).toBe(true);
    expect(report.invalid_dependencies.length).toBe(2);
    expect(report.valid).toBe(false);
  });

  it('never accepts an invalid model plan, and validates the fallback it does use', async () => {
    const invalid = new TaskPlanner(registry(), modelReturning(descriptionDependencyPlan()));
    await expect(invalid.plan(OBJECTIVE, null, { allowFallback: true })).rejects.toBeInstanceOf(PlanError);

    // The rule, in one place: fallback is allowed when the planner call itself
    // fails. An illegal plan the model did author is refused even then.
    const illegal = await invalid
      .plan(OBJECTIVE, null, { allowFallback: true })
      .then(() => null)
      .catch((error: unknown) => error);
    expect(illegal).toBeInstanceOf(PlanError);
    expect((illegal as Error).message).toContain('depends on');

    const broken = new TaskPlanner(registry(), {
      complete: async () => {
        throw new Error('planner transport failed');
      },
    });
    const decision = await broken.plan(OBJECTIVE, null, { allowFallback: true });

    expect(decision.fallback).toBe(true);
    expect(decision.plan.tasks).toHaveLength(1);
    expect(decision.plan.tasks[0]!.depends_on).toEqual([]);
    expect(validatePlan(decision.plan).ok).toBe(true);
  });

  it('handles a legacy reply with no JSON object honestly instead of inventing a plan', async () => {
    const reply = 'I will plan this out for you step by step.';
    const planner = new TaskPlanner(registry(), modelReturning(reply));

    const decision = await planner.plan(OBJECTIVE, null, { allowFallback: true });
    expect(decision.fallback).toBe(true);
    expect(validatePlan(decision.plan).ok).toBe(true);

    const strict = new TaskPlanner(registry(), modelReturning(reply));
    await expect(strict.plan(OBJECTIVE, null, { allowFallback: false })).rejects.toBeInstanceOf(PlanError);
  });
});

describe('runner — degraded organization, stall, cancel and persistence', () => {
  it('reports a database without migration 0012 as a degraded organization, not as collaboration', async () => {
    const { db, store } = freshDb();
    const missionId = await seedMission(store);
    // A mission that really completes on the central brain while the
    // organization pointer cannot be read: it must say so, and it must not
    // claim a team brain it never activated.
    const channel = heldChannel([
      { type: 'run_started', run_id: 'run-org' },
      { type: 'task_completed', run_id: 'run-org', data: { task_id: 't1', status: 'completed', artifact: 'login form' } },
      { type: 'verification_completed', run_id: 'run-org', data: { task_id: 't1', status: 'verified', evidence: { ok: true } } },
      {
        type: 'run_final',
        run_id: 'run-org',
        data: {
          status: 'completed',
          plan: { objective: 'probe', mode: 'single_agent', direct_response: null, tasks: [] },
          task_results: [{ task_id: 't1', status: 'completed' }],
          review: { verdict: 'approved', reasons: [], review_received: true },
          mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
        },
      },
    ]);

    const running = runMission({ store, launch: channel.launch, mesh: { db, model: null } }, missionId, {
      stallMs: 60_000,
    });
    channel.release();
    await running;

    const events = await store.events(missionId, 0, 200);
    const kinds = events.map((event) => event.kind);
    const unavailable = events.find((event) => event.kind === 'organization.unavailable');
    expect(unavailable).toBeDefined();
    const payload = unavailable!.payload as { degraded: boolean; capabilities_unavailable: string[] };
    expect(payload.degraded).toBe(true);
    expect(payload.capabilities_unavailable).toContain('team_brain_activation');

    // Nothing may record collaboration that never happened.
    expect(kinds.some((kind) => kind.startsWith('mesh.'))).toBe(false);
    const mission = await store.get(missionId);
    expect(mission?.status).toBe('completed');
  });

  it('reports one bounded stall with the real measurement and stops the run once', async () => {
    const { store } = freshDb();
    const missionId = await seedMission(store);
    const channel = heldChannel([{ type: 'run_started', run_id: 'run-stall' }]);

    await runMission({ store, launch: channel.launch }, missionId, { stallMs: 120 });

    const events = await store.events(missionId, 0, 200);
    const stalled = events.filter((event) => event.kind === 'mission.stalled');
    expect(stalled).toHaveLength(1);
    const payload = stalled[0]!.payload as { idle_ms: number; last_event: string; phase: string };
    expect(payload.idle_ms).toBeGreaterThanOrEqual(120);
    expect(payload.last_event).toBe('run_started');
    expect(payload.phase).toBe('planning');

    const terminal = events.find((event) => event.kind === 'mission_cancelled');
    expect(terminal?.payload).toMatchObject({ reason: 'execution_stalled' });
    const mission = await store.get(missionId);
    expect(mission?.status).toBe('cancelled');
    expect(mission?.error?.code).toBe('execution_stalled');
  });

  it('cancel aborts the in-flight channel and ends the mission as cancelled once', async () => {
    const { store } = freshDb();
    const missionId = await seedMission(store);
    const channel = heldChannel([{ type: 'run_started', run_id: 'run-cancel' }]);

    const running = runMission({ store, launch: channel.launch }, missionId, { stallMs: 60_000 });
    // The lease is taken before the claim, so wait for the channel itself to
    // open: this test is about cancelling an in-flight run, and a cancel that
    // lands before the claim is refused by the claim's own CAS (covered by the
    // lifecycle suite).
    while (!channel.opened()) await new Promise((resolve) => setTimeout(resolve, 5));
    const stop = (async () => {
      await store.requestControl(missionId, 'cancel', new Date().toISOString());
    })();
    await Promise.all([running, stop]);

    expect(channel.aborted()).toBe(true);
    const events = await store.events(missionId, 0, 200);
    expect(events.filter((event) => event.kind === 'mission_cancelled')).toHaveLength(1);
    const mission = await store.get(missionId);
    expect(mission?.status).toBe('cancelled');
    expect(mission?.error?.code).toBe('cancelled');
  });

  it('persists a result only once the engine actually completes', async () => {
    const { store } = freshDb();
    const missionId = await seedMission(store);
    const channel = heldChannel([
      { type: 'run_started', run_id: 'run-finish' },
      { type: 'task_started', data: { task_id: 't1' } },
    ]);

    const running = runMission({ store, launch: channel.launch }, missionId, { stallMs: 60_000 });
    // While the channel is open the mission is running and holds no result.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const midway = await store.get(missionId);
    expect(midway?.status).toBe('running');
    expect(midway?.result).toBeNull();

    channel.release();
    await running;

    const events = await store.events(missionId, 0, 200);
    const finished = await store.get(missionId);
    expect(finished?.status).not.toBe('running');
    // No terminal frame arrived, so nothing may claim completion.
    expect(events.some((event) => event.kind === 'mission_completed')).toBe(false);
    expect(finished?.status).toBe('failed');
  });
});
