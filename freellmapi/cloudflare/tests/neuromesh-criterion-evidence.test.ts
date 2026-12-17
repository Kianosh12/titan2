/**
 * Criterion-level evidence and the capability contract.
 *
 * The observed mission verified 28 criteria and stored exactly one evidence row
 * (`criterion=''`, a task row), so the report's per-criterion outcome could not be
 * read back. These cases pin the mapping (attributed criteria only, honest
 * `unsupported`, idempotent writes) and the deterministic classification that
 * keeps a `file://` criterion from spending the repair budget.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evidenceFrom } from '../src/neuromesh/runner';
import { NeuromeshStore } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';
import { unsupportedCapability, unexecutableDemand } from '../src/agent-core/criteria-capability';
import { correctionsUnexecutable } from '../src/agent-core/team-orchestrator';

let database: D1Database;

beforeAll(() => {
  const sql = [
    readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
    readFileSync(fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href), 'utf8'),
  ].join('\n');
  database = createMemoryDb([sql]);
});

const result = {
  task_results: [
    { task_id: 't1', status: 'completed', agent_id: 'frontend_engineer' },
    { task_id: 't2', status: 'failed', agent_id: 'reviewer' },
  ],
  mission_state: {
    verification: {
      criteria: [
        { criterion_id: 'REQ-a.AC-1', requirement_id: 'REQ-a', priority: 'must', verified: true, task_id: 't1', reason: 'artifact inspected over the preview URL' },
        { criterion_id: 'REQ-a.AC-2', requirement_id: 'REQ-a', priority: 'must', verified: false, task_id: 't1', reason: 'no execution evidence' },
        { criterion_id: 'REQ-a.AC-3', requirement_id: 'REQ-a', priority: 'must', verified: false, task_id: 't1', reason: 'unsupported capability: browser tools open http(s) URLs only', unsupported: true },
        { criterion_id: 'REQ-b.AC-1', requirement_id: 'REQ-b', priority: 'must', verified: false, task_id: null, reason: 'mission-level, never a task row' },
      ],
    },
  },
} as never;

describe('criterion-level evidence', () => {
  it('writes one row per task and one per attributed criterion, never a fabricated task id', () => {
    const rows = evidenceFrom(result);
    const taskRows = rows.filter((row) => row.criterion === undefined);
    const criterionRows = rows.filter((row) => row.criterion !== undefined);
    expect(taskRows.map((row) => row.task_id)).toEqual(['t1', 't2']);
    expect(criterionRows.map((row) => `${row.task_id}:${row.criterion}:${row.status}`)).toEqual([
      't1:REQ-a.AC-1:verified',
      't1:REQ-a.AC-2:unverified',
      't1:REQ-a.AC-3:unsupported',
    ]);
    expect(criterionRows.some((row) => row.criterion === 'REQ-b.AC-1')).toBe(false);
    expect(criterionRows.find((row) => row.criterion === 'REQ-a.AC-3')?.detail).toMatch(/unsupported capability/);
  });

  it('persists them idempotently and reads the same summary back', async () => {
    const store = new NeuromeshStore(database);
    const now = new Date().toISOString();
    await store.create(
      {
        id: 'msn_evidence_test',
        idempotency_key: null,
        mode: 'pro',
        objective: 'o',
        outcomes: [],
        acceptance_criteria: ['the file exists'],
        constraints: [],
        domains: [],
        model_route: 'freepi:particle',
        execution: {},
        model_assignments: {},
        max_parallel: null,
      } as never,
      now,
    );
    const rows = evidenceFrom(result);
    await store.recordEvidence('msn_evidence_test', rows, now);
    await store.recordEvidence('msn_evidence_test', rows, now);
    const stored = await store.evidence('msn_evidence_test');
    expect(stored).toHaveLength(rows.length);
    expect(stored.filter((row) => row.criterion === 'REQ-a.AC-1').map((row) => row.status)).toEqual(['verified']);
    expect(stored.filter((row) => row.criterion === 'REQ-a.AC-3').map((row) => row.status)).toEqual(['unsupported']);
  });
});

describe('capability mismatch is deterministic and never a repair target', () => {
  it('classifies a local file URL as unsupported and names the supported alternative', () => {
    const hit = unsupportedCapability('the artifact opens with file:///tmp/login.html without network errors');
    expect(hit?.capability).toBe('local file URL');
    expect(hit?.reason).toMatch(/dev_server_start/);
  });

  it('leaves a supported criterion alone', () => {
    expect(unsupportedCapability('the page opens at the dev server URL and shows the Persian error')).toBeNull();
  });

  it('treats a demand that asks for an unavailable scheme as unexecutable', () => {
    expect(unexecutableDemand('re-run the browser check against file:///tmp/login.html')).not.toBeNull();
    expect(unexecutableDemand('fix the email input type')).toBeNull();
  });

  it('skips the correction cycle when every requested correction is unexecutable', () => {
    expect(
      correctionsUnexecutable({
        verdict: 'needs_correction',
        reasons: [],
        corrections: [{ task_id: 't1', feedback: 'open file:///tmp/login.html in the browser tool' }],
      } as never),
    ).toBe(true);
    expect(
      correctionsUnexecutable({
        verdict: 'needs_correction',
        reasons: [],
        corrections: [
          { task_id: 't1', feedback: 'open file:///tmp/login.html in the browser tool' },
          { task_id: 't1', feedback: 'add the missing password label' },
        ],
      } as never),
    ).toBe(false);
    expect(correctionsUnexecutable(null)).toBe(false);
  });
});
