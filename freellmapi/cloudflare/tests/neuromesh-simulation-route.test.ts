/**
 * Stage 5 P3 — simulation through the real HTTP handler on a real D1 fixture.
 *
 * The run is derived from a proposal P2 actually produced, the candidate is a
 * real organization document, and every route is exercised end to end: start,
 * list, view, validate, and the refusal paths. The active organization is read
 * before and after to prove the simulation never wrote it.
 */
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { TEAMS } from '../../../neuromesh/src/engineering-org/teams.js';

const CLOCK = '2026-12-10T22:55:00.000Z';

function migration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
}

function d1(sqlite: DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => sqlite.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ meta: { changes: sqlite.prepare(positional).run(...(params as never[])).changes } }),
      all: async () => ({ results: sqlite.prepare(positional).all(...(params as never[])) }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async () => [],
  } as unknown as D1Database;
}

interface Harness {
  db: D1Database;
  sqlite: DatabaseSync;
  deps: NeuromeshDeps;
}

function harness(options: { withSimulation?: boolean } = {}): Harness {
  const sqlite = new DatabaseSync(':memory:');
  const files = ['0001_missions.sql', '0002_mission_recovery.sql', '0008_neuromesh.sql', '0012_stage5_evolution.sql', '0013_stage5_evolution_plane.sql'];
  if (options.withSimulation !== false) files.push('0014_stage5_simulation.sql');
  for (const name of files) sqlite.exec(migration(name));
  let tick = 0;
  const deps: NeuromeshDeps = {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch: (async () => new Response('')) as never,
    waitUntil: () => undefined,
    now: () => new Date(Date.parse(CLOCK) + tick++ * 1000).toISOString(),
  };
  return { db: d1(sqlite), sqlite, deps };
}

function seedFailure(sqlite: DatabaseSync, missionId: string, taskId: string): void {
  sqlite.prepare(`INSERT INTO missions (mission_id, objective, status, created_at, updated_at)
    VALUES (?, 'objective', 'failed', ?, ?)`).run(missionId, CLOCK, CLOCK);
  sqlite.prepare(`INSERT INTO mission_task_state (mission_id, plan_version, task_id, agent_id, status, attempts, tools_used)
    VALUES (?, 1, ?, 'backend.api', 'completed', 2, '["cap.backend"]')`).run(missionId, taskId);
  sqlite.prepare(`INSERT INTO mission_attempts (mission_id, plan_version, task_id, attempt_no, agent_id, status, duration_ms, started_at, finished_at)
    VALUES (?, 1, ?, 1, 'backend.api', 'completed', 900, ?, ?)`).run(missionId, taskId, CLOCK, CLOCK);
  sqlite.prepare(`INSERT INTO mission_evidence (mission_id, plan_version, criterion_id, task_id, kind, tool_id, detail, created_at)
    VALUES (?, 1, ?, ?, 'review', 'cap.backend', '{}', ?)`).run(missionId, `crit_${taskId}`, taskId, CLOCK);
}

