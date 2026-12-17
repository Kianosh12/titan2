/**
 * Mission artifact delivery — the workspace file a tool produced must survive
 * verification and the evidence write instead of being dropped.
 *
 * Everything here runs against a real SQLite database (better-sqlite3 behind a
 * D1-shaped adapter) with the real 0001 + 0002 migrations; the model channel is
 * replaced by a recording SpecialistCaller, the same seam every orchestrator
 * test uses. No file bytes are copied into D1: only the workspace path travels.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { MissionSupervisor } from '../src/agent-core/mission-supervisor';
import { MissionStore } from '../src/agent-core/mission-store';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan, PlannedTask, TaskResult } from '../src/agent-core/contracts';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';
import type { MissionEngine } from '../src/agent-core/mission-engine';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');

/** The workspace path a real browser_screenshot leaves behind. */
const SHOT = 'artifacts/shot.png';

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
  return { db, env: d1(db) };
}

const BRIEF: MissionBrief = {
  mission_id: 'mission-artifact',
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  goal: 'Screenshot the local page',
  expected_outcomes: ['Screenshot exists'],
  constraints: [],
  non_goals: [],
  assumptions: [],
  open_questions: [],
  success_signals: [],
};

const SPECIFICATION: Specification = {
  mission_id: 'mission-artifact',
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  requirements: [
    {
      id: 'REQ-shot',
      statement: 'A screenshot of the page is captured',
      priority: 'must',
      source_refs: [],
      acceptance_criteria: [{ id: 'REQ-shot.AC-1', text: 'a png exists in the workspace', verification: 'test' }],
    },
  ],
};

function task(overrides: Partial<PlannedTask> & Pick<PlannedTask, 'task_id'>): PlannedTask {
  return {
    agent_id: 'software_engineer',
    objective: `do ${overrides.task_id}`,
    expected_output: 'a written deliverable',
    depends_on: [],
    acceptance_criteria: ['done'],
    requirement_ids: ['REQ-shot'],
    acceptance_criterion_refs: ['REQ-shot.AC-1'],
    ...overrides,
  } as PlannedTask;
}

const plan: ExecutionPlan = {
  objective: 'screenshot the page',
  mode: 'single_agent',
  direct_response: null,
  tasks: [task({ task_id: 't1' })],
  synthesis_agent: 'project_manager',
};

/** write_file + read-back + a browser screenshot attachment (path only). */
const ARTIFACT_TOOL_EVENTS = [
  { type: 'tool_call', data: { call_id: 'c1', tool_id: 'write_file', arguments: { path: 'notes.md', content: 'x' } } },
  { type: 'tool_result', data: { call_id: 'c1', status: 'ok' } },
  { type: 'tool_call', data: { call_id: 'c2', tool_id: 'read_file', arguments: { path: 'notes.md' } } },
  {
    type: 'tool_result',
    data: {
      call_id: 'c2',
      status: 'ok',
      output: { path: 'notes.md', start_line: 1, end_line: 1, truncated: false },
    },
  },
  { type: 'tool_call', data: { call_id: 'c3', tool_id: 'browser_screenshot', arguments: { path: SHOT } } },
  {
    type: 'tool_result',
    data: {
      call_id: 'c3',
      status: 'ok',
      output: {
        engine: 'browser',
        op: 'browser_screenshot',
        path: SHOT,
        attachment: { path: SHOT, mime: 'image/png', width: 1280, height: 720 },
      },
    },
  },
] as never[];

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function plannerFor(reply: unknown) {
  return {
    complete: async () => ({
      content: JSON.stringify(reply),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'planner-test',
      platform: 'test',
    }),
  };
}

function specEngine(): MissionEngine {
  return {
    prepare: async () => ({
      mission_id: SPECIFICATION.mission_id,
      brief: BRIEF,
      specification: SPECIFICATION,
      warnings: [],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
      generations: {
        brief: { attempts: 1, raw: '' } as never,
        specification: { attempts: 1, raw: '' } as never,
      },
    }),
  } as unknown as MissionEngine;
}

