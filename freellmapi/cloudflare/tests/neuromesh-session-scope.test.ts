/**
 * Agent Pro — every mission turn runs in that mission's own CLI conversation.
 *
 * Measured live: two concurrent missions' cognition turns both landed in the
 * shared legacy pane (`fpe2e`) because the cognition and mesh model factories
 * were asked without a session scope. The team planner already ran scoped; the
 * central brain and the Stage 2 mesh nodes did not. Both calls now carry the
 * mission key, pinned here at the call site.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMission, type TeamRunLauncher } from '../src/neuromesh/runner';
import { NeuromeshStore, type ExecutionMode } from '../src/neuromesh/store';
import { createMemoryDb } from './helpers/d1-memory';

const migrations = ['0008_neuromesh.sql', '0012_stage5_evolution.sql', '0017_mission_budget_ledger.sql', '0018_mission_execution_lease.sql'].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

const WITH_TEAM = JSON.stringify({
  intent: 'deliver a dark login form',
  facts: ['the mission wants one page'],
  unknowns: [],
  concepts: ['login form'],
  conflicts: [],
  hypotheses: [{ statement: 'one static page is enough', assumptions: [], uncertainty: 0.2 }],
  steps: [
    { action: 'write the page', expected_outcome: 'the page exists', verification: 'the file is read back' },
  ],
  risks: [],
  team_activations: [{ team: 'backend', focus: 'build the page' }],
  rationale: 'the backend team owns the page',
});

let seeded = 0;

async function seedMission(db: ReturnType<typeof createMemoryDb>): Promise<{ store: NeuromeshStore; id: string }> {
  const store = new NeuromeshStore(db);
  const id = `msn_scope_${++seeded}`;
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
      model_route: 'freepi:deepseek-v4.1-flash',
      execution: {},
      model_assignments: {},
      max_parallel: null,
    },
    new Date().toISOString(),
  );
  return { store, id };
}

function launch(): TeamRunLauncher {
  return async () =>
    Response.json({
      run_id: 'run-scope',
      status: 'completed',
      replayed: false,
      tasks: [{ task_id: 't1', status: 'completed' }],
      events: [],
      mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
      usage: null,
    });
}

describe('mission CLI session scope', () => {
  it('asks for the cognition model with the mission key', async () => {
    const db = createMemoryDb(migrations);
    const { store, id } = await seedMission(db);
    const seen: (string | null | undefined)[] = [];
    const model = { complete: async () => ({ content: WITH_TEAM, model_id: 'stub', platform: 'test' }) };

    await runMission(
      {
        store,
        launch: launch(),
        mesh: { db, model: null },
        cognitive: {
          modelFor: (route, session) => {
            expect(route).toBe('freepi:deepseek-v4.1-flash');
            seen.push(session?.key);
            return model;
          },
        },
      },
      id,
      { stallMs: 60_000 },
    );

    expect(seen).toEqual([`mission:${id}`]);
  });

  it('runs every mesh node turn in the mission conversation', async () => {
    const db = createMemoryDb(migrations);
    const { store, id } = await seedMission(db);
    const seen: (string | null | undefined)[] = [];
    const model = { complete: async () => ({ content: WITH_TEAM, model_id: 'stub', platform: 'test' }) };

    await runMission(
      {
        store,
        launch: launch(),
        mesh: {
          db,
          model: async (request) => {
            seen.push(request.session?.key);
            return {
              status: 'ok',
              text: 'finding',
              requested_model: 'freepi:glm-5.3-flash',
              actual_model: 'glm-5.3-flash',
              platform: 'freepi-cli',
              latency_ms: 1,
              error: null,
            };
          },
        },
        cognitive: { modelFor: () => model },
      },
      id,
      { stallMs: 60_000 },
    );

    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([`mission:${id}`]));
  });
});
