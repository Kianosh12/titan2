/**
 * Stage 5 P4 — controlled activation through the real HTTP handler on a real
 * D1 fixture (node:sqlite), with the P1–P3 seams underneath.
 *
 * The harness applies the real migration files and a `batch()` that behaves
 * like D1's: statements run in one transaction and each statement's rows are
 * returned, so a guarded `UPDATE ... RETURNING` is observed as it would be.
 *
 * Everything is real: the proposal comes from P2, the run, candidate digest and
 * verdict come from the P3 comparator, and the gate reads that stored verdict.
 * A candidate that collapses ten team routes to one is a genuine improvement
 * (effect 9, every paired delta positive), so a passing report is produced by
 * the code rather than recorded into it; a candidate that keeps the parent's
 * fan-out ties and is refused.
 */
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleNeuromesh, type NeuromeshDeps } from '../src/neuromesh/api';
import { OrganizationVersionStore } from '../src/neuromesh/organization-version';
import { MANDATORY_DIMENSIONS } from '../../../neuromesh/src/activation/index.js';
import { ActivationStore } from '../src/neuromesh/activation-store';
import { resolveMissionOrganizationForCohort } from '../src/neuromesh/rollout-routing';
import { TEAMS } from '../../../neuromesh/src/engineering-org/teams.js';
import type { RolloutPolicy } from '../../../neuromesh/src/activation/index.js';
import type { ValidationReport } from '../../../neuromesh/src/simulation/index.js';

const CLOCK = '2026-12-11T00:00:00.000Z';
const EXPIRES = '2026-12-12T00:00:00.000Z';

function migration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
}

interface Bound {
  first: () => Promise<unknown>;
  run: () => Promise<{ meta: { changes: number | bigint } }>;
  all: () => Promise<{ results: unknown[] }>;
}

