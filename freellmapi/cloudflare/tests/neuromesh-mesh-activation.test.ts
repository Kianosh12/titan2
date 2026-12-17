/**
 * Agent Pro — mesh activation accounting on the real mission path.
 *
 * The dark-login-form mission published `mesh.degraded: no_team_brain_activated`
 * after a run in which the central brain had read the mission and named no team.
 * The runner counted the central cycle as an activated brain, and a mission with
 * no team cycle emitted no mesh event at all, so the log could not say which of
 * the two it was. Both are pinned here on `runMission` itself.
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

const CENTRAL_ONLY = JSON.stringify({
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
  team_activations: [],
  rationale: 'a single artifact; no team owns a distinct slice of it',
});

const WITH_TEAM = JSON.stringify({
  ...(JSON.parse(CENTRAL_ONLY) as Record<string, unknown>),
  team_activations: [{ team: 'backend', focus: 'build the page' }],
});

let seeded = 0;

async function seedMission(store: NeuromeshStore): Promise<string> {
  const id = `msn_mesh_${++seeded}`;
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

function launch(): TeamRunLauncher {
  return async () =>
    new Response(
      `data: ${JSON.stringify({ type: 'run_failed', data: { reason: 'upstream model channel returned 502' } })}\n\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
}

async function missionEvents(reply: string) {
  const db = createMemoryDb(migrations);
  const store = new NeuromeshStore(db);
  const missionId = await seedMission(store);
  const model = { complete: async () => ({ content: reply, model_id: 'stub', platform: 'test' }) };
  await runMission({ store, launch: launch(), mesh: { db, model: null }, cognitive: { modelFor: () => model } }, missionId, {
    stallMs: 60_000,
  });
  const events = await store.events(missionId, 0, 400);
  return events;
}

describe('mesh activation accounting', () => {
  it('names the central brain, not a team brain, and says why the mesh did not run', async () => {
    const events = await missionEvents(CENTRAL_ONLY);
    const mesh = events.find((event) => event.kind === 'mesh.degraded');
    expect(mesh).toBeDefined();
    const payload = mesh!.payload as {
      applied: boolean;
      reason: string;
      activated_brains: number;
      central_brain_only: boolean;
      central_cycle_status: string | null;
    };
    expect(payload.applied).toBe(false);
    expect(payload.activated_brains).toBe(0);
    expect(payload.central_brain_only).toBe(true);
    expect(payload.reason).toMatch(/^no_team_brain_activated:central_cycle_/);
    expect(payload.central_cycle_status).not.toBeNull();
  });

  it('counts only team cycles as activated brains when a team does take part', async () => {
    const events = await missionEvents(WITH_TEAM);
    const mesh = events.find((event) => event.kind === 'mesh.completed' || event.kind === 'mesh.degraded');
    expect(mesh).toBeDefined();
    const payload = mesh!.payload as {
      applied?: boolean;
      team_collaboration?: boolean;
      central_brain_only?: boolean;
      activated_brains?: number;
      nodes?: string[];
    };
    expect(payload.applied).toBe(true);
    expect(payload.team_collaboration).toBe(true);
    expect(payload.central_brain_only).toBe(false);
    expect(payload.activated_brains).toBe(1);
    // The central brain coordinates; it is not a participant. The count is the
    // team nodes on the mesh, never the central cycle.
    const teamNodes = (payload.nodes ?? []).filter((node) => node !== 'brn_central');
    expect(payload.activated_brains).toBe(teamNodes.length);
    expect(teamNodes.length).toBe(1);
  });

  it('keeps the cause of a failed central cycle instead of only its status word', async () => {
    const db = createMemoryDb(migrations);
    const store = new NeuromeshStore(db);
    const missionId = await seedMission(store);
    const model = {
      complete: async () => {
        throw new Error('upstream model channel returned 502');
      },
    };
    await runMission({ store, launch: launch(), mesh: { db, model: null }, cognitive: { modelFor: () => model } }, missionId, {
      stallMs: 60_000,
    });
    const events = await store.events(missionId, 0, 400);
    const cycleFailed = events.find((event) => event.kind === 'cognition.cycle.failed');
    expect(cycleFailed).toBeDefined();
    expect((cycleFailed!.payload as { error: string }).error).toContain('502');
    const mesh = events.find((event) => event.kind === 'mesh.degraded');
    expect(mesh).toBeDefined();
    const payload = mesh!.payload as {
      reason: string;
      central_cycle_status: string | null;
      central_cycle_error: string | null;
    };
    expect(payload.central_cycle_status).toBe('failed');
    expect(payload.reason).toBe('no_team_brain_activated:central_cycle_failed');
    // The degradation names its cause, so it is traceable rather than a status.
    expect(payload.central_cycle_error).toContain('502');
    const mission = await store.get(missionId);
    const report = (mission?.result as { final_report?: { activation?: { central_cycle_status?: string | null; central_cycle_error?: string | null } } } | null)
      ?.final_report;
    expect(report?.activation?.central_cycle_status).toBe('failed');
    expect(report?.activation?.central_cycle_error).toContain('502');
  });
});