async function call(h: Harness, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const request = new Request(`http://worker.test${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleNeuromesh(request, h.db, h.deps);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

/** A real, evaluated proposal produced by the accepted P2 routes. */
async function evaluatedProposal(h: Harness): Promise<string> {
  seedFailure(h.sqlite, 'msn_sim_one', 'tsk_1');
  seedFailure(h.sqlite, 'msn_sim_two', 'tsk_2');
  const diagnosed = await call(h, 'POST', '/v1/neuromesh/evolution/diagnose', {});
  const diagnoses = diagnosed.json.diagnoses as { diagnosis_id: string; status: string }[];
  const confirmed = diagnoses.find((diagnosis) => diagnosis.status === 'confirmed')!;
  const proposed = await call(h, 'POST', '/v1/neuromesh/evolution/proposals', { diagnosis_id: confirmed.diagnosis_id });
  const proposals = proposed.json.proposals as { proposal_id: string; state: string }[];
  const target = proposals.find((proposal) => proposal.state === 'proposed' || proposal.state === 'evaluated');
  expect(target).toBeDefined();
  return target!.proposal_id;
}

function organizationPayload(): { units: { unit_id: string; teams: Record<string, unknown>[] }[] } {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: TEAMS.map((team) => ({ domain: team.domain, title: team.name, enabled: true, route: 'freepi:particle', analysis_level: null })),
      },
    ],
  };
}

function withoutTeam(payload: { units: { unit_id: string; teams: Record<string, unknown>[] }[] }, domain: string) {
  return {
    units: payload.units.map((unit) => ({
      ...unit,
      teams: unit.teams.map((team) => (team.domain === domain ? { ...team, enabled: false } : team)),
    })),
  };
}

describe('simulation routes', () => {
  it('answers 503 without leaking a D1 error when migration 0014 is absent', async () => {
    const h = harness({ withSimulation: false });
    const proposalId = await evaluatedProposal(h);
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {});
    expect(started.status).toBe(503);
    expect((started.json.error as { code: string }).code).toBe('migration_not_applied');
    const listed = await call(h, 'GET', '/v1/neuromesh/evolution/simulations');
    expect(listed.status).toBe(503);
    expect(JSON.stringify(listed.json)).not.toMatch(/SQLITE|sqlite|no such table/i);
  });

  it('simulates a real P2 proposal, reports the regression and leaves the active organization untouched', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const before = await call(h, 'GET', '/v1/neuromesh/organization');
    const parent = organizationPayload();
    const candidate = withoutTeam(parent, 'quality-engineering');
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {
      candidate: { payload: candidate },
      seed: 4242,
    });
    expect(started.status).toBe(201);
    const run = started.json.run as { run_id: string; status: string; scenario_set_digest: string; results: Record<string, number> };
    expect(run.status).toBe('completed');
    expect(run.scenario_set_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(run.results.trials).toBeGreaterThan(2);

    const comparison = started.json.comparison as { regressions: string[]; dimensions: { dimension: string; verdict: string }[] };
    expect(comparison.regressions).toContain('coverage');
    const proposal = started.json.proposal as { state: string };
    expect(proposal.state).toBe('simulated');

    const after = await call(h, 'GET', '/v1/neuromesh/organization');
    expect(JSON.stringify(after.json)).toBe(JSON.stringify(before.json));

    const validated = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${run.run_id}/validate`);
    expect(validated.status).toBe(200);
    const report = validated.json.report as { verdict: string; regressions: unknown[]; limitations: string[] };
    const decision = validated.json.decision as { decision_id: string; outcome: string; activates: boolean; reason: string };
    expect(report.verdict).toBe('failed');
    expect(report.regressions.length).toBeGreaterThan(0);
    expect(decision.outcome).toBe('reject');
    expect(decision.activates).toBe(false);
    const advanced = validated.json.proposal as { state: string };
    expect(advanced.state).toBe('validated');

    const view = await call(h, 'GET', `/v1/neuromesh/evolution/simulations/${run.run_id}`);
    expect(view.status).toBe(200);
    expect((view.json.run as { status: string }).status).toBe('completed');
    expect((view.json.trials as unknown[]).length).toBe(run.results.trials);

    const listed = await call(h, 'GET', `/v1/neuromesh/evolution/simulations?proposal_id=${proposalId}`);
    expect(listed.status).toBe(200);
    expect((listed.json.runs as { run_id: string }[]).map((entry) => entry.run_id)).toContain(run.run_id);

    const again = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${run.run_id}/validate`);
    expect(again.status).toBe(200);
    expect((again.json.decision as { decision_id: string }).decision_id).toBe(decision.decision_id);
    const stored = h.sqlite.prepare('SELECT COUNT(*) AS count FROM neuromesh_simulation_decisions').get() as { count: number };
    expect(stored.count).toBe(1);
    const activations = h.sqlite.prepare('SELECT COUNT(*) AS count FROM neuromesh_simulation_decisions WHERE activates != 0').get() as { count: number };
    expect(activations.count).toBe(0);
  });

  it('returns the same run for a retried POST instead of a second result', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const candidate = withoutTeam(organizationPayload(), 'deployment-engineering');
    const first = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, { candidate: { payload: candidate }, seed: 99 });
    const second = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, { candidate: { payload: candidate }, seed: 99 });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((second.json.run as { run_id: string }).run_id).toBe((first.json.run as { run_id: string }).run_id);
    const runs = h.sqlite.prepare('SELECT COUNT(*) AS count FROM neuromesh_simulation_runs').get() as { count: number };
    expect(runs.count).toBe(1);
  });

  it('refuses an invalid candidate, an unknown run and malformed routes with typed errors', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const invalid = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {
      candidate: { payload: { units: [{ unit_id: 'unt_engineering', teams: [] }] } },
    });
    expect(invalid.status).toBe(400);
    expect((invalid.json.error as { code: string }).code).toBe('invalid_request');
    expect(invalid.json.error).toMatchObject({ code: 'invalid_request' });

    const missing = await call(h, 'GET', '/v1/neuromesh/evolution/simulations/sim_does_not_exist');
    expect(missing.status).toBe(404);
    expect((missing.json.error as { code: string }).code).toBe('not_found');

    const unknown = await call(h, 'POST', '/v1/neuromesh/evolution/simulations/sim_x/explode');
    expect(unknown.status).toBe(404);

    const wrongMethod = await call(h, 'GET', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`);
    expect(wrongMethod.status).toBe(405);

    const notRunning = await call(h, 'POST', '/v1/neuromesh/evolution/simulations/sim_does_not_exist/cancel');
    expect(notRunning.status).toBe(404);
  });

