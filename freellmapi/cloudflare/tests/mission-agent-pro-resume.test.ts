/**
 * Agent Pro — an approval-blocked mission resumes under the row it was stored
 * with, and keeps its CLI conversation.
 *
 * The host launches the team engine with `resumeMissionId: null` (worker.ts), so
 * the engine stores the mission as `mission-<runId>`. The approval grant resumes
 * that same mission with the HOST mission id (`runner.ts` passes
 * `resumeMissionId: <host id>`). The engine therefore has to find its row by the
 * run id the two sides share: looking it up only by the host id refused every
 * Agent Pro resume ("mission ... is not stored") and dropped the mission's CLI
 * conversation with it.
 *
 * Nothing here is stubbed except the external model channel.
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { SpecialistCallError, TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { OrchestratorEvent } from '../src/tools/protocol';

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

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');
const migration16 = readFileSync(fileURLToPath(new URL('../d1/migrations/0016_mission_cli_sessions.sql', import.meta.url).href), 'utf8');
// The Agent Pro launch/resume gates fail closed without the durable budget
// ledger, so the fixture applies the migration the production schema has.
const migration17 = readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8');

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

function freshDb(): D1Database {
  const db = new Database(':memory:');
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  db.exec(migration16);
  db.exec(migration17);
  return d1(db);
}

function registries(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

/** The host mission id the Agent Pro runner knows; never the engine's row id. */
const HOST_MISSION_ID = 'agent-pro-mission-a';
const HOST_SESSION_KEY = `mission:${HOST_MISSION_ID}`;

/** t1 is low risk and runs; t2 needs an approval-gated tool (terminal_exec). */
const blockedPlan: ExecutionPlan = {
  objective: 'create the login form',
  mode: 'team_workflow',
  direct_response: null,
  synthesis_agent: 'project_manager',
  tasks: [
    {
      task_id: 't1',
      agent_id: 'software_engineer',
      objective: 'draft the markup',
      expected_output: 'markup',
      depends_on: [],
      acceptance_criteria: ['markup drafted'],
    },
    {
      task_id: 't2',
      agent_id: 'software_engineer',
      objective: 'run the build',
      expected_output: 'build output',
      depends_on: ['t1'],
      acceptance_criteria: ['build ran'],
      required_tools: ['terminal_exec'],
    },
  ] as ExecutionPlan['tasks'],
};

/** Every task gated: nothing can run, so the plan parks before any turn. */
const allGatedPlan: ExecutionPlan = {
  ...blockedPlan,
  tasks: blockedPlan.tasks.map((task) => ({ ...task, required_tools: ['terminal_exec'] })),
};

function planner(plan: ExecutionPlan, cliSessionId: string | null = null) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
      cli_session_id: cliSessionId,
    }),
  } as never;
}

/** Records the session scope of every turn and reports a CLI conversation id. */
function sessionCaller(reportedId: string | null, executes = 'now') {
  const seen: { key: string | null; id: string | null; tools: number }[] = [];
  const caller: SpecialistCaller = {
    call: async (opts) => {
      seen.push({ key: opts.session?.key ?? null, id: opts.session?.id ?? null, tools: opts.tools.length });
      const isTask = opts.tools.length > 0;
      return {
        content: isTask
          ? `task done by ${opts.profile.id}`
          : JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] }),
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: isTask
          ? [
              toolEvent(1, 'tool_call', { call_id: 'c0', tool: executes, arguments: {} }),
              toolEvent(2, 'tool_result', { call_id: 'c0', status: 'success', output: 'ok' }),
            ]
          : [],
        cli_session_id: reportedId,
      };
    },
  };
  return { caller, seen };
}

/** The worker's KV (CACHE) as the approval snapshot store, in memory. */
function memoryKv(): KVNamespace {
  const map = new Map<string, string>();
  return {
    get: async (key: string) => map.get(key) ?? null,
    put: async (key: string, value: string) => {
      map.set(key, value);
    },
    delete: async (key: string) => {
      map.delete(key);
    },
  } as unknown as KVNamespace;
}