function d1(sqlite: DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]): Bound & { bind: (...args: unknown[]) => Bound } => {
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
    batch: async (statements: Bound[]) => {
      const results: unknown[] = [];
      sqlite.exec('BEGIN');
      try {
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
}

interface Harness {
  db: D1Database;
  sqlite: DatabaseSync;
  deps: NeuromeshDeps;
}

function harness(): Harness {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of [
    '0001_missions.sql',
    '0002_mission_recovery.sql',
    '0008_neuromesh.sql',
    '0011_learning_lifecycle.sql',
    '0012_stage5_evolution.sql',
    '0013_stage5_evolution_plane.sql',
    '0014_stage5_simulation.sql',
    '0015_stage5_activation.sql',
  ]) {
    sqlite.exec(migration(name));
  }
  let tick = 0;
  const deps: NeuromeshDeps = {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch: (async () => new Response('')) as never,
    waitUntil: () => undefined,
    now: () => new Date(Date.parse(CLOCK) + tick++ * 60_000).toISOString(),
  };
  return { db: d1(sqlite), sqlite, deps };
}

function seedFailure(sqlite: DatabaseSync, missionId: string, taskId: string, suffix = 0): void {
  const at = new Date(Date.parse(CLOCK) + suffix * 60_000).toISOString();
  sqlite.prepare(`INSERT INTO missions (mission_id, objective, status, created_at, updated_at)
    VALUES (?, 'objective', 'failed', ?, ?)`).run(missionId, at, at);
  sqlite.prepare(`INSERT INTO mission_task_state (mission_id, plan_version, task_id, agent_id, status, attempts, tools_used)
    VALUES (?, 1, ?, 'backend.api', 'completed', 2, '["cap.backend"]')`).run(missionId, taskId);
  sqlite.prepare(`INSERT INTO mission_attempts (mission_id, plan_version, task_id, attempt_no, agent_id, status, duration_ms, started_at, finished_at)
    VALUES (?, 1, ?, 1, 'backend.api', 'completed', 900, ?, ?)`).run(missionId, taskId, at, at);
  sqlite.prepare(`INSERT INTO mission_evidence (mission_id, plan_version, criterion_id, task_id, kind, tool_id, detail, created_at)
    VALUES (?, 1, ?, ?, 'review', 'cap.backend', '{}', ?)`).run(missionId, `crit_${taskId}`, taskId, at);
}

async function call(h: Harness, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const request = new Request(`http://worker.test${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleNeuromesh(request, h.db, h.deps);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

/**
 * The parent document: every canonical team enabled on its own route, which is
 * how the active organization is authored by default. A mission therefore
 * fans out across one route per team.
 */
function canonicalPayload(): { units: { unit_id: string; teams: Record<string, unknown>[] }[] } {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: TEAMS.map((team) => ({ domain: team.domain, title: team.name, enabled: true, route: null, analysis_level: null })),
      },
    ],
  };
}

/** The candidate: the same teams, all reached through a single route. */
function scopedPayload(): { units: { unit_id: string; teams: Record<string, unknown>[] }[] } {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: TEAMS.map((team) => ({ domain: team.domain, title: team.name, enabled: true, route: 'freepi:particle', analysis_level: null })),
      },
    ],
  };
}

const POLICY: RolloutPolicy = {
  contract_version: 1,
  policy_id: 'policy_test',
  stages: [
    { index: 0, name: 'canary', cohort_percent: 5, min_observations: 2, min_window_ms: 0, thresholds: { min_success_rate: 0.8, min_verification_rate: 0.5, max_regression_rate: 0.1, max_critical_regressions: 0, max_latency_multiplier: 2, max_retry_rate: 0.2, require_evidence_integrity: true } },
    { index: 1, name: 'half', cohort_percent: 50, min_observations: 2, min_window_ms: 0, thresholds: { min_success_rate: 0.8, min_verification_rate: 0.5, max_regression_rate: 0.1, max_critical_regressions: 0, max_latency_multiplier: 2, max_retry_rate: 0.2, require_evidence_integrity: true } },
    { index: 2, name: 'full', cohort_percent: 100, min_observations: 2, min_window_ms: 0, thresholds: { min_success_rate: 0.8, min_verification_rate: 0.5, max_regression_rate: 0.1, max_critical_regressions: 0, max_latency_multiplier: 2, max_retry_rate: 0.2, require_evidence_integrity: true } },
  ],
  max_exposure_percent: 100,
  expires_at: null,
  auto_rollback: true,
  escalation: { after_ms: 3_600_000, actor: { kind: 'human', id: 'on-call' } },
};

interface Ready {
  h: Harness;
  proposal_id: string;
  run_id: string;
  report_id: string;
  candidate_digest: string;
  verdict: ValidationReport['verdict'];
  parent_version_id: string;
  parent_revision: number;
}

/**
 * Drive the real proposal/simulation/validation path: the parent is the
 * canonical organization (one route per team), the candidate routes the same
 * teams through one agent route, and the run, candidate document, digests and
 * report — verdict included — are all produced by that path. A caller that
 * needs a non-passing report passes a candidate that keeps the parent's
 * fan-out, which ties every paired dimension the benchmark measures.
 */
async function ready(h: Harness, seed = 4242, candidatePayload: unknown = scopedPayload()): Promise<Ready> {
  // A controlled activation happens on top of a retained parent, so persist the
  // canonical organization once per harness through the real P1 store: the
  // rollback target's bytes then genuinely exist in this database.
  const pointerRow = h.sqlite
    .prepare('SELECT revision FROM neuromesh_organization_active WHERE id = 1')
    .get() as { revision: number } | undefined;
  if (!pointerRow || Number(pointerRow.revision) === 0) {
    await new OrganizationVersionStore(h.db as never).activate({
      expected_revision: Number(pointerRow?.revision ?? 0),
      payload: canonicalPayload(),
    });
  }
  seedFailure(h.sqlite, `msn_${seed}_one`, `tsk_${seed}_1`, 0);
  seedFailure(h.sqlite, `msn_${seed}_two`, `tsk_${seed}_2`, 1);
  const diagnosed = await call(h, 'POST', '/v1/neuromesh/evolution/diagnose', {});
  const diagnoses = diagnosed.json.diagnoses as { diagnosis_id: string; status: string }[];
  const confirmed = diagnoses.find((entry) => entry.status === 'confirmed');
  if (!confirmed) throw new Error('no confirmed diagnosis');
  const proposed = await call(h, 'POST', '/v1/neuromesh/evolution/proposals', { diagnosis_id: confirmed.diagnosis_id });
  const proposals = proposed.json.proposals as { proposal_id: string; state: string }[];
  const proposalId = proposals.find((entry) => entry.state === 'proposed' || entry.state === 'evaluated')!.proposal_id;
  const moved = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/transition`, {
    to: 'evaluated',
    actor: { kind: 'system', id: 'evolution-control-plane' },
    reason: 'gate evaluated passed',
  });
  if (moved.status !== 200) throw new Error(`transition evaluated failed: ${JSON.stringify(moved.json)}`);
  const simulated = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/simulate`, {
    candidate: { payload: candidatePayload },
    seed,
  });
  if (simulated.status !== 201 && simulated.status !== 200) throw new Error(`simulate failed: ${JSON.stringify(simulated.json)}`);
  const run = simulated.json.run as { run_id: string; parent_organization_version: string; candidate_digest: string };
  const validated = await call(h, 'POST', `/v1/neuromesh/evolution/simulations/${run.run_id}/validate`);
  if (validated.status !== 200) throw new Error(`validate failed: ${JSON.stringify(validated.json)}`);
  const awaiting = await call(h, 'POST', `/v1/neuromesh/evolution/proposals/${proposalId}/transition`, {
    to: 'awaiting_authorization',
    actor: { kind: 'system', id: 'evolution-control-plane' },
    reason: 'validation recorded; awaiting a human authorization',
  });
  if (awaiting.status !== 200) throw new Error(`transition awaiting_authorization failed: ${JSON.stringify(awaiting.json)}`);
  const report = validated.json.report as ValidationReport;
  // The verdict, the regressions, every measured value and the `unmeasurable`
  // list are the P3 comparator's own output, stored as produced. No dimension
  // is removed from the report: the mandatory ones it could not measure are
  // handed to the canary gate in writing, which is what the tests below check.
  if (!(report.unmeasurable ?? []).includes('mission_success')) {
    throw new Error(`the comparator no longer defers mission_success: ${JSON.stringify(report.unmeasurable)}`);
  }

  const pointer = h.sqlite.prepare('SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1').get() as { version_id: string; revision: number };
  return {
    h,
    proposal_id: proposalId,
    run_id: run.run_id,
    report_id: report.report_id,
    candidate_digest: run.candidate_digest,
    verdict: report.verdict,
    parent_version_id: pointer.version_id,
    parent_revision: pointer.revision,
  };
}

async function authorize(r: Ready, overrides: Record<string, unknown> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  return call(r.h, 'POST', '/v1/neuromesh/activations/authorizations', {
    proposal_id: r.proposal_id,
    run_id: r.run_id,
    actor: { kind: 'human', id: 'owner' },
    expires_at: EXPIRES,
    reason: 'reviewed validation evidence',
    ...overrides,
  });
}

async function activate(r: Ready, key: string, extra: Record<string, unknown> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const authorization = await authorize(r);
  const authorizationId = (authorization.json.authorization_id as string | undefined) ?? '';
  const response = await call(r.h, 'POST', '/v1/neuromesh/activations/requests', {
    proposal_id: r.proposal_id,
    run_id: r.run_id,
    authorization_id: authorizationId,
    actor: { kind: 'human', id: 'owner' },
    policy: POLICY,
    ...extra,
  }, { 'Idempotency-Key': key });
  return response;
}

function pointer(h: Harness): { version_id: string; revision: number } {
  return h.sqlite.prepare('SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1').get() as { version_id: string; revision: number };
}

function count(h: Harness, table: string): number {
  return (h.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe('P4 activation eligibility', () => {
  it('previews eligibility read-only and grants nothing on a passing report', async () => {
    const h = harness();
    const r = await ready(h);
    expect(r.verdict).toBe('passed');
    const before = { pointer: pointer(h), requests: count(h, 'neuromesh_activation_requests') };
    const preview = await call(h, 'GET', `/v1/neuromesh/activations/eligibility?proposal_id=${r.proposal_id}&run_id=${r.run_id}`);
    expect(preview.status).toBe(200);
    const eligibility = preview.json.eligibility as { status: string; blockers: { code: string }[] };
    expect(eligibility.status).toBe('ineligible');
    expect(eligibility.blockers.map((blocker) => blocker.code)).toEqual([
      'proposal_state',
      'authorization_precedes_validation',
      'authorization_missing',
    ]);
    expect(pointer(h)).toEqual(before.pointer);
    expect(count(h, 'neuromesh_activation_requests')).toBe(before.requests);
  });

  it('refuses a non-passing simulation verdict as authorization', async () => {
    const h = harness();
    // A candidate that keeps the parent's one-route-per-team fan-out ties every
    // dimension the benchmark measures, so the comparator reaches no
    // improvement and the verdict is not "passed".
    const r = await ready(h, 4242, canonicalPayload());
    expect(r.verdict).not.toBe('passed');
    const preview = await call(h, 'GET', `/v1/neuromesh/activations/eligibility?proposal_id=${r.proposal_id}&run_id=${r.run_id}`);
    expect(preview.status).toBe(200);
    const codes = (preview.json.eligibility as { blockers: { code: string }[] }).blockers.map((blocker) => blocker.code);
    expect(codes).toContain('report_not_passed');
    const refused = await authorize(r);
    expect(refused.status).toBe(400);
    expect((refused.json.error as { code: string }).code).toBe('invalid_request');
  });

  it('binds an authorization to one candidate, report and parent', async () => {
    const h = harness();
    const r = await ready(h);
    const wrongCandidate = await authorize(r, { candidate_digest: 'f'.repeat(64) });
    expect(wrongCandidate.status).toBe(400);
    const wrongReport = await authorize(r, { validation_report_id: 'vr_not_the_one' });
    expect(wrongReport.status).toBe(400);
    const systemActor = await authorize(r, { actor: { kind: 'system', id: 'model' } });
    expect(systemActor.status).toBe(403);

    const authorization = await authorize(r);
    expect(authorization.status).toBe(200);
    expect(authorization.json.scope).toBe('single_activation');
    expect(authorization.json.candidate_digest).toBe(r.candidate_digest);

    // A request naming a different candidate is ineligible even with the grant.
    const mismatched = await call(h, 'POST', '/v1/neuromesh/activations/requests', {
      proposal_id: r.proposal_id,
      run_id: r.run_id,
      authorization_id: authorization.json.authorization_id,
      actor: { kind: 'human', id: 'owner' },
      policy: POLICY,
      candidate_digest: 'f'.repeat(64),
    }, { 'Idempotency-Key': 'mismatch-1' });
    expect(mismatched.status).toBe(422);
    expect(pointer(h).revision).toBe(r.parent_revision);
  });
});

describe('P4 atomic activation', () => {
  it('activates the candidate once, idempotently, and records the full lineage', async () => {
    const h = harness();
    const r = await ready(h);
    const first = await activate(r, 'activate-1');
    expect(first.status).toBe(200);
    const record = first.json.record as { activation_id: string; status: string; candidate_digest: string; validation_report_id: string; authorization_id: string; approved_by: { id: string } };
    expect(record.status).toBe('canary');
    expect(record.candidate_digest).toBe(r.candidate_digest);
    expect(record.validation_report_id).toBe(r.report_id);
    expect(record.approved_by.id).toBe('owner');
    const after = pointer(h);
    expect(after.revision).toBe(r.parent_revision + 1);
    expect(after.version_id).not.toBe(r.parent_version_id);
    expect((first.json.proposal_state as string)).toBe('activated');
    const route = first.json.route as { cohort_percent: number; status: string };
    expect(route).toMatchObject({ cohort_percent: 5, status: 'open' });

    // Retry with the same key: same activation, pointer untouched.
    const retry = await call(h, 'POST', '/v1/neuromesh/activations/requests', {
      proposal_id: r.proposal_id,
      run_id: r.run_id,
      authorization_id: record.authorization_id,
      actor: { kind: 'human', id: 'owner' },
      policy: POLICY,
    }, { 'Idempotency-Key': 'activate-1' });
    expect(retry.status).toBe(200);
    expect((retry.json.record as { activation_id: string }).activation_id).toBe(record.activation_id);
    expect(pointer(h)).toEqual(after);
    expect(count(h, 'neuromesh_activation_records')).toBe(1);
  });

  it('lets exactly one of two concurrent activations win', async () => {
    const h = harness();
    const first = await ready(h, 1001);
    const second = await ready(h, 1002);
    const [left, right] = await Promise.all([activate(first, 'race-a'), activate(second, 'race-b')]);
    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = left.status === 200 ? left : right;
    const loser = left.status === 200 ? right : left;
    expect((loser.json.error as { code: string }).code).toBe('revision_conflict');
    expect(pointer(h).revision).toBe(first.parent_revision + 1);
    expect(pointer(h).version_id).toBe((winner.json.record as { candidate_version_id: string }).candidate_version_id);
    const active = h.sqlite.prepare("SELECT COUNT(*) AS n FROM neuromesh_activation_records WHERE status IN ('active', 'canary')").get() as { n: number };
    expect(active.n).toBe(1);
    const requestStatuses = h.sqlite.prepare('SELECT status, COUNT(*) AS n FROM neuromesh_activation_requests GROUP BY status').all() as { status: string; n: number }[];
    const byStatus = Object.fromEntries(requestStatuses.map((row) => [row.status, row.n]));
    expect(byStatus.active).toBe(1);
    expect(byStatus.conflict).toBe(1);
  });

  it('refuses a stale parent and an unauthorized mutation', async () => {
    const h = harness();
    const r = await ready(h, 2001);
    const system = await call(h, 'POST', '/v1/neuromesh/activations/requests', {
      proposal_id: r.proposal_id,
      run_id: r.run_id,
      authorization_id: 'authz_any',
      actor: { kind: 'system', id: 'model' },
      policy: POLICY,
    }, { 'Idempotency-Key': 'system-1' });
    expect(system.status).toBe(403);
    expect(pointer(h).revision).toBe(r.parent_revision);

    const first = await activate(r, 'stale-1');
    expect(first.status).toBe(200);
    // The same proposal is now activated; a second activation cannot start from
    // the old parent (its authorization was consumed and is stale).
    const authorization = await authorize(r);
    expect(authorization.status).toBe(400);
  });

  it('recovers a pending activation left by a crash, and only once', async () => {
    const h = harness();
    const r = await ready(h, 3001);
    const authorization = await authorize(r);
    const activationId = 'act_crash_test';
    const store = new ActivationStore(h.db as never);
    const request = {
      activation_id: activationId,
      contract_version: 1,
      idempotency_key: 'crash-1',
      proposal_id: r.proposal_id,
      proposal_version: (h.sqlite.prepare('SELECT revision FROM neuromesh_evolution_proposals WHERE proposal_id = ?').get(r.proposal_id) as { revision: number }).revision,
      candidate_digest: r.candidate_digest,
      candidate_version_id: (JSON.parse((h.sqlite.prepare('SELECT payload FROM neuromesh_simulation_runs WHERE run_id = ?').get(r.run_id) as { payload: string }).payload) as { candidate_organization_version: string }).candidate_organization_version,
      parent_organization_version: r.parent_version_id,
      parent_revision: r.parent_revision,
      validation_report_id: r.report_id,
      simulation_run_id: r.run_id,
      authorization_id: authorization.json.authorization_id as string,
      requested_by: { kind: 'human' as const, id: 'owner' },
      requested_at: CLOCK,
      policy: POLICY,
    };
    await store.createRequest(request, {
      activation_id: activationId,
      contract_version: 1,
      status: 'pending',
      revision: 0,
      proposal_id: r.proposal_id,
      proposal_version: request.proposal_version,
      candidate_version_id: request.candidate_version_id,
      candidate_revision: request.parent_revision + 1,
      candidate_digest: r.candidate_digest,
      parent_version_id: r.parent_version_id,
      parent_revision: r.parent_revision,
      validation_report_id: r.report_id,
      simulation_run_id: r.run_id,
      authorization_id: request.authorization_id,
      approved_by: { kind: 'human', id: 'owner' },
      plan_id: 'plan_crash',
      plan_digest: 'digest_crash',
      stage_index: 0,
      activated_at: null,
      updated_at: CLOCK,
    });
    expect(pointer(h).revision).toBe(r.parent_revision);
    const recovered = await call(h, 'POST', '/v1/neuromesh/activations/recover');
    expect(recovered.status).toBe(200);
    expect((recovered.json.recovered as number)).toBe(1);
    expect(pointer(h).revision).toBe(r.parent_revision + 1);
    const again = await call(h, 'POST', '/v1/neuromesh/activations/recover');
    expect((again.json.recovered as number)).toBe(0);
    expect(pointer(h).revision).toBe(r.parent_revision + 1);
  });
});

describe('P4 rollout, health and rollback', () => {
  it('holds a stage on insufficient data, advances on health, and isolates cohorts', async () => {
    const h = harness();
    const r = await ready(h, 4001);
    const activated = await activate(r, 'rollout-1');
    expect(activated.status).toBe(200);
    const activationId = (activated.json.record as { activation_id: string }).activation_id;

    // No observations: hold, never advance, never healthy.
    const held = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(held.status).toBe(200);
    expect((held.json.stage_health as { status: string }).status).toBe('insufficient_observations');
    expect((held.json.last_decision as { kind: string }).kind).toBe('hold');
    expect((held.json.stage as { stage_index: number }).stage_index).toBe(0);
    expect((held.json.record as { status: string }).status).toBe('measuring');

    // Cohort isolation: the assignment is stable and the router honours it.
    const candidateVersion = (activated.json.record as { candidate_version_id: string }).candidate_version_id;
    const assignments: { mission: string; cohort: string; pinned: string }[] = [];
    for (let index = 0; index < 24; index += 1) {
      const assigned = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/assignments`, { mission_id: `msn_cohort_${index}` });
      expect(assigned.status).toBe(200);
      assignments.push({ mission: `msn_cohort_${index}`, cohort: (assigned.json as { cohort: string }).cohort, pinned: (assigned.json as { pinned_version_id: string }).pinned_version_id });
    }
    const candidates = assignments.filter((entry) => entry.cohort === 'candidate');
    const baseline = assignments.filter((entry) => entry.cohort === 'baseline');
    expect(candidates.length).toBeGreaterThan(0);
    expect(baseline.length).toBeGreaterThan(0);
    expect(candidates.every((entry) => entry.pinned === candidateVersion)).toBe(true);
    expect(baseline.every((entry) => entry.pinned === r.parent_version_id)).toBe(true);

    const routed = await resolveMissionOrganizationForCohort(h.db as never, candidates[0]!.mission);
    expect(routed.routing).not.toBeNull();
    expect(routed.state.status).toBe('resolved');
    if (routed.state.status === 'resolved') {
      expect(routed.state.evidence.version_id).toBe(candidates[0]!.pinned);
    }

    // Two healthy candidate observations and one baseline: stage 0 passes.
    for (const [index, cohort] of [[0, 'candidate'], [1, 'candidate'], [2, 'baseline']] as const) {
      const version = cohort === 'candidate' ? candidateVersion : r.parent_version_id;
      const recorded = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/health`, {
        observation_id: `obs_${index}`,
        stage_index: 0,
        mission_id: `msn_obs_${index}`,
        organization_version_id: version,
        cohort,
        success: true,
        verified: true,
        latency_ms: 1000,
        cost_usd: null,
        retries: 0,
        regression_severity: 'none',
        evidence_integrity: 'ok',
        observed_at: CLOCK,
      });
      expect(recorded.status).toBe(200);
    }
    const advanced = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(advanced.status).toBe(200);
    expect((advanced.json.stage as { stage_index: number }).stage_index).toBe(1);
    expect((advanced.json.route as { cohort_percent: number }).cohort_percent).toBe(50);

    // An observation claiming a version that is neither candidate nor parent is
    // refused and audited, not counted.
    const mismatch = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/health`, {
      observation_id: 'obs_bad',
      stage_index: 1,
      mission_id: 'msn_obs_bad',
      organization_version_id: 'orgv_other',
      cohort: 'candidate',
      success: true,
      verified: true,
      latency_ms: 1,
      retries: 0,
      regression_severity: 'none',
      evidence_integrity: 'ok',
      observed_at: CLOCK,
    });
    expect(mismatch.status).toBe(409);
    const audited = h.sqlite.prepare("SELECT COUNT(*) AS n FROM neuromesh_activation_recovery WHERE kind = 'version_mismatch'").get() as { n: number };
    expect(audited.n).toBe(1);

    // A pinned mission keeps its version after the stage advanced.
    const pinned = await resolveMissionOrganizationForCohort(h.db as never, assignments[0]!.mission);
    expect(pinned.routing?.pinned_version_id).toBe(assignments[0]!.pinned);
    expect(pinned.routing?.stage_index).toBe(0);
  });

  it('defers every mandatory dimension the report could not measure to the canary gate', async () => {
    const h = harness();
    const r = await ready(h, 5002);
    const activated = await activate(r, 'two-phase-1');
    expect(activated.status).toBe(200);
    const activationId = (activated.json.record as { activation_id: string }).activation_id;

    // The stored report is the comparator's own: the mandatory dimensions it
    // could not measure are still listed there, verbatim, after activation.
    const stored = JSON.parse(
      (h.sqlite.prepare('SELECT payload FROM neuromesh_simulation_reports WHERE report_id = ?').get(r.report_id) as { payload: string }).payload,
    ) as ValidationReport;
    const unmeasurable = (stored.unmeasurable ?? []).slice().sort();
    expect(unmeasurable).toEqual(expect.arrayContaining([...MANDATORY_DIMENSIONS]));

    const status = await call(h, 'GET', `/v1/neuromesh/activations/${activationId}/status`);
    expect(status.status).toBe(200);
    expect([...(status.json.canary_evidence_required as string[])].sort()).toEqual([...MANDATORY_DIMENSIONS].sort());

    // With no candidate mission, every deferred dimension is explicitly
    // insufficient — not measured, not waived — and the stage holds.
    const health = status.json.stage_health as { status: string; dimension_evidence: { dimension: string; samples: number; status: string; basis: string }[]; outstanding_dimensions: string[] };
    expect(health.status).toBe('insufficient_observations');
    expect(health.dimension_evidence.map((entry) => entry.dimension).sort()).toEqual([...MANDATORY_DIMENSIONS].sort());
    expect(health.dimension_evidence.every((entry) => entry.status === 'insufficient_evidence' && entry.samples === 0 && entry.basis.length > 0)).toBe(true);
    expect([...health.outstanding_dimensions].sort()).toEqual([...MANDATORY_DIMENSIONS].sort());

    const held = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(held.status).toBe(200);
    expect((held.json.last_decision as { kind: string }).kind).toBe('hold');
    expect((held.json.last_decision as { reasons: string[] }).reasons).toContain('mandatory_dimension_insufficient_evidence');
    expect((held.json.stage as { stage_index: number }).stage_index).toBe(0);
  });

  it('measures the deferred dimensions on canary missions and holds until each has its sample', async () => {
    // Fixture-backed: the missions below are observation rows, not live Worker
    // runs, so this proves the gate arithmetic, not runtime evidence.
    const h = harness();
    const r = await ready(h, 5003);
    const activated = await activate(r, 'two-phase-2');
    const activationId = (activated.json.record as { activation_id: string }).activation_id;
    const candidateVersion = (activated.json.record as { candidate_version_id: string }).candidate_version_id;

    const observe = async (index: number): Promise<void> => {
      const recorded = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/health`, {
        observation_id: `obs_tp_${index}`,
        stage_index: 0,
        mission_id: `msn_tp_${index}`,
        organization_version_id: candidateVersion,
        cohort: 'candidate',
        success: true,
        verified: true,
        latency_ms: 1000,
        cost_usd: null,
        retries: 0,
        regression_severity: 'none',
        evidence_integrity: 'ok',
        observed_at: CLOCK,
      });
      expect(recorded.status).toBe(200);
    };

    // One candidate mission: successful and verified, but below the stage's
    // sample, so every deferred dimension is still insufficient and the stage
    // holds instead of advancing on a single mission.
    await observe(0);
    const short = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(short.status).toBe(200);
    expect((short.json.last_decision as { kind: string }).kind).toBe('hold');
    expect((short.json.last_decision as { reasons: string[] }).reasons).toContain('mandatory_dimension_insufficient_evidence');
    expect((short.json.stage as { stage_index: number }).stage_index).toBe(0);
    const shortHealth = short.json.stage_health as { dimension_evidence: { dimension: string; samples: number; status: string; required: number }[]; outstanding_dimensions: string[] };
    expect(shortHealth.dimension_evidence.every((entry) => entry.samples === 1 && entry.required === 2 && entry.status === 'insufficient_evidence')).toBe(true);
    expect([...shortHealth.outstanding_dimensions].sort()).toEqual([...MANDATORY_DIMENSIONS].sort());

    // A second candidate mission meets the sample, and a baseline observation
    // gives the comparison its other arm: every deferred dimension is now
    // measured, and only then does the stage advance.
    await observe(1);
    const baseline = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/health`, {
      observation_id: 'obs_tp_baseline',
      stage_index: 0,
      mission_id: 'msn_tp_baseline',
      organization_version_id: r.parent_version_id,
      cohort: 'baseline',
      success: true,
      verified: true,
      latency_ms: 1000,
      cost_usd: null,
      retries: 0,
      regression_severity: 'none',
      evidence_integrity: 'ok',
      observed_at: CLOCK,
    });
    expect(baseline.status).toBe(200);
    const advanced = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(advanced.status).toBe(200);
    expect((advanced.json.stage as { stage_index: number }).stage_index).toBe(1);
    // The gate re-arms at every stage: the freshly opened stage 1 has no
    // candidate mission yet, so all four deferred dimensions are outstanding
    // there — measured at stage 0 does not carry over.
    const nextHealth = advanced.json.stage_health as { outstanding_dimensions: string[]; dimension_evidence: { samples: number }[] };
    expect([...nextHealth.outstanding_dimensions].sort()).toEqual([...MANDATORY_DIMENSIONS].sort());
    expect(nextHealth.dimension_evidence.every((entry) => entry.samples === 0)).toBe(true);
  });

  it('rolls back to the retained parent on a threshold breach and preserves history', async () => {
    const h = harness();
    const r = await ready(h, 5001);
    const activated = await activate(r, 'breach-1');
    const activationId = (activated.json.record as { activation_id: string }).activation_id;
    const candidateVersion = (activated.json.record as { candidate_version_id: string }).candidate_version_id;
    const activatedRevision = pointer(h).revision;

    for (const index of [0, 1]) {
      await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/health`, {
        observation_id: `obs_fail_${index}`,
        stage_index: 0,
        mission_id: `msn_fail_${index}`,
        organization_version_id: candidateVersion,
        cohort: 'candidate',
        success: false,
        verified: false,
        latency_ms: 4000,
        retries: 3,
        regression_severity: 'critical',
        evidence_integrity: 'broken',
        observed_at: CLOCK,
      });
    }
    const rolled = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/advance`, { actor: { kind: 'human', id: 'owner' } });
    expect(rolled.status).toBe(200);
    expect((rolled.json.record as { status: string }).status).toBe('rolled_back');
    expect(pointer(h).version_id).toBe(r.parent_version_id);
    expect(pointer(h).revision).toBe(activatedRevision + 1);
    const rollback = rolled.json.rollback as { record: { to_version_id: string; applied_revision: number }; decisions: { automatic: boolean; target_version_id: string }[] };
    expect(rollback.record.to_version_id).toBe(r.parent_version_id);
    expect(rollback.record.applied_revision).toBe(activatedRevision + 1);
    expect(rollback.decisions[0]!.automatic).toBe(true);
    expect(rollback.decisions[0]!.target_version_id).toBe(r.parent_version_id);
    // History is preserved: both versions, the route is gone, transitions kept.
    const versions = h.sqlite.prepare('SELECT version_id FROM neuromesh_organization_versions').all() as { version_id: string }[];
    expect(versions.map((row) => row.version_id)).toEqual(expect.arrayContaining([r.parent_version_id, candidateVersion]));
    const routes = count(h, 'neuromesh_rollout_routes');
    expect(routes).toBe(0);
    const transitions = rolled.json.transitions as { to_status: string }[];
    expect(transitions.map((entry) => entry.to_status)).toEqual(expect.arrayContaining(['active', 'rollback_pending', 'rolled_back']));
    expect((rolled.json.proposal_state as string)).toBe('rolled_back');
  });

  it('refuses a rollback to a version whose bytes no longer verify', async () => {
    const h = harness();
    const r = await ready(h, 6001);
    const activated = await activate(r, 'integrity-1');
    const activationId = (activated.json.record as { activation_id: string }).activation_id;
    h.sqlite.prepare('UPDATE neuromesh_organization_versions SET payload = ? WHERE version_id = ?')
      .run(JSON.stringify({ units: [{ unit_id: 'tampered', teams: [] }] }), r.parent_version_id);
    const refused = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollback`, {
      actor: { kind: 'human', id: 'owner' },
      reason: 'candidate is slower than baseline',
    }, { 'Idempotency-Key': 'rollback-tampered' });
    expect(refused.status).toBe(400);
    expect((refused.json.error as { message: string }).message).toContain('hash');
    expect((pointer(h).version_id)).toBe((activated.json.record as { candidate_version_id: string }).candidate_version_id);
  });

  it('pauses, resumes and cancels a rollout without moving the active version', async () => {
    const h = harness();
    const r = await ready(h, 7001);
    const activated = await activate(r, 'pause-1');
    const activationId = (activated.json.record as { activation_id: string }).activation_id;
    const active = pointer(h);
    const paused = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/pause`, { actor: { kind: 'human', id: 'owner' }, reason: 'incident review' });
    expect(paused.status).toBe(200);
    expect((paused.json.record as { status: string }).status).toBe('paused');
    expect(pointer(h)).toEqual(active);
    const resumed = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/resume`, { actor: { kind: 'human', id: 'owner' }, reason: 'review done' });
    expect((resumed.json.record as { status: string }).status).toBe('canary');
    const cancelled = await call(h, 'POST', `/v1/neuromesh/activations/${activationId}/rollout/cancel`, { actor: { kind: 'human', id: 'owner' }, reason: 'stop exposure' });
    expect((cancelled.json.record as { status: string }).status).toBe('cancelled');
    expect(pointer(h)).toEqual(active);
    const history = await call(h, 'GET', '/v1/neuromesh/activations/history');
    expect(history.status).toBe(200);
    expect((history.json.activations as unknown[]).length).toBe(1);
  });
});

/** Pick the first mission in the given cohort (helper keeps the assertions readable). */
function dancers(assignments: { mission: string; cohort: string }[], cohort: string): string {
  return assignments.find((entry) => entry.cohort === cohort)!.mission;
}
