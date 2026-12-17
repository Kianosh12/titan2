/**
 * Seam repair — Brief / Verification / Review producer → consumer → persistence.
 *
 * The producer payloads below are the exact shapes the real emitters build:
 * `brief_created` from `team-orchestrator.ts`, `verification_completed` from
 * `mission-supervisor.ts`, `review_completed` from `team-orchestrator.ts`. The
 * adapter under test (`engine-events.ts`) is the same one `runner.ts` calls, and
 * persistence goes through the production store on real SQLite (0008 schema).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  briefFromEngineEvent,
  reviewFromEngineEvent,
  verificationFromEngineEvent,
} from '../src/neuromesh/engine-events';
import { NeuromeshStore } from '../src/neuromesh/store';

const migration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href),
  'utf8',
);

function d1(db: Database.Database): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const execute = () => db.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
      all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      _execute: () => ({ success: true, meta: { changes: execute().changes } }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((s) => s._execute()),
  } as unknown as D1Database;
}

function freshStore(): { store: NeuromeshStore; sqlite: Database.Database } {
  const sqlite = new Database(':memory:');
  sqlite.exec(migration);
  return { store: new NeuromeshStore(d1(sqlite)), sqlite };
}

async function seedMission(store: NeuromeshStore, id: string): Promise<void> {
  await store.create({
    id,
    idempotency_key: null,
    mode: 'pro',
    objective: 'seam repair probe',
    outcomes: [],
    acceptance_criteria: [],
    constraints: [],
    domains: [],
    model_route: 'freepi:particle',
    execution: {},
    model_assignments: {},
    max_parallel: null,
  }, new Date().toISOString());
}

// Producer shapes, copied from the emitting code paths.

const briefEvent = (missionId: string) => ({
  type: 'brief_created',
  data: {
    mission_id: missionId,
    goal: 'Ship a responsive landing page',
    expected_outcomes: ['responsive page', 'deployed preview'],
    constraints: ['FreePi models only'],
    non_goals: ['no backend work'],
    assumptions: ['preview port reachable'],
    open_questions: [],
  },
});

const missionVerificationEvent = () => ({
  type: 'verification_completed',
  data: {
    ok: false,
    mission_id: 'msn_v',
    plan_valid: true,
    required_task_ids: ['t1', 't2'],
    optional_task_ids: [],
    verified_criteria: [{ id: 'c1', evidence: 'executed' }],
    unverified_criteria: [{ id: 'c2', status: 'pending' }],
    failed_tasks: ['t2'],
    missing_deliverables: ['t2: build output'],
    review_verdict: 'changes_requested',
    reasons: ['acceptance criterion c2 unverified'],
  },
});

const taskVerificationEvent = () => ({
  type: 'verification_completed',
  data: { task_id: 't1', status: 'verified', evidence: { ok: true, checks: 3 } },
});

const reviewEvent = () => ({
  type: 'review_completed',
  data: { verdict: 'changes_requested', reasons: ['missing tests'], corrections: ['add regression test'] },
});

describe('Brief producer → consumer → persistence', () => {
  it('carries the real contract fields and stores the brief on the mission row', async () => {
    const { store } = freshStore();
    await seedMission(store, 'msn_brief');
    const payload = briefFromEngineEvent(briefEvent('msn_brief').data);

    expect(payload.mission_id).toBe('msn_brief');
    expect(payload.goal).toBe('Ship a responsive landing page');
    expect(payload.expected_outcomes).toEqual(['responsive page', 'deployed preview']);
    expect(payload.constraints).toEqual(['FreePi models only']);
    expect(payload.non_goals).toEqual(['no backend work']);
    // An absent producer field stays unknown, never a fabricated null.
    expect(payload.assumptions).toEqual(['preview port reachable']);
    expect('gate' in payload).toBe(false);

    await store.appendEvent('msn_brief', 'brief.created', payload, new Date().toISOString());
    await store.setStatus('msn_brief', 'running', { brief: payload });
    const record = await store.get('msn_brief');
    expect(record?.brief).toEqual(payload);

    const events = await store.events('msn_brief', 0, 10);
    expect(events[0]?.kind).toBe('brief.created');
    expect(events[0]?.payload).toEqual(payload);
  });

  it('keeps a missing mission_id as explicit null and unknown fields undefined', () => {
    const payload = briefFromEngineEvent({ goal: 'just a goal' });
    expect(payload.mission_id).toBeNull();
    expect(payload.goal).toBe('just a goal');
    expect(payload.expected_outcomes).toBeUndefined();
    expect(payload.constraints).toBeUndefined();
  });
});

describe('Verification producer → consumer → persistence', () => {
  it('preserves ok, reasons, verified criteria and failed tasks at mission level', () => {
    const payload = verificationFromEngineEvent(missionVerificationEvent().data);
    expect(payload.level).toBe('mission');
    expect(payload.task_id).toBeNull();
    expect(payload.ok).toBe(false);
    expect(payload.status).toBe('failed');
    expect(payload.reasons).toEqual(['acceptance criterion c2 unverified']);
    expect(payload.verified_criteria).toEqual([{ id: 'c1', evidence: 'executed' }]);
    expect(payload.unverified_criteria).toEqual([{ id: 'c2', status: 'pending' }]);
    expect(payload.failed_tasks).toEqual(['t2']);
    expect(payload.missing_deliverables).toEqual(['t2: build output']);
    expect(payload.review_verdict).toBe('changes_requested');
    expect(payload.evidence).toBeUndefined();
  });

  it('maps a task-level frame to the task evidence row the store records', async () => {
    const { store } = freshStore();
    await seedMission(store, 'msn_vtask');
    const payload = verificationFromEngineEvent(taskVerificationEvent().data);
    expect(payload.level).toBe('task');
    expect(payload.task_id).toBe('t1');
    expect(payload.status).toBe('passed');
    expect(payload.evidence).toEqual({ ok: true, checks: 3 });

    await store.recordEvidence(
      'msn_vtask',
      [{ task_id: payload.task_id as string, status: payload.status, detail: JSON.stringify(payload.evidence ?? {}) }],
      new Date().toISOString(),
    );
    const rows = await store.evidence('msn_vtask');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.task_id).toBe('t1');
    expect(rows[0]?.status).toBe('passed');
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toEqual({ ok: true, checks: 3 });
  });

  it('marks unknown verification state when ok is absent instead of guessing', () => {
    const payload = verificationFromEngineEvent({ task_id: 't9' });
    expect(payload.ok).toBeNull();
    expect(payload.status).toBe('unknown');
    expect(payload.reasons).toBeUndefined();
  });
});

describe('Review producer → consumer → persistence', () => {
  it('carries verdict, reasons and corrections and stores them on the mission row', async () => {
    const { store } = freshStore();
    await seedMission(store, 'msn_review');
    const payload = reviewFromEngineEvent(reviewEvent().data);
    expect(payload.verdict).toBe('changes_requested');
    expect(payload.reasons).toEqual(['missing tests']);
    expect(payload.corrections).toEqual(['add regression test']);
    expect('gate' in payload).toBe(false);

    await store.setStatus('msn_review', 'completed', { review: payload });
    const record = await store.get('msn_review');
    expect(record?.review).toEqual(payload);
  });

  it('keeps gate only when the producer actually sent it', () => {
    expect('gate' in reviewFromEngineEvent(reviewEvent().data)).toBe(false);
    expect(reviewFromEngineEvent({ verdict: 'approved', gate: { blocked: false } }).gate).toEqual({ blocked: false });
  });
});