function orchestrator(opts: {
  env: D1Database;
  store: MissionStore;
  caller: SpecialistCaller;
  cache?: KVNamespace;
  resumeMissionId: string | null;
  resumeRunId?: string;
  plannerSessionId?: string | null;
  plan?: ExecutionPlan;
  allowSensitive?: boolean;
  approvedTools?: string[];
  /** Only a caller that confirmed the stored mission is Agent Lite passes false. */
  requireBudgetLedger?: boolean;
}) {
  const { registry, prompts } = registries();
  return new TeamOrchestrator(registry, prompts, {
    db: opts.env,
    env: {} as never,
    request: blockedPlan.objective,
    requestedModel: null,
    specialistCaller: opts.caller,
    plannerModel: planner(opts.plan ?? blockedPlan, opts.plannerSessionId ?? null),
    missionStore: opts.store,
    supervisor: {},
    missionCliSession: { key: HOST_SESSION_KEY },
    resumeMissionId: opts.resumeMissionId,
    ...(opts.cache ? { cache: opts.cache } : {}),
    ...(opts.resumeRunId ? { resumeRunId: opts.resumeRunId } : {}),
    ...(opts.allowSensitive ? { allowSensitive: true } : {}),
    ...(opts.approvedTools ? { approvedTools: opts.approvedTools } : {}),
    ...(opts.requireBudgetLedger === false ? { requireBudgetLedger: false } : {}),
  } as never);
}

