/**
 * Stage 5 P2 — the evolution routes through the real HTTP handler.
 *
 * The plane's gates must hold at the edge too: a decision that names a system
 * actor is refused with 403, a human decision without a grant is refused, and a
 * proposal cannot jump straight to activation. The routes never write the active
 * organization, so nothing here can change it.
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

function harness(): { db: D1Database; sqlite: DatabaseSync; deps: NeuromeshDeps } {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of ['0001_missions.sql', '0002_mission_recovery.sql', '0012_stage5_evolution.sql', '0013_stage5_evolution_plane.sql']) {
    sqlite.exec(migration(name));
  }
  const deps: NeuromeshDeps = {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch: (async () => new Response('')) as never,
    waitUntil: () => undefined,
    now: () => CLOCK,
  };
  return { db: d1(sqlite), sqlite, deps };
}

function seedFailure(sqlite: DatabaseSync, missionId: string, taskId: string): void {
  sqlite.prepare(`INSERT INTO missions (mission_id, objective, status, created_at, updated_at)
    VALUES (?, 'objective', 'failed', ?, ?)`)
    .run(missionId, CLOCK, CLOCK);
  sqlite.prepare(`INSERT INTO mission_task_state (mission_id, plan_version, task_id, agent_id, status, attempts, tools_used)
    VALUES (?, 1, ?, 'backend.api', 'failed', 1, '["cap.deploy"]')`)
    .run(missionId, taskId);
  sqlite.prepare(`INSERT INTO mission_attempts (mission_id, plan_version, task_id, attempt_no, agent_id, status, duration_ms, started_at, finished_at)
    VALUES (?, 1, ?, 1, 'backend.api', 'failed', 900, ?, ?)`)
    .run(missionId, taskId, CLOCK, CLOCK);
  sqlite.prepare(`INSERT INTO mission_evidence (mission_id, plan_version, criterion_id, task_id, kind, tool_id, detail, created_at)
    VALUES (?, 1, ?, ?, 'review', 'cap.deploy', '{}', ?)`)
    .run(missionId, `crit_${taskId}`, taskId, CLOCK);
}

async function call(
  h: ReturnType<typeof harness>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const request = new Request(`http://worker.test${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleNeuromesh(request, h.db, h.deps);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

describe('evolution routes', () => {
  it('diagnoses, proposes and refuses every unauthorized path over HTTP', async () => {
    const h = harness();
    seedFailure(h.sqlite, 'msn_route_one', 'tsk_1');
    seedFailure(h.sqlite, 'msn_route_two', 'tsk_2');

    const diagnosed = await call(h, 'POST', '/v1/neuromesh/evolution/diagnose', {});
    expect(diagnosed.status).toBe(200);
    const diagnoses = diagnosed.json.diagnoses as { diagnosis_id: string; status: string }[];
    const confirmed = diagnoses.find((diagnosis) => diagnosis.status === 'confirmed');
    expect(confirmed).toBeDefined();

    const proposed = await call(h, 'POST', '/v1/neuromesh/evolution/proposals', { diagnosis_id: confirmed!.diagnosis_id });
    expect(proposed.status).toBe(200);
    const proposals = proposed.json.proposals as { proposal_id: string; state: string }[];
    expect(proposals.length).toBeGreaterThanOrEqual(3);
    const comparison = proposed.json.comparison as { activation: string };
    expect(comparison.activation).toBe('requires_human_authorization');

    const proposalId = proposals[0]!.proposal_id;
    const view = await call(h, 'GET', `/v1/neuromesh/evolution/proposals/${proposalId}`);
    expect(view.status).toBe(200);
    expect((view.json.proposal as { state: string }).state).toBe('proposed');

    // The proposal may only be decided once it has reached the decision gate;
    // every earlier transition is a system step and needs no human.
    for (const to of ['evaluated', 'simulated', 'validated', 'awaiting_authorization']) {
      const moved = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/transition`, {
        to,
        actor: { kind: 'system', id: 'evolution-control-plane' },
        reason: `gate ${to} passed`,
      });
      expect(moved.status).toBe(200);
    }

    const systemDecision = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/decision`, {
      decision: 'authorize',
      actor: { kind: 'system', id: 'evolution-control-plane' },
      grant: { scope: 'activation', granted_by: 'owner', granted_at: CLOCK, reason: 'self' },
      reason: 'a model authorizing itself',
    });
    expect(systemDecision.status).toBe(403);

    const noGrant = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/decision`, {
      decision: 'authorize',
      actor: { kind: 'human', id: 'owner' },
      reason: 'no grant',
    });
    expect(noGrant.status).toBe(403);

    const jump = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/transition`, {
      to: 'activated',
      actor: { kind: 'human', id: 'owner' },
      reason: 'skip every gate',
    });
    expect(jump.status).toBe(409);

    const stillAwaiting = await call(h, 'GET', `/v1/neuromesh/evolution/proposals/${proposalId}`);
    expect((stillAwaiting.json.proposal as { state: string }).state).toBe('awaiting_authorization');

    const missing = await call(h, 'GET', '/v1/neuromesh/evolution/proposals/prop_missing');
    expect(missing.status).toBe(404);
  });

  it('evaluates a candidate document and reports an invalid one without activating it', async () => {
    const h = harness();
    const canonical = {
      units: [{ unit_id: 'unit_canonical', teams: TEAMS.map((team) => ({ domain: team.domain })) }],
    };
    const ok = await call(h, 'POST', '/v1/neuromesh/evolution/evaluate', { revision: 1, payload: canonical });
    expect(ok.status).toBe(200);
    expect((ok.json as { status: string; team_count: number; specialty_count: number }).status).toBe('valid');
    expect((ok.json as { team_count: number }).team_count).toBe(11);
    expect((ok.json as { specialty_count: number }).specialty_count).toBe(119);

    const forged = await call(h, 'POST', '/v1/neuromesh/evolution/evaluate', {
      revision: 2,
      payload: { units: [{ teams: [{ domain: 'not-a-team' }] }] },
    });
    expect(forged.status).toBe(200);
    expect((forged.json as { status: string }).status).toBe('invalid');
  });
});
