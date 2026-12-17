/**
 * Agent Pro budget — durable ledger, resume seeding, exhaustion classes and the
 * mission budget route.
 *
 * Storage is the real migration SQL behind the in-memory D1 fixture, the engine
 * store is the production `MissionStore`, the host store is the production
 * `NeuromeshStore`, and the route is the production `handleNeuromesh`.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AGENT_PRO_BUDGET,
  BudgetAccounting,
  budgetStopOf,
  classifyStop,
  emptyUsage,
  isTransportFailure,
  resolveRunBudget,
  sanitizeBudgetPatch,
  sanitizeUsage,
  type BudgetUsage,
} from '../src/agent-core/budget';
import { MissionStore } from '../src/agent-core/mission-store';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const HERE = dirname(fileURLToPath(import.meta.url));
const migrations = ['0001_missions.sql', '0002_mission_recovery.sql', '0008_neuromesh.sql', '0017_mission_budget_ledger.sql', '0018_mission_execution_lease.sql'].map(
  (name) => readFileSync(resolve(HERE, '../d1/migrations', name), 'utf8'),
);

const NOW = '2026-12-12T00:00:00.000Z';

function usage(over: Partial<BudgetUsage> = {}): BudgetUsage {
  return { ...emptyUsage(), ...over };
}

function deps(): NeuromeshDeps {
  return {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: false },
    launch: async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    waitUntil: () => {},
    now: () => NOW,
  };
}

async function seedMission(db: D1Database, id = 'msn_budget_1') {
  const store = new NeuromeshStore(db);
  await store.create(
    {
      id,
      idempotency_key: null,
      mode: 'pro',
      objective: 'Budget fixture mission',
      outcomes: [],
      acceptance_criteria: [],
      constraints: [],
      domains: ['backend'],
      model_route: 'auto',
      execution: { default_analysis_level: 'balanced' },
      model_assignments: {},
      max_parallel: null,
    },
    NOW,
  );
  await store.setStatus(id, 'running', { runner_run_id: 'run-budget-1' }, NOW);
  const engine = new MissionStore(db);
  await engine.startMission({
    mission_id: 'eng_budget_1',
    run_id: 'run-budget-1',
    objective: 'Budget fixture mission',
    lifecycle_status: 'running',
    legacy_status: 'running',
  });
  return { store, engine };
}

function budgetCall(db: D1Database, mission: string, init?: RequestInit): Promise<Response> {
  return handleNeuromesh(
    new Request(`https://worker.test/v1/neuromesh/missions/${mission}/budget`, init),
    db,
    deps(),
  );
}

describe('aggressive default profile', () => {
  it('keeps the Agent Pro ceilings and invents no time or count cutoff', () => {
    expect(AGENT_PRO_BUDGET.max_model_calls).toBe(2000);
    expect(AGENT_PRO_BUDGET.max_total_tokens).toBe(20_000_000);
    expect(AGENT_PRO_BUDGET.max_transport_failures).toBe(100);
    expect(AGENT_PRO_BUDGET.max_retries_per_task).toBe(5);
    // No duration, task-count or wall-clock key exists on the profile at all.
    const keys = Object.keys(AGENT_PRO_BUDGET).filter((k) => /duration|deadline|minutes|hours|max_tasks/i.test(k));
    expect(keys).toEqual([]);
  });

  it('never shrinks an explicit request to the profile default', () => {
    const { budget } = resolveRunBudget(
      { max_model_calls: 5000, max_total_tokens: 50_000_000 },
      AGENT_PRO_BUDGET,
    );
    expect(budget.max_model_calls).toBe(5000);
    expect(budget.max_total_tokens).toBe(50_000_000);
    expect(budget.max_retries_per_task).toBe(AGENT_PRO_BUDGET.max_retries_per_task);
  });

  it('honours an explicit zero retry instead of restoring the profile value', () => {
    const { budget, clamps } = resolveRunBudget({ max_retries_per_task: 0 }, AGENT_PRO_BUDGET);
    expect(budget.max_retries_per_task).toBe(0);
    expect(clamps).toEqual([]);
  });

  it('drops unknown fields instead of smuggling them into a budget', () => {
    const patch = sanitizeBudgetPatch({ max_model_calls: 10, max_mission_duration: 999, nonsense: 3 });
    expect(patch).toEqual({ max_model_calls: 10 });
  });
});

describe('durable ledger', () => {
  it('survives a restart and only ever raises a counter', async () => {
    const db = createMemoryDb(migrations);
    const { engine } = await seedMission(db);
    await engine.saveBudgetLedger('eng_budget_1', usage({ confirmed_invocations: 12, prompt_tokens: 9000, transport_failures: 2 }), AGENT_PRO_BUDGET);
    // A replayed checkpoint from a previous segment (lower numbers) must not reset.
    await engine.saveBudgetLedger('eng_budget_1', usage({ confirmed_invocations: 3, prompt_tokens: 1000 }), AGENT_PRO_BUDGET);
    const ledger = await engine.getBudgetLedger('eng_budget_1');
    expect(ledger?.consumed.confirmed_invocations).toBe(12);
    expect(ledger?.consumed.prompt_tokens).toBe(9000);
    expect(ledger?.consumed.transport_failures).toBe(2);
  });

  it('does not double count the same checkpoint written twice', async () => {
    const db = createMemoryDb(migrations);
    const { engine } = await seedMission(db);
    const spent = usage({ confirmed_invocations: 7, completion_tokens: 500 });
    await engine.saveBudgetLedger('eng_budget_1', spent, AGENT_PRO_BUDGET);
    await engine.saveBudgetLedger('eng_budget_1', spent, AGENT_PRO_BUDGET);
    const ledger = await engine.getBudgetLedger('eng_budget_1');
    expect(ledger?.consumed.confirmed_invocations).toBe(7);
    expect(ledger?.consumed.completion_tokens).toBe(500);
  });
});

describe('resume seeding', () => {
  it('adopts the stored spend instead of minting a fresh pool', () => {
    const stored = usage({ confirmed_invocations: 400, prompt_tokens: 3_000_000 });
    const accounting = new BudgetAccounting(stored);
    expect(accounting.usage.confirmed_invocations).toBe(400);
    // A later merge of a smaller snapshot can only raise.
    accounting.adopt(stored);
    accounting.adopt(usage({ confirmed_invocations: 1 }));
    expect(accounting.usage.confirmed_invocations).toBe(400);
    expect(accounting.usage.prompt_tokens).toBe(3_000_000);
  });

  it('marks missing usage as unknown rather than zero-cost', () => {
    const merged = sanitizeUsage({ attempted_calls: 2, prompt_tokens: null, missing_usage_records: 1 });
    expect(merged).not.toBeNull();
    expect(merged?.prompt_tokens).toBe(0);
    expect(merged?.attempted_calls).toBe(2);
    expect(merged?.missing_usage_records).toBe(1);
  });
});

describe('exhaustion classes', () => {
  it('names the exhausted limit and reports what was spent', () => {
    const budget = { ...AGENT_PRO_BUDGET, max_model_calls: 2 };
    const stop = budgetStopOf(usage({ confirmed_invocations: 2 }), budget);
    expect(stop).toMatchObject({ limit: 'max_model_calls', configured: 2, consumed: 2, remaining: 0 });
    expect(budgetStopOf(usage({ confirmed_invocations: 1 }), budget)).toBeNull();
  });

  it('separates internal exhaustion from transport and provider quota', () => {
    const stop = budgetStopOf(usage({ confirmed_invocations: 2 }), { ...AGENT_PRO_BUDGET, max_model_calls: 2 });
    expect(classifyStop({ budgetStop: stop })).toBe('budget_exhausted');
    expect(classifyStop({ budgetStop: null, kind: 'provider_error', message: '429 quota exhausted' })).toBe('provider_quota');
    expect(classifyStop({ budgetStop: null, kind: 'task_timeout', message: 'timed out' })).toBe('transport_outage');
    expect(classifyStop({ budgetStop: null, kind: 'task_failed', message: 'reviewer rejected the artifact' })).toBeNull();
  });

  it('does not read an ordinary task failure as a transport outage', () => {
    expect(isTransportFailure('task_failed', 'verification failed: missing evidence')).toBe(false);
    expect(isTransportFailure('provider_error', 'bridge_offline')).toBe(true);
  });
});

describe('mission budget route', () => {
  it('is routed (not a 404) and reports configured, consumed and remaining', async () => {
    const db = createMemoryDb(migrations);
    const { engine } = await seedMission(db);
    await engine.saveBudgetLedger('eng_budget_1', usage({ confirmed_invocations: 5, prompt_tokens: 1000 }), AGENT_PRO_BUDGET);

    const response = await budgetCall(db, 'msn_budget_1');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body.object).toBe('neuromesh.budget');
    expect(body.consumed.confirmed_invocations).toBe(5);
    expect(body.configured.max_model_calls).toBe(2000);
    expect(body.remaining.max_model_calls).toBe(1995);
    expect(body.stop).toBeNull();
  });

  it('raises a ceiling, keeps what was spent, and refuses a value below it', async () => {
    const db = createMemoryDb(migrations);
    const { engine } = await seedMission(db);
    await engine.saveBudgetLedger('eng_budget_1', usage({ confirmed_invocations: 500 }), AGENT_PRO_BUDGET);

    const refused = await budgetCall(db, 'msn_budget_1', {
      method: 'POST',
      body: JSON.stringify({ max_model_calls: 100 }),
    });
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as any).error.code).toBe('budget_below_consumed');

    const raised = await budgetCall(db, 'msn_budget_1', {
      method: 'POST',
      body: JSON.stringify({ max_model_calls: 4000, reason: 'multi-hour mission' }),
    });
    expect(raised.status).toBe(200);
    const body = (await raised.json()) as Record<string, any>;
    expect(body.configured.max_model_calls).toBe(4000);
    expect(body.consumed.confirmed_invocations).toBe(500);

    const ledger = await engine.getBudgetLedger('eng_budget_1');
    expect(ledger?.consumed.confirmed_invocations).toBe(500);
  });

  it('rejects an empty patch and a terminal mission', async () => {
    const db = createMemoryDb(migrations);
    const { store } = await seedMission(db);
    const empty = await budgetCall(db, 'msn_budget_1', { method: 'POST', body: '{}' });
    expect(empty.status).toBe(400);

    await store.setStatus('msn_budget_1', 'completed', {}, NOW);
    const terminal = await budgetCall(db, 'msn_budget_1', {
      method: 'POST',
      body: JSON.stringify({ max_model_calls: 9000 }),
    });
    expect(terminal.status).toBe(409);
    expect(((await terminal.json()) as any).error.code).toBe('mission_terminal');
    // Reading a finished mission still works.
    expect((await budgetCall(db, 'msn_budget_1')).status).toBe(200);
  });
});
