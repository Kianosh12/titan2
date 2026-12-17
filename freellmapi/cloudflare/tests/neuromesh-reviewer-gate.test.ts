/**
 * Agent Pro — the reviewer verdict is a gate, not a nicety.
 *
 * A mission whose run produced task results, or whose plan asked for work,
 * cannot complete on verified execution alone: the reviewer's canonical verdict
 * has to be present and approving. The only exception is an empty
 * `direct_response`, which dispatches no work and no reviewer turn.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMission, type VerificationCheck } from '../src/neuromesh/runner';
import { NeuromeshStore, type ExecutionMode } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = [
  '0008_neuromesh.sql',
  '0009_phase6_memory.sql',
  '0010_memory_sources.sql',
  '0011_learning_lifecycle.sql',
  '0012_stage5_evolution.sql',
  '0017_mission_budget_ledger.sql',
  '0018_mission_execution_lease.sql',
].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

let seeded = 0;

async function seed(store: NeuromeshStore): Promise<string> {
  const id = `msn_gate_${++seeded}`;
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro' as ExecutionMode,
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
    new Date().toISOString(),
  );
  return id;
}

const CENTRAL = JSON.stringify({
  intent: 'deliver a dark login form',
  facts: [],
  unknowns: [],
  concepts: [],
  conflicts: [],
  hypotheses: [],
  steps: [],
  risks: [],
  team_activations: [{ team: 'backend', focus: 'build the page' }],
  rationale: 'one artifact',
});

const VERIFIED = {
  ok: true,
  plan_valid: true,
  failed_tasks: [],
  criteria: [
    {
      criterion_id: 'c1',
      requirement_id: 'r1',
      priority: 'must',
      verified: true,
      reason: 'page read back with type="password"',
    },
  ],
};

const TASK = { task_id: 't1', status: 'completed', agent_id: 'frontend_engineer' };

interface RunOptions {
  plan: Record<string, unknown>;
  taskResults: Record<string, unknown>[];
  /** Undefined omits the review object entirely, as the engine does without a reviewer. */
  review?: unknown;
  verification?: unknown;
}

async function run(options: RunOptions) {
  const db = createMemoryDb(migrations);
  const store = new NeuromeshStore(db);
  const missionId = await seed(store);
  const model = { complete: async () => ({ content: CENTRAL, model_id: 'stub', platform: 'test' }) };
  const frames = [
    {
      type: 'run_final',
      run_id: 'run-gate',
      data: {
        result: {
          run_id: 'run-gate',
          status: 'completed',
          plan: options.plan,
          task_results: options.taskResults,
          mission_state: { status: 'completed', verification: options.verification ?? VERIFIED },
          cli_session_id: 'sess-gate',
          ...(options.review === undefined ? {} : { review: options.review }),
        },
      },
    },
  ];
  const encoder = new TextEncoder();
  const launch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )) as never;
  await runMission(
    { store, launch, learningDb: db, mesh: { db, model: null }, cognitive: { modelFor: () => model } },
    missionId,
    { stallMs: 60_000 },
  );
  const mission = await store.get(missionId);
  const report = (mission?.result as { final_report?: Record<string, unknown> } | null)?.final_report;
  const memories = await db
    .prepare('SELECT category, record_json FROM phase6_memory_records WHERE mission_id = ?')
    .bind(missionId)
    .all<{ category: string; record_json: string }>();
  return { mission, report, memories: memories.results ?? [] };
}

const statementOf = (memories: { category: string; record_json: string }[], category: string): string => {
  const row = memories.find((entry) => entry.category === category);
  expect(row).toBeDefined();
  return (JSON.parse(row!.record_json) as { statement: string }).statement;
};

const checkOf = (report: Record<string, unknown> | undefined) =>
  (report?.verification as { checks: VerificationCheck[] } | undefined)?.checks.find(
    (check) => check.id === 'reviewer',
  );

