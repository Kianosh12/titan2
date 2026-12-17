/**
 * Agent Pro — the terminal result says what it actually proved.
 *
 * The dark-login-form mission wrote its file and was reported as failed with no
 * way to tell "the work is there but unproven" from "execution broke". The final
 * report now carries the outcome, the per-check verdicts, the reviewer, the
 * activation evidence and the ids, and `unverified` is its own outcome.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMission, type VerificationCheck } from '../src/neuromesh/runner';
import { NeuromeshStore, type ExecutionMode } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = ['0008_neuromesh.sql', '0012_stage5_evolution.sql', '0017_mission_budget_ledger.sql', '0018_mission_execution_lease.sql'].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

let seeded = 0;

async function seed(store: NeuromeshStore): Promise<string> {
  const id = `msn_report_${++seeded}`;
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro' as ExecutionMode,
      objective: 'deliver a dark login form page',
      outcomes: ['a dark login form page'],
      acceptance_criteria: ['the page is delivered'],
      constraints: [],
      domains: [],
      model_route: 'freepi:particle',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    new Date().toISOString(),
  );
  return id;
}

const CRITERIA = [
  {
    criterion_id: 'c1',
    requirement_id: 'r1',
    priority: 'must',
    verified: false,
    reason: 'no browser evidence was captured for the page',
  },
];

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

async function run(options: { status: 'completed' | 'failed'; verification?: unknown; review?: unknown }) {
  const db = createMemoryDb(migrations);
  const store = new NeuromeshStore(db);
  const missionId = await seed(store);
  const model = { complete: async () => ({ content: CENTRAL, model_id: 'stub', platform: 'test' }) };
  const frames = [
    {
      type: 'run_final',
      run_id: 'run-report',
      data: {
        result: {
          run_id: 'run-report',
          status: options.status,
          replayed: false,
          plan: { objective: 'ship the page', mode: 'single_agent', direct_response: null, tasks: [] },
          task_results: [
            { task_id: 't1', status: options.status === 'completed' ? 'completed' : 'failed', agent_id: 'backend' },
          ],
          events: [],
          mission_state: {
            status: options.status,
            ...('verification' in options ? { verification: options.verification } : {}),
          },
          review:
            'review' in options
              ? options.review
              : { verdict: 'approved', reasons: [], reviewer_invoked: true, review_received: true },
          cli_session_id: 'sess-report',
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
  await runMission({ store, launch, mesh: { db, model: null }, cognitive: { modelFor: () => model } }, missionId, {
    stallMs: 60_000,
  });
  const mission = await store.get(missionId);
  return { mission, report: (mission?.result as { final_report?: Record<string, unknown> } | null)?.final_report };
}

describe('mission final report', () => {
  it('calls work with insufficient evidence unverified, not completed', async () => {
    const { mission, report } = await run({
      status: 'completed',
      verification: { ok: false, plan_valid: true, criteria: CRITERIA, failed_tasks: [] },
      review: { verdict: 'rejected', reasons: ['missing browser evidence'] },
    });
    expect(report).toBeDefined();
    expect(report!.outcome).toBe('unverified');
    expect(mission?.status).toBe('failed');
    const verification = report!.verification as { ok: boolean; checks: { id: string; result: string }[] };
    expect(verification.ok).toBe(false);
    expect(verification.checks.some((check) => check.id === 'c1' && check.result === 'NOT TESTED')).toBe(true);
    expect(report!.reviewer).toEqual({ verdict: 'rejected', reasons: ['missing browser evidence'] });
    expect((report!.unresolved_issues as string[]).join(' ')).toMatch(/insufficient/);
    expect(report!.cli_session_id).toBe('sess-report');
    expect(report!.run_id).toBe('run-report');
    expect(report!.mission_id).toBe(mission?.id);
  });

  it('calls a verified run completed and keeps its checks on record', async () => {
    const { report } = await run({
      status: 'completed',
      verification: {
        ok: true,
        plan_valid: true,
        failed_tasks: [],
        criteria: [{ ...CRITERIA[0], verified: true, reason: 'page read back with type="password"' }],
      },
    });
    expect(report!.outcome).toBe('completed');
    const verification = report!.verification as { ok: boolean; pass: number };
    expect(verification.ok).toBe(true);
    expect(verification.pass).toBeGreaterThan(0);
    expect((report!.deliverables as unknown[]).length).toBe(1);
  });

  it('keeps a genuine execution failure distinct from unverified work', async () => {
    const { report } = await run({
      status: 'failed',
      verification: { ok: false, plan_valid: true, failed_tasks: [{ task_id: 't1', error: 'tool crashed' }] },
    });
    expect(report!.outcome).toBe('failed');
    const verification = report!.verification as { fail: number };
    expect(verification.fail).toBeGreaterThan(0);
  });
});

/**
 * The report refuses to call work verified because the run finished. Each case
 * pins one way the evidence can be absent, refused or malformed, and checks the
 * persisted mission follows the report.
 */