describe('simulation persistence and recovery', () => {
  it('resumes a crashed run without duplicating a stored trial', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const candidate = withoutTeam(organizationPayload(), 'deployment-engineering');
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, { candidate: { payload: candidate }, seed: 7 });
    const run = started.json.run as { run_id: string; results: { trials: number } };
    const total = run.results.trials;

    // Simulate a crash: keep two trials, drop the rest, and leave the run running.
    h.sqlite.prepare(`DELETE FROM neuromesh_simulation_trials WHERE trial_id NOT IN
      (SELECT trial_id FROM neuromesh_simulation_trials LIMIT 2)`).run();
    const payloadRow = h.sqlite.prepare('SELECT payload FROM neuromesh_simulation_runs WHERE run_id = ?').get(run.run_id) as { payload: string };
    const payload = JSON.parse(payloadRow.payload) as Record<string, unknown>;
    payload.status = 'running';
    payload.finished_at = null;
    h.sqlite.prepare("UPDATE neuromesh_simulation_runs SET status = 'running', payload = ? WHERE run_id = ?").run(JSON.stringify(payload), run.run_id);

    const resumed = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${run.run_id}/resume`);
    expect(resumed.status).toBe(200);
    const storedTrials = h.sqlite.prepare('SELECT COUNT(*) AS count FROM neuromesh_simulation_trials WHERE run_id = ?').get(run.run_id) as { count: number };
    expect(storedTrials.count).toBe(total);
    expect((resumed.json.trials as unknown[]).length).toBe(total);

    const again = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${run.run_id}/resume`);
    expect(again.status).toBe(400);
  });

  it('refuses to resume a run whose parent organization moved', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {});
    const runId = (started.json.run as { run_id: string }).run_id;
    const payloadRow = h.sqlite.prepare('SELECT payload FROM neuromesh_simulation_runs WHERE run_id = ?').get(runId) as { payload: string };
    const payload = JSON.parse(payloadRow.payload) as Record<string, unknown>;
    payload.status = 'running';
    payload.parent_organization_version = 'org_moved_on';
    h.sqlite.prepare("UPDATE neuromesh_simulation_runs SET status = 'running', payload = ? WHERE run_id = ?").run(JSON.stringify(payload), runId);
    const resumed = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${runId}/resume`);
    expect(resumed.status).toBe(409);
    expect((resumed.json.error as { code: string }).code).toBe('revision_conflict');
  });

  it('refuses to validate an unfinished run and a run missing its trials', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {});
    const runId = (started.json.run as { run_id: string }).run_id;
    const payloadRow = h.sqlite.prepare('SELECT payload FROM neuromesh_simulation_runs WHERE run_id = ?').get(runId) as { payload: string };
    const payload = JSON.parse(payloadRow.payload) as Record<string, unknown>;
    payload.status = 'running';
    h.sqlite.prepare("UPDATE neuromesh_simulation_runs SET status = 'running', payload = ? WHERE run_id = ?").run(JSON.stringify(payload), runId);
    const validating = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${runId}/validate`);
    expect(validating.status).toBe(409);
    expect((validating.json.error as { code: string }).code).toBe('incomplete_run');

    h.sqlite.prepare("UPDATE neuromesh_simulation_runs SET payload = ? WHERE run_id = ?").run(payloadRow.payload, runId);
    h.sqlite.prepare('DELETE FROM neuromesh_simulation_trials WHERE run_id = ? AND trial_id IN (SELECT trial_id FROM neuromesh_simulation_trials WHERE run_id = ? LIMIT 1)').run(runId, runId);
    const missing = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${runId}/validate`);
    expect(missing.status).toBe(409);
    expect((missing.json.error as { message: string }).message).toMatch(/trials/);
  });
});

describe('simulation guards on the proposal', () => {
  it('refuses to simulate a proposal whose parent is no longer active', async () => {
    const h = harness();
    const proposalId = await evaluatedProposal(h);
    const row = h.sqlite.prepare('SELECT payload FROM neuromesh_evolution_proposals WHERE proposal_id = ?').get(proposalId) as { payload: string };
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    payload.parent_organization_version = 'org_somewhere_else';
    h.sqlite.prepare('UPDATE neuromesh_evolution_proposals SET payload = ? WHERE proposal_id = ?').run(JSON.stringify(payload), proposalId);
    const started = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {});
    expect(started.status).toBe(409);
    expect((started.json.error as { code: string }).code).toBe('conflict');
  });
});
});