describe('Agent Pro resume — identity and CLI conversation', () => {
  it('replays the blocked run from the row it stored, and reconnects its CLI session', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const cache = memoryKv();

    // 1. The host's first launch: the engine picks its own row id.
    const first = sessionCaller('cli-conv-a');
    const parked = await orchestrator({
      env,
      store,
      cache,
      caller: first.caller,
      resumeMissionId: null,
    }).run();

    // The engine reports the resumable block: status `blocked`, plus the
    // approval the host turns into a paused mission.
    expect(parked.status).toBe('blocked');
    expect(parked.approval_required?.tools).toEqual(['terminal_exec']);
    expect(parked.approval_required?.resume_run_id).toBe(parked.run_id);
    const storedMissionId = `mission-${parked.run_id}`;
    // The engine stored the row under the run, not under the host's mission id.
    expect(await store.findMissionIdByRun(parked.run_id)).toBe(storedMissionId);
    expect(await store.getCliSessionId(storedMissionId)).toBe('cli-conv-a');
    // t1 ran on the mission-scoped conversation; t2 never reached the model.
    expect(first.seen[0]).toEqual({ key: HOST_SESSION_KEY, id: null, tools: expect.any(Number) });
    expect(first.seen).toHaveLength(1);

    // 2. The approval grant resumes with the HOST mission id (runner.ts).
    const resumed = sessionCaller('cli-conv-a', 'terminal_exec');
    const run = await orchestrator({
      env,
      store,
      cache,
      caller: resumed.caller,
      resumeMissionId: HOST_MISSION_ID,
      resumeRunId: parked.run_id,
      allowSensitive: true,
      approvedTools: ['terminal_exec'],
    }).run();

    expect(run.status).toBe('completed');
    // The resumed run is the same stored mission, not a new one.
    expect(run.run_id).toBe(parked.run_id);
    // Its turns reconnected to the mission's own conversation by stored id.
    expect(resumed.seen[0]).toEqual({ key: HOST_SESSION_KEY, id: 'cli-conv-a', tools: expect.any(Number) });
    // The blocked task really executed after the grant.
    expect(run.task_results.find((r) => r.task_id === 't2')?.status).toBe('completed');
  });

  it('stores the session id the planner opens, before any specialist turn', async () => {
    // A mission that parks on its plan's first gated tool never reaches a
    // specialist turn, yet its conversation already exists: the planner opened
    // it. Without this the grant-resume had no id to reconnect to.
    const env = freshDb();
    const store = new MissionStore(env);
    const caller = sessionCaller('cli-conv-a', 'terminal_exec');

    const parked = await orchestrator({
      env,
      store,
      cache: memoryKv(),
      caller: caller.caller,
      plannerSessionId: 'cli-plan-a',
      plan: allGatedPlan,
      resumeMissionId: null,
    }).run();

    expect(parked.approval_required).toBeTruthy();
    expect(caller.seen).toHaveLength(0);
    expect(await store.getCliSessionId(`mission-${parked.run_id}`)).toBe('cli-plan-a');
  });

  it('parks when a specialist runs an approval-gated tool the mission never granted', async () => {
    // Measured live: the mission had no sensitive grant, the model called the
    // CLI's native `bash` anyway, and the CLI really ran it. Crediting that as
    // `ok` completed a task on unauthorized work. The denial now parks the task
    // (like the preflight does for a planned gated tool) so a grant resumes it.
    const ungatedPlan: ExecutionPlan = {
      ...blockedPlan,
      tasks: blockedPlan.tasks.map((task) => ({ ...task, required_tools: undefined })),
    };
    const deniedCaller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.tools.length > 0) {
          const err = new SpecialistCallError(
            'permission_denied',
            'approval required for terminal_exec: the mission has no grant for it',
          );
          err.approval_required_tools = ['terminal_exec'];
          throw err;
        }
        return {
          content: JSON.stringify({ verdict: 'approved', reasons: ['criteria met'], corrections: [] }),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'test-model',
          platform: 'test',
          tool_events: [],
        };
      },
    };

    const env = freshDb();
    const run = await orchestrator({
      env,
      store: new MissionStore(env),
      caller: deniedCaller,
      plan: ungatedPlan,
      resumeMissionId: null,
    }).run();

    expect(run.status).toBe('blocked');
    expect(run.approval_required?.tools).toEqual(['terminal_exec']);
    const task = run.task_results.find((r) => r.task_id === 't1');
    expect(task?.status).toBe('blocked');
    expect(task?.execution_status).toBe('not_executed_approval_required');
    expect(run.task_results.some((r) => r.status === 'failed')).toBe(false);
  });

  it('resumes a stored Agent Lite mission without the ledger only when the caller says so', async () => {
    // 1. Park a mission while the ledger exists, so its plan and task state are
    //    real stored state rather than an empty row.
    const env = freshDb();
    const store = new MissionStore(env);
    // The approval snapshot lives in KV; the first run and the refused resume
    // share it so the refusal is decided by the ledger gate, not by a missing
    // resume token.
    const cache = memoryKv();
    const first = sessionCaller('cli-plan-a');
    const parked = await orchestrator({
      env,
      store,
      cache,
      caller: first.caller,
      plannerSessionId: 'cli-plan-a',
      plan: allGatedPlan,
      resumeMissionId: null,
    }).run();
    expect(parked.status).toBe('blocked');
    const storedId = `mission-${parked.run_id}`;

    // 2. A database where 0017 was never applied: the durable ledger is gone.
    await env.prepare('DROP TABLE mission_budget_ledger').run();
    expect(await store.budgetLedgerStatus()).toMatchObject({ state: 'missing' });

    // 3. Default: the requirement is on, so the resume is refused before a
    //    single turn and nothing stored is overwritten.
    const refusedCaller = sessionCaller('cli-plan-a', 'terminal_exec');
    const refused = await orchestrator({
      env,
      store,
      cache,
      caller: refusedCaller.caller,
      resumeMissionId: HOST_MISSION_ID,
      resumeRunId: parked.run_id,
      allowSensitive: true,
      approvedTools: ['terminal_exec'],
    }).run();
    expect(refused.status).toBe('failed');
    expect(refused.error).toMatch(/budget ledger unavailable/);
    expect(refusedCaller.seen).toHaveLength(0);
    expect(await store.getCliSessionId(storedId)).toBe('cli-plan-a');
    expect((await store.getTasks(storedId)).map((task) => task.task_id)).toEqual(['t1', 't2']);

    // 4. A confirmed Light resume turns the requirement off explicitly and runs
    //    the stored plan from its checkpoint on the stored conversation. No KV
    //    snapshot here: this replays the D1 mission, the Light path.
    const lightCaller = sessionCaller('cli-plan-a', 'terminal_exec');
    const resumed = await orchestrator({
      env,
      store,
      caller: lightCaller.caller,
      resumeMissionId: HOST_MISSION_ID,
      resumeRunId: parked.run_id,
      allowSensitive: true,
      approvedTools: ['terminal_exec'],
      requireBudgetLedger: false,
    }).run();
    expect(resumed.status).toBe('completed');
    expect(resumed.run_id).toBe(parked.run_id);
    expect(lightCaller.seen[0]).toEqual({ key: HOST_SESSION_KEY, id: 'cli-plan-a', tools: expect.any(Number) });
    expect(resumed.task_results.map((r) => r.status)).toEqual(['completed', 'completed']);
  });

  it('still refuses a resume whose run is not stored anywhere', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const caller = sessionCaller('cli-conv-a');

    const run = await orchestrator({
      env,
      store,
      caller: caller.caller,
      resumeMissionId: 'agent-pro-mission-unknown',
      resumeRunId: 'run-that-never-existed',
    }).run();

    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/mission not found in the mission store/);
    expect(caller.seen).toHaveLength(0);
  });

  it('refuses a resume whose host id is a different stored mission, and touches neither', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const cache = memoryKv();

    // 1. A parked Agent Pro run: stored as `mission-<run>`, its task running.
    const first = sessionCaller('cli-conv-a');
    const parked = await orchestrator({ env, store, cache, caller: first.caller, resumeMissionId: null }).run();
    const storedMissionId = `mission-${parked.run_id}`;
    expect(parked.status).toBe('blocked');
    const storedTasksBefore = await store.getTasks(storedMissionId);

    // 2. The host id names a DIFFERENT stored mission, with a task mid-flight.
    await store.startMission({
      mission_id: HOST_MISSION_ID,
      run_id: 'run-host-other',
      objective: 'an unrelated mission',
      lifecycle_status: 'running',
      legacy_status: 'running',
    });
    await store.saveDocument(HOST_MISSION_ID, 'plan', { plan: blockedPlan }, 'conflict fixture');
    await store.saveTaskState({ mission_id: HOST_MISSION_ID, plan_version: 1, task_id: 'h1', status: 'running' });

    // 3. The caller resumes the parked run under the conflicting host id.
    const caller = sessionCaller('cli-conv-a', 'terminal_exec');
    const run = await orchestrator({
      env,
      store,
      cache,
      caller: caller.caller,
      resumeMissionId: HOST_MISSION_ID,
      resumeRunId: parked.run_id,
      allowSensitive: true,
      approvedTools: ['terminal_exec'],
    }).run();

    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/mission_identity_conflict/);
    expect(run.error).toContain(storedMissionId);
    // No model turn ran, so no CLI conversation was used or written.
    expect(caller.seen).toHaveLength(0);

    // The mission the run names is untouched (still blocked, same session).
    expect(await store.getTasks(storedMissionId)).toEqual(storedTasksBefore);
    expect(await store.getCliSessionId(storedMissionId)).toBe('cli-conv-a');

    // The host-named mission is untouched too — in particular its running task
    // was not rewritten to `unknown` by a resume probe against the wrong row.
    expect((await store.getTasks(HOST_MISSION_ID)).find((task) => task.task_id === 'h1')?.status).toBe('running');
    expect((await store.getRuntime(HOST_MISSION_ID))?.run_id).toBe('run-host-other');
  });
});