describe('mission final report refuses unproven completion', () => {
  const PASSING = {
    ok: true,
    plan_valid: true,
    failed_tasks: [],
    criteria: [{ ...CRITERIA[0], verified: true, reason: 'page read back with type="password"' }],
  };
  const checksOfReport = (report: Record<string, unknown>) =>
    (report.verification as { checks: VerificationCheck[] }).checks;

  it('does not complete a finished run that carried no verification at all', async () => {
    const { mission, report } = await run({ status: 'completed' });
    expect(report!.outcome).toBe('unverified');
    expect(mission?.status).toBe('failed');
    const verification = report!.verification as { ok: boolean; checks: VerificationCheck[] };
    expect(verification.ok).toBe(false);
    expect(verification.checks.find((check) => check.id === 'verification')).toEqual(
      expect.objectContaining({ result: 'NOT TESTED', required: true }),
    );
    expect((report!.unresolved_issues as string[]).join(' ')).toContain('verification:');
  });

  it('completes only on an explicit successful verification with every mandatory check passing', async () => {
    const { mission, report } = await run({ status: 'completed', verification: PASSING });
    expect(report!.outcome).toBe('completed');
    expect(mission?.status).toBe('completed');
    expect(checksOfReport(report!).every((check) => check.result === 'PASS')).toBe(true);
    const blocking = (report!.unresolved_issues as string[]).filter((issue) => !issue.startsWith('reviewer: '));
    expect(blocking).toEqual([]);
  });

  it('does not complete on a refused verification even when the criteria read as verified', async () => {
    const { mission, report } = await run({ status: 'completed', verification: { ...PASSING, ok: false } });
    expect(report!.outcome).not.toBe('completed');
    expect(mission?.status).toBe('failed');
    expect(checksOfReport(report!).find((check) => check.id === 'verification')?.result).toBe('FAIL');
  });

  it('leaves plan validation NOT TESTED when the run recorded no plan_valid', async () => {
    const { report } = await run({ status: 'completed', verification: { ...PASSING, plan_valid: undefined } });
    expect(checksOfReport(report!).find((check) => check.id === 'plan')).toEqual(
      expect.objectContaining({ result: 'NOT TESTED', required: true }),
    );
    expect(report!.outcome).not.toBe('completed');
    expect((report!.unresolved_issues as string[]).join(' ')).toContain('plan:');
  });

  it('accepts an explicit successful plan validation', async () => {
    const { report } = await run({ status: 'completed', verification: { ...PASSING, plan_valid: true } });
    expect(checksOfReport(report!).find((check) => check.id === 'plan')?.result).toBe('PASS');
    expect(report!.outcome).toBe('completed');
  });

  it('keeps an explicit failed plan validation unresolved', async () => {
    const { mission, report } = await run({ status: 'completed', verification: { ...PASSING, plan_valid: false } });
    expect(checksOfReport(report!).find((check) => check.id === 'plan')?.result).toBe('FAIL');
    expect(report!.outcome).not.toBe('completed');
    expect(mission?.status).toBe('failed');
    expect((report!.unresolved_issues as string[]).join(' ')).toContain('plan:');
  });

  it('does not turn malformed validation data into a pass', async () => {
    const { mission, report } = await run({
      status: 'completed',
      verification: { ok: 'true', plan_valid: 'yes', criteria: 'not-a-list', failed_tasks: { task_id: 't1' } },
    });
    const verification = report!.verification as { ok: boolean; checks: VerificationCheck[] };
    expect(verification.ok).toBe(false);
    expect(report!.outcome).not.toBe('completed');
    expect(mission?.status).toBe('failed');
    const byId = new Map(verification.checks.map((check) => [check.id, check]));
    expect(byId.get('verification')?.result).toBe('NOT TESTED');
    expect(byId.get('plan')?.result).toBe('NOT TESTED');
    expect(byId.get('evidence:criteria')?.result).toBe('NOT TESTED');
    expect(byId.get('evidence:failed_tasks')?.result).toBe('NOT TESTED');
  });

  it('lists every missing mandatory result as an unresolved issue', async () => {
    const { report } = await run({
      status: 'completed',
      verification: {
        ...PASSING,
        missing_required_tasks: ['t2'],
        missing_deliverables: ['client/public/dark-login-form.html'],
        uncovered_must_requirements: ['r2'],
      },
    });
    const unresolved = (report!.unresolved_issues as string[]).join(' ');
    expect(unresolved).toContain('task:t2');
    expect(unresolved).toContain('deliverable:client/public/dark-login-form.html');
    expect(unresolved).toContain('requirement:r2');
    expect(report!.outcome).not.toBe('completed');
  });

  it('reports an optional (could) criterion without letting it gate completion', async () => {
    const { mission, report } = await run({
      status: 'completed',
      verification: {
        ...PASSING,
        criteria: [
          { ...CRITERIA[0], verified: true, reason: 'page read back' },
          { criterion_id: 'c9', requirement_id: 'r9', priority: 'could', verified: false, reason: 'polish not attempted' },
        ],
      },
    });
    expect(report!.outcome).toBe('completed');
    expect(mission?.status).toBe('completed');
    const verification = report!.verification as { checks: VerificationCheck[]; optional_gaps: string[] };
    expect(verification.checks.find((check) => check.id === 'c9')).toEqual(
      expect.objectContaining({ result: 'NOT TESTED', required: false }),
    );
    expect(verification.optional_gaps.join(' ')).toContain('c9:');
    expect((report!.unresolved_issues as string[]).join(' ')).not.toContain('c9:');
  });

  it('never completes on a file write alone', async () => {
    const { mission, report } = await run({ status: 'completed' });
    expect(report!.tool_evidence).toEqual([expect.objectContaining({ task_id: 't1', status: 'completed' })]);
    expect(report!.outcome).toBe('unverified');
    expect(mission?.status).toBe('failed');
  });
});