const WORK_PLAN = { objective: 'ship the page', mode: 'single_agent', direct_response: null, tasks: [] };
const DIRECT_PLAN = {
  objective: 'answer the question',
  mode: 'direct_response',
  direct_response: 'Use a dark palette with a real password field.',
  tasks: [],
};
const TEAM_PLAN = { objective: 'ship the page', mode: 'team_workflow', direct_response: null, tasks: [] };

describe('reviewer gate', () => {
  it('refuses a task-bearing mission with no review object', async () => {
    const { mission, report } = await run({ plan: WORK_PLAN, taskResults: [TASK] });
    expect(checkOf(report)).toEqual(
      expect.objectContaining({ result: 'NOT TESTED', required: true, detail: 'the run carried no reviewer verdict' }),
    );
    expect(report!.outcome).toBe('failed');
    expect(mission?.status).toBe('failed');
  });

  it('refuses a task-bearing mission with a malformed review', async () => {
    const { mission, report } = await run({
      plan: WORK_PLAN,
      taskResults: [TASK],
      review: { verdict: 42, reasons: 'not a verdict' },
    });
    expect(checkOf(report)).toEqual(expect.objectContaining({ result: 'NOT TESTED', required: true }));
    expect(report!.outcome).toBe('failed');
    expect(mission?.status).toBe('failed');
  });

  it('completes a task-bearing mission whose reviewer approved', async () => {
    const { mission, report } = await run({
      plan: WORK_PLAN,
      taskResults: [TASK],
      review: { verdict: 'approved', reasons: [], review_received: true },
    });
    expect(checkOf(report)).toEqual(expect.objectContaining({ result: 'PASS', required: true }));
    expect(report!.outcome).toBe('completed');
    expect(mission?.status).toBe('completed');
    expect(report!.reviewer).toEqual({ verdict: 'approved', reasons: [] });
    expect(report!.tool_evidence).toEqual([{ task_id: 't1', status: 'completed', detail: 'frontend_engineer' }]);
  });

  it('parks a task-bearing mission whose reviewer asked for the user', async () => {
    const { mission, report } = await run({
      plan: WORK_PLAN,
      taskResults: [TASK],
      review: { verdict: 'requires_user_input', reasons: ['which brand?'], review_received: true },
    });
    expect(checkOf(report)).toEqual(expect.objectContaining({ result: 'BLOCKED', required: true }));
    expect(report!.outcome).toBe('blocked');
    expect(mission?.status).toBe('failed');
  });

  it('keeps the empty direct answer exempt from the reviewer gate', async () => {
    const { mission, report } = await run({ plan: DIRECT_PLAN, taskResults: [] });
    expect(checkOf(report)).toEqual(
      expect.objectContaining({ result: 'NOT TESTED', required: false, detail: 'a direct answer dispatched no reviewer turn' }),
    );
    expect((report!.verification as { optional_gaps: string[] }).optional_gaps.join(' ')).toContain('reviewer:');
    expect(report!.outcome).toBe('completed');
    expect(mission?.status).toBe('completed');
  });

  it('refuses a non-direct_response mission with no review even without task results', async () => {
    const { mission, report } = await run({ plan: TEAM_PLAN, taskResults: [] });
    expect(checkOf(report)).toEqual(expect.objectContaining({ result: 'NOT TESTED', required: true }));
    expect(report!.outcome).toBe('failed');
    expect(mission?.status).toBe('failed');
  });

  it('captures the lesson from the real task results', async () => {
    const { memories } = await run({
      plan: WORK_PLAN,
      taskResults: [TASK],
      review: { verdict: 'approved', reasons: [], review_received: true },
    });
    expect(statementOf(memories, 'reflective')).toContain('1 completed task(s)');
  });

  it('captures the failure from the real task results', async () => {
    const { mission, memories } = await run({
      plan: WORK_PLAN,
      taskResults: [{ task_id: 't1', status: 'failed', agent_id: 'qa_engineer' }],
    });
    expect(mission?.status).toBe('failed');
    expect(statementOf(memories, 'episodic')).toContain('0/1 task(s) completed, 1 failure(s)');
  });
});