function recordingCaller(events: unknown[]): SpecialistCaller & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    call: async (opts) => {
      calls.push(opts.profile.id);
      if (opts.profile.id === 'qa_engineer') {
        return {
          content: JSON.stringify({ verdict: 'approved', reasons: ['criteria met'], corrections: [] }),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      }
      return {
        content: 'screenshot captured',
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        model_id: 'm',
        platform: 'p',
        tool_events: events as never,
      };
    },
  };
}

function build(opts: { store?: MissionStore; caller: SpecialistCaller }): TeamOrchestrator {
  const { registry, prompts } = setup();
  return new TeamOrchestrator(registry, prompts, {
    db: {} as never,
    env: {} as never,
    request: 'screenshot the page',
    requestedModel: null,
    specialistCaller: opts.caller,
    plannerModel: plannerFor(plan),
    missionEngine: specEngine(),
    supervisor: {},
    ...(opts.store ? { missionStore: opts.store } : {}),
  } as never);
}

describe('Mission artifact delivery — verification evidence', () => {
  it('keeps the produced workspace path on the task it belongs to', async () => {
    const run = await build({ caller: recordingCaller(ARTIFACT_TOOL_EVENTS) }).run();

    const verification = run.mission_state?.verification;
    expect(verification).toBeTruthy();
    const evidence = verification!.evidence.filter((e) => e.task_id === 't1');
    expect(evidence).toHaveLength(1);
    expect(evidence[0]!.artifacts).toEqual([SHOT]);
    // Verification still covers the criterion: the artifact never replaces evidence.
    expect(verification!.criteria.every((c) => c.verified)).toBe(true);
  });

  it('records the same path on mission_evidence when the mission is persisted', async () => {
    const { db, env } = freshDb();
    const store = new MissionStore(env);
    const run = await build({ store, caller: recordingCaller(ARTIFACT_TOOL_EVENTS) }).run();
    expect(run.status).toBe('completed');

    const missionId = (db.prepare('select mission_id from missions').get() as { mission_id: string }).mission_id;
    const stored = await new MissionStore(env).listEvidence(missionId, { limit: 100 });
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.map((e) => e.artifact_path)).toEqual([SHOT]);
    expect(stored.map((e) => e.criterion_id)).toEqual(['REQ-shot.AC-1']);
  });
});

describe('Mission artifact delivery — supervisor state', () => {
  it('collects artifacts from tool results without touching evidence for other tasks', () => {
    const supervisor = new MissionSupervisor({
      mission_id: 'm-1',
      objective: 'x',
      plan,
      specification: SPECIFICATION,
      plan_validation: {
        valid: true,
        mode: 'single_agent',
        issues: [],
        warnings: [],
        repaired: [],
        uncovered_criteria: [],
        unknown_criteria: [],
        uncovered_requirements: [],
      } as never,
    });
    supervisor.beginMission();
    supervisor.recordPreparation({ ok: true });
    supervisor.acceptPlan(null);
    supervisor.beginRun();

    supervisor.observe({ type: 'task_assigned', seq: 1, timestamp: '', task_id: 't1', run_id: 'r', data: { agent_id: 'software_engineer' } } as never);
    for (const [i, te] of (ARTIFACT_TOOL_EVENTS as { type: string; data: Record<string, unknown> }[]).entries()) {
      supervisor.observe({ type: te.type, seq: 10 + i, timestamp: '', run_id: 'r', task_id: 't1', data: te.data } as never);
    }

    const state = supervisor.state();
    const t1 = state.progress.tasks.find((t) => t.task_id === 't1')!;
    expect(t1.artifacts).toEqual([SHOT]);
    // A tool result without an attachment adds nothing.
    supervisor.observe({ type: 'tool_result', seq: 40, timestamp: '', run_id: 'r', task_id: 't1', data: { status: 'ok', output: { path: 'notes.md' } } } as never);
    expect(supervisor.state().progress.tasks.find((t) => t.task_id === 't1')!.artifacts).toEqual([SHOT]);

    const results: TaskResult[] = [
      {
        task_id: 't1',
        agent_id: 'software_engineer',
        content: 'done',
        status: 'completed',
        error: null,
        attempts: 1,
        duration_ms: 10,
      } as TaskResult,
    ];
    supervisor.absorbResults(results);
    const verification = supervisor.verify({ results });
    expect(verification.evidence[0]!.artifacts).toEqual([SHOT]);
  });
});