/**
 * The reviewer is an acceptance condition, not commentary: a verdict that did
 * not come from this mission's own review turn, or that refuses the work, can
 * never sit next to `completed`.
 */
describe('the reviewer verdict gates completion', () => {
  const COMPLETE = {
    ok: true,
    plan_valid: true,
    failed_tasks: [],
    criteria: [{ ...CRITERIA[0], verified: true, reason: 'page read back with type="password"' }],
  };
  const checkOf = (report: Record<string, unknown>) =>
    (report.verification as { checks: VerificationCheck[] }).checks.find((check) => check.id === 'reviewer');

  it('completes a mission whose reviewer approved', async () => {
    const { report } = await run({
      status: 'completed',
      verification: COMPLETE,
      review: { verdict: 'approved', reasons: [], review_received: true },
    });
    expect(checkOf(report!)).toEqual(expect.objectContaining({ result: 'PASS', required: true }));
    expect(report!.outcome).toBe('completed');
  });

  it('refuses completion when the reviewer asked for corrections, keeping its reasons', async () => {
    const { mission, report } = await run({
      status: 'completed',
      verification: COMPLETE,
      review: { verdict: 'needs_correction', reasons: ['the label is not associated with the password field'], review_received: true },
    });
    expect(checkOf(report!)).toEqual(expect.objectContaining({ result: 'FAIL', required: true }));
    expect(report!.outcome).not.toBe('completed');
    expect(mission?.status).toBe('failed');
    const unresolved = (report!.unresolved_issues as string[]).join(' ');
    expect(unresolved).toContain('reviewer:');
    expect(unresolved).toContain('label is not associated');
  });

  it('parks a mission the reviewer handed back to the user', async () => {
    const { report } = await run({
      status: 'completed',
      verification: COMPLETE,
      review: { verdict: 'requires_user_input', reasons: ['needs the real account to sign in'] },
    });
    expect(checkOf(report!)).toEqual(expect.objectContaining({ result: 'BLOCKED' }));
    expect(report!.outcome).toBe('blocked');
  });

  it('keeps an incomplete, malformed or unattributed review unresolved, never approved', async () => {
    for (const review of [
      { verdict: 'incomplete', reasons: ['the review turn timed out'], review_received: false },
      { verdict: 'looks good!', reasons: [] },
      { verdict: 'approved', reasons: [], review_received: false },
      {},
    ]) {
      const { report } = await run({ status: 'completed', verification: COMPLETE, review });
      expect(checkOf(report!)).toEqual(expect.objectContaining({ result: 'NOT TESTED', required: true }));
      expect(report!.outcome).not.toBe('completed');
    }
  });

  it('refuses to complete a task-bearing run that carried no review object', async () => {
    const { mission, report } = await run({ status: 'completed', verification: COMPLETE, review: null });
    expect(checkOf(report!)).toEqual(expect.objectContaining({ result: 'NOT TESTED', required: true }));
    expect((report!.verification as { optional_gaps: string[] }).optional_gaps.join(' ')).not.toContain('reviewer:');
    expect(report!.outcome).not.toBe('completed');
    expect(mission?.status).toBe('failed');
  });
});
