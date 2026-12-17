/**
 * Stage 4 — live-path learning lifecycle in the Worker.
 *
 * Real SQLite behind the Worker's D1-shaped adapter with the real migrations;
 * the Library's own `RewardEngine`, `NeuroplasticityController` and
 * `MemoryFabric` do the work. Nothing here fakes the rules.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'node:sqlite';
import { loadWorkerLearning, recordMissionEpisode, type LessonSourceInput } from '../src/neuromesh/learning-bridge';
import { assessMissionReward } from '../src/neuromesh/learning-lifecycle';

const migrations = ['0009_phase6_memory.sql', '0010_memory_sources.sql', '0011_learning_lifecycle.sql'].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

const NOW = '2026-12-10T00:00:00.000Z';

function d1(db: Database.DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const execute = () => db.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: execute().changes } }),
      all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      _execute: () => ({ success: true, meta: { changes: execute().changes } }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

function freshDb(): { db: D1Database; sqlite: Database.DatabaseSync } {
  const sqlite = new Database.DatabaseSync(':memory:');
  for (const migration of migrations) sqlite.exec(migration);
  return { db: d1(sqlite), sqlite };
}

function sourcesOf(mission: string): LessonSourceInput[] {
  return [
    {
      kind: 'mission-request',
      ref: `mission:${mission}`,
      producer_kind: 'tool',
      producer_id: 'mission-intake',
      mission_id: mission,
      root: `mission:${mission}:request`,
      observed_at: NOW,
    },
    {
      kind: 'task-artifact',
      ref: `task:${mission}:t1`,
      producer_kind: 'agent',
      producer_id: 'backend_engineer',
      model_id: 'freepi:particle',
      mission_id: mission,
      task_id: 't1',
      root: `mission:${mission}:request`,
      observed_at: NOW,
    },
  ];
}

const tasks = [
  { task_id: 't1', status: 'completed' },
  { task_id: 't2', status: 'completed' },
];

describe('NeuroReward from persisted mission evidence', () => {
  it('blocks a reward that only the mission gate attests', async () => {
    const { db, sqlite } = freshDb();
    const result = await assessMissionReward(db, {
      mission_id: 'msn_one',
      mission_domain: 'backend',
      outcome: 'success',
      tasks,
      verification: { ok: true, verifier_id: 'validator:mission-verification', evidence_ids: ['t1', 't2'] },
      reviewer: null,
      failures: [],
      recoveries: 0,
      recorded_at: NOW,
    });
    expect(result.status).toBe('recorded');
    expect(result.learning_status).toBe('blocked');
    expect(result.flags).toContain('insufficient_independence');
    expect(result.proposal.status).toBe('skipped');
    const rows = sqlite.prepare('SELECT reward_id, aggregate FROM learning_rewards').all() as { reward_id: string; aggregate: number | null }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reward_id).toBe('rwd_msn_one');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM learning_adaptations').get()).toEqual({ n: 0 });
  });

  it('accepts two independent evaluator groups and only proposes an adaptation', async () => {
    const { db, sqlite } = freshDb();
    const result = await assessMissionReward(db, {
      mission_id: 'msn_two',
      mission_domain: 'backend',
      outcome: 'success',
      tasks,
      verification: { ok: true, verifier_id: 'validator:mission-verification', evidence_ids: ['t1', 't2'] },
      reviewer: { reviewer_id: 'reviewer:mission-quality', verdict: 'approved', evidence_ids: ['t1', 't2'] },
      failures: [],
      recoveries: 0,
      recorded_at: NOW,
    });
    expect(result.status).toBe('recorded');
    expect(result.learning_status).toBe('usable');
    expect(result.proposal.status).toBe('proposed');
    expect(result.proposal.adaptation_id).toBe('adp_msn_two');
    const adaptations = sqlite
      .prepare('SELECT adaptation_id, revision, state, record_json FROM learning_adaptations')
      .all() as { adaptation_id: string; revision: number; state: string; record_json: string }[];
    expect(adaptations).toHaveLength(1);
    expect(adaptations[0]!.state).toBe('proposed');
    const record = JSON.parse(adaptations[0]!.record_json) as {
      requires_approval: boolean;
      previous_config: { digest: string };
      rollback_config: { digest: string };
      evidence_ids: string[];
    };
    // Reversible, attributable and gated: approval is required before activation,
    // and what to restore plus what justified it are both on the record.
    expect(record.requires_approval).toBe(true);
    expect(record.previous_config.digest).toBe(record.rollback_config.digest);
    expect(record.evidence_ids).toContain('rwd_msn_two');
    // A proposal is not memory: nothing was admitted to the memory store.
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM phase6_memory_records').get()).toEqual({ n: 0 });
  });

  it('refuses to credit an unverified mission with task correctness', async () => {
    const { db } = freshDb();
    const result = await assessMissionReward(db, {
      mission_id: 'msn_unverified',
      mission_domain: 'backend',
      outcome: 'success',
      tasks,
      verification: { ok: false, verifier_id: 'validator:mission-verification', evidence_ids: ['t1'] },
      reviewer: { reviewer_id: 'reviewer:mission-quality', verdict: 'approved', evidence_ids: ['t1'] },
      failures: [],
      recoveries: 0,
      recorded_at: NOW,
    });
    expect(result.status).toBe('recorded');
    // Claimed completion still counts for goal_completion, but correctness,
    // evidence quality and reliability collapse: no inflation reaches the score.
    expect(result.aggregate).not.toBeNull();
    expect(result.aggregate!).toBeLessThan(0.6);
    expect(result.learning_status).toBe('blocked');
  });

  it('records delayed feedback against a baseline', async () => {
    const { db, sqlite } = freshDb();
    // Earlier feedback claimed full reliability; the later, fuller evidence shows
    // one of two tasks failed. The baseline is what the guard compares against.
    const result = await assessMissionReward(db, {
      mission_id: 'msn_delayed',
      mission_domain: 'backend',
      outcome: 'partial',
      tasks: [
        { task_id: 't1', status: 'completed' },
        { task_id: 't2', status: 'failed' },
      ],
      verification: { ok: true, verifier_id: 'validator:mission-verification', evidence_ids: ['t1', 't2'] },
      reviewer: { reviewer_id: 'reviewer:mission-quality', verdict: 'approved', evidence_ids: ['t1', 't2'] },
      failures: ['t2'],
      recoveries: 0,
      delayed: true,
      baseline_dimensions: { reliability: 1 },
      recorded_at: NOW,
    });
    expect(result.status).toBe('recorded');
    const row = sqlite.prepare('SELECT record_json FROM learning_rewards WHERE reward_id = ?').get('rwd_msn_delayed') as { record_json: string };
    const record = JSON.parse(row.record_json) as { flags: string[]; dimensions: Record<string, number> };
    // The guard sees the drop and refuses to learn from it, and the stored value
    // is the evidence, never the baseline claim.
    expect(record.flags).toContain('goodhart');
    expect(record.dimensions.reliability).toBeCloseTo(0.5, 5);
    expect(result.learning_status).toBe('blocked');
  });

  it('does not record a reward without attested evidence', async () => {
    const { db, sqlite } = freshDb();
    const result = await assessMissionReward(db, {
      mission_id: 'msn_empty',
      mission_domain: 'backend',
      outcome: 'failure',
      tasks: [],
      verification: null,
      reviewer: null,
      failures: [],
      recoveries: 0,
      recorded_at: NOW,
    });
    expect(result.status).toBe('unavailable');
    expect(result.reason).toBe('no_attested_evidence');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM learning_rewards').get()).toEqual({ n: 0 });
  });
});

describe('negative experience', () => {
  it('reads a failed mission back as an avoid-list, never as strategy', async () => {
    const { db } = freshDb();
    const captured = await recordMissionEpisode(db, {
      mission_id: 'msn_failed',
      domains: ['backend'],
      outcome: 'failure',
      tasks: [{ task_id: 't1', status: 'failed' }],
      failures: ['t1'],
      recoveries: 1,
      route: 'freepi:particle',
      sources: sourcesOf('msn_failed'),
      recorded_at: NOW,
    });
    expect(captured.status).toBe('recorded');
    const learning = await loadWorkerLearning(db, ['backend'], { mission_id: 'msn_next' });
    expect(learning.lessons).toHaveLength(0);
    expect(learning.failures).toHaveLength(1);
    expect(learning.failures[0]!.failure).toBe(true);
    expect(learning.failures[0]!.mission_id).toBe('msn_failed');
    expect(learning.prompt).toContain('[avoid]');
    expect(learning.prompt).toContain('recorded failures, not validated strategy');
  });

  it('keeps another domain’s failures out of scope', async () => {
    const { db } = freshDb();
    await recordMissionEpisode(db, {
      mission_id: 'msn_frontend',
      domains: ['frontend'],
      outcome: 'failure',
      tasks: [{ task_id: 'f1', status: 'failed' }],
      failures: ['f1'],
      sources: sourcesOf('msn_frontend'),
      recorded_at: NOW,
    });
    const learning = await loadWorkerLearning(db, ['backend'], { mission_id: 'msn_next' });
    expect(learning.failures).toHaveLength(0);
    expect(learning.prompt).toBeNull();
  });

  it('is idempotent under duplicate delivery of the same mission', async () => {
    const { db, sqlite } = freshDb();
    const input = {
      mission_id: 'msn_dup',
      domains: ['backend'],
      outcome: 'failure' as const,
      tasks: [{ task_id: 't1', status: 'failed' }],
      failures: ['t1'],
      sources: sourcesOf('msn_dup'),
      recorded_at: NOW,
    };
    expect((await recordMissionEpisode(db, input)).status).toBe('recorded');
    expect((await recordMissionEpisode(db, input)).status).toBe('duplicate');
    const rows = sqlite.prepare("SELECT COUNT(*) AS n FROM phase6_memory_records WHERE category = 'episodic'").get() as { n: number };
    expect(rows.n).toBe(1);
  });
});
