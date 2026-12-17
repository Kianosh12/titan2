/**
 * Stage 5 P2 — evolution control plane on real SQLite with the real migrations.
 *
 * These tests run the plane end to end against the actual D1 DDL: mission
 * evidence in, diagnoses and competing proposals out, lineage persisted, and the
 * active organization untouched. The gates are checked from the store's bytes,
 * not from a mock's call log.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EvolutionPlane } from '../src/neuromesh/evolution-plane';
import { EvolutionStore } from '../src/neuromesh/evolution-store';
import { OrganizationVersionStore } from '../src/neuromesh/organization-version';
import { SqliteD1 } from './fixtures/d1-sqlite';

const CLOCK = '2026-12-10T22:50:00.000Z';

function migration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
}

async function freshDb(): Promise<SqliteD1> {
  const sqlite = new SqliteD1();
  await sqlite.exec(migration('0001_missions.sql'));
  await sqlite.exec(migration('0002_mission_recovery.sql'));
  await sqlite.exec(migration('0012_stage5_evolution.sql'));
  await sqlite.exec(migration('0013_stage5_evolution_plane.sql'));
  return sqlite;
}

function planeFor(sqlite: SqliteD1, clock = CLOCK): EvolutionPlane {
  return new EvolutionPlane({ db: sqlite as never, now: () => clock });
}

interface SeedTask {
  mission_id: string;
  task_id: string;
  status: 'completed' | 'failed';
  agent_id?: string | null;
  tools?: string[];
  duration_ms?: number;
  evidence_level?: 'verified' | 'claimed';
}

/**
 * Seed missions, tasks, attempts and evidence the way the orchestrator writes
 * them, so the reader exercises the same tables a live mission fills.
 */
async function seed(sqlite: SqliteD1, tasks: readonly SeedTask[]): Promise<void> {
  for (const task of tasks) {
    await sqlite.db.prepare(
      `INSERT INTO missions (mission_id, objective, status, created_at, updated_at)
       VALUES (?, ?, 'failed', ?, ?) ON CONFLICT(mission_id) DO NOTHING`,
    ).run(task.mission_id, `objective ${task.mission_id}`, CLOCK, CLOCK);
    await sqlite.db.prepare(
      `INSERT INTO mission_task_state (mission_id, plan_version, task_id, agent_id, status, attempts, tools_used, updated_at)
       VALUES (?, 1, ?, ?, ?, 1, ?, ?)`,
    ).run(task.mission_id, task.task_id, task.agent_id ?? 'backend.api', task.status, JSON.stringify(task.tools ?? ['cap.deploy']), CLOCK);
    await sqlite.db.prepare(
      `INSERT INTO mission_attempts (mission_id, plan_version, task_id, attempt_no, agent_id, status, duration_ms, started_at, finished_at)
       VALUES (?, 1, ?, 1, ?, ?, ?, ?, ?)`,
    ).run(task.mission_id, task.task_id, task.agent_id ?? 'backend.api', task.status === 'failed' ? 'failed' : 'completed', task.duration_ms ?? 1000, CLOCK, CLOCK);
    await sqlite.db.prepare(
      `INSERT INTO mission_evidence (mission_id, plan_version, criterion_id, task_id, kind, tool_id, detail, created_at)
       VALUES (?, 1, ?, ?, ?, ?, '{}', ?)`,
    ).run(
      task.mission_id,
      `crit_${task.task_id}`,
      task.task_id,
      task.evidence_level === 'claimed' ? 'tool_execution' : 'review',
      'cap.deploy',
      CLOCK,
    );
  }
}

async function activeRevision(sqlite: SqliteD1): Promise<number> {
  const versions = new OrganizationVersionStore(sqlite as never, () => CLOCK);
  return (await versions.resolve()).version.revision;
}

async function confirmedDiagnosis(plane: EvolutionPlane, sqlite: SqliteD1) {
  await seed(sqlite, [
    { mission_id: 'msn_one', task_id: 'tsk_1', status: 'failed' },
    { mission_id: 'msn_two', task_id: 'tsk_2', status: 'failed' },
  ]);
  const diagnosed = await plane.diagnoseNow();
  if (diagnosed.status !== 'ok') throw new Error(`diagnose failed: ${diagnosed.status}`);
  const confirmed = diagnosed.value.diagnoses.find((diagnosis) => diagnosis.status === 'confirmed');
  if (!confirmed) throw new Error('expected a confirmed diagnosis');
  return { diagnosed: diagnosed.value, confirmed };
}

describe('evolution plane on D1', () => {
  it('diagnoses a repeat failure across missions and stores it idempotently', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { diagnosed, confirmed } = await confirmedDiagnosis(plane, sqlite);
    expect(diagnosed.observations).toBeGreaterThan(0);
    expect(diagnosed.stored).toBeGreaterThan(0);
    expect(confirmed.confidence.independent_origins).toBe(2);

    const again = await plane.diagnoseNow();
    expect(again.status).toBe('ok');
    if (again.status === 'ok') expect(again.value.stored).toBe(0);
    const stored = await new EvolutionStore(sqlite as never).listDiagnoses();
    expect(stored.filter((diagnosis) => diagnosis.diagnosis_id === confirmed.diagnosis_id)).toHaveLength(1);
  });

  it('stores insufficient data as a finding and builds no proposal on it', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    await seed(sqlite, [{ mission_id: 'msn_one', task_id: 'tsk_1', status: 'failed' }]);
    const diagnosed = await plane.diagnoseNow();
    if (diagnosed.status !== 'ok') throw new Error(diagnosed.status);
    const capability = diagnosed.value.diagnoses.find((diagnosis) => diagnosis.subject.id === 'cap.deploy');
    expect(capability?.status).toBe('insufficient_data');
    const proposed = await plane.proposeNow(capability!.diagnosis_id);
    expect(proposed.status).toBe('invalid_request');
  });

  it('generates competing proposals, compares them, and leaves the active organization alone', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const before = await activeRevision(sqlite);

    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(`${proposed.status}`);
    expect(proposed.value.proposals.length).toBeGreaterThanOrEqual(3);
    expect(proposed.value.evaluations).toHaveLength(proposed.value.proposals.length);
    expect(proposed.value.comparison.activation).toBe('requires_human_authorization');
    expect(proposed.value.comparison.rejected.length).toBeGreaterThan(0);
    for (const proposal of proposed.value.proposals) {
      expect(proposal.parent_organization_version).toBeTruthy();
      expect(proposal.state).toBe('proposed');
    }
    expect(await activeRevision(sqlite)).toBe(before);

    const storedDiagnosis = await new EvolutionStore(sqlite as never).getDiagnosis(confirmed.diagnosis_id);
    expect(storedDiagnosis?.status).toBe('confirmed');
    const comparison = await new EvolutionStore(sqlite as never).getComparison(proposed.value.comparison.comparison_id);
    expect(comparison?.recommended_proposal_id).toBe(proposed.value.comparison.recommended_proposal_id);
  });

  it('is idempotent under duplicate delivery of a proposal set', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const first = await plane.proposeNow(confirmed.diagnosis_id);
    const second = await plane.proposeNow(confirmed.diagnosis_id);
    if (first.status !== 'ok' || second.status !== 'ok') throw new Error('proposal set failed');
    expect(second.value.proposals.map((proposal) => proposal.proposal_id).sort())
      .toEqual(first.value.proposals.map((proposal) => proposal.proposal_id).sort());
    const proposals = await new EvolutionStore(sqlite as never).listProposals({ diagnosis_id: confirmed.diagnosis_id });
    expect(proposals).toHaveLength(first.value.proposals.length);
  });

  it('supersedes an older open proposal and keeps the reason', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const store = new EvolutionStore(sqlite as never);
    const older = { ...proposed.value.proposals[0]!, proposal_id: 'prop_older_candidate', created_at: '2026-12-10T22:00:00.000Z' };
    expect((await store.recordProposal(older, older.parent_organization_version)).status).toBe('ok');

    const regenerated = await plane.proposeNow(confirmed.diagnosis_id);
    if (regenerated.status !== 'ok') throw new Error(regenerated.status);
    expect(regenerated.value.superseded).toContain('prop_older_candidate');

    const superseded = await store.getProposal('prop_older_candidate');
    expect(superseded?.state).toBe('superseded');
    const transitions = await store.listTransitions('prop_older_candidate');
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.to).toBe('superseded');
    expect(transitions[0]?.reason).toContain('superseded by');
  });

  it('refuses a proposal recorded against another parent organization', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const store = new EvolutionStore(sqlite as never);
    const proposal = proposed.value.proposals[0]!;
    const outcome = await store.recordProposal({ ...proposal, proposal_id: 'prop_other_parent' }, 'orgv_not_the_parent');
    expect(outcome.status).toBe('parent_version_conflict');
    expect(await store.getProposal('prop_other_parent')).toBeNull();
  });

  it('refuses authorization from a system actor and activation without an allowing policy', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const proposal = proposed.value.proposals.find((candidate) => candidate.kind === 'add_skill') ?? proposed.value.proposals[0]!;

    for (const to of ['evaluated', 'simulated', 'validated', 'awaiting_authorization'] as const) {
      const moved = await plane.transitionNow(proposal.proposal_id, {
        to,
        actor: { kind: 'system', id: 'evolution-control-plane' },
        reason: `gate ${to} passed`,
      });
      expect(moved.status).toBe('ok');
    }

    const selfAuthorized = await plane.decideNow(proposal.proposal_id, {
      decision: 'authorize',
      actor: { kind: 'system', id: 'evolution-control-plane' },
      grant: { scope: 'activation', granted_by: 'owner', granted_at: CLOCK, reason: 'test' },
      reason: 'a model authorizing itself',
    });
    expect(selfAuthorized.status).toBe('authorization_required');

    const noGrant = await plane.decideNow(proposal.proposal_id, {
      decision: 'authorize',
      actor: { kind: 'human', id: 'owner' },
      reason: 'no grant attached',
    });
    expect(noGrant.status).toBe('authorization_required');

    const authorized = await plane.decideNow(proposal.proposal_id, {
      decision: 'authorize',
      actor: { kind: 'human', id: 'owner' },
      grant: { scope: 'activation', granted_by: 'owner', granted_at: CLOCK, reason: 'reviewed' },
      reason: 'reviewed and approved',
    });
    expect(authorized.status).toBe('ok');

    const activation = await plane.transitionNow(proposal.proposal_id, {
      to: 'activated',
      actor: { kind: 'human', id: 'owner' },
      reason: 'activate the approved change',
    });
    expect(activation.status).toBe('authorization_required');
    if (activation.status === 'authorization_required') {
      expect(activation.message).toContain('does not permit activation');
    }
    const stored = await new EvolutionStore(sqlite as never).getProposal(proposal.proposal_id);
    expect(stored?.state).toBe('authorized');
  });

  it('records a rejection and keeps its reason in lineage', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const proposal = proposed.value.proposals[0]!;
    const rejected = await plane.decideNow(proposal.proposal_id, {
      decision: 'reject',
      actor: { kind: 'human', id: 'owner' },
      reason: 'evidence is too thin for a structural change',
    });
    expect(rejected.status).toBe('ok');
    const store = new EvolutionStore(sqlite as never);
    const lineage = await store.lineage(proposal.proposal_id);
    expect(lineage?.state).toBe('rejected');
    expect(lineage?.transitions[0]?.reason).toContain('too thin');
    expect(lineage?.decisions[0]?.decision).toBe('reject');
  });

  it('lets exactly one of two competing transitions win', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const proposal = proposed.value.proposals[0]!;

    const [left, right] = await Promise.all([
      plane.transitionNow(proposal.proposal_id, { to: 'evaluated', actor: { kind: 'system', id: 'plane-a' }, reason: 'gate' }),
      plane.transitionNow(proposal.proposal_id, { to: 'simulated', actor: { kind: 'system', id: 'plane-b' }, reason: 'gate' }),
    ]);
    const outcomes = [left.status, right.status].sort();
    expect(outcomes).toEqual(['conflict', 'ok']);
    const transitions = await new EvolutionStore(sqlite as never).listTransitions(proposal.proposal_id);
    expect(transitions).toHaveLength(1);
  });

  it('treats a replayed transition id as a duplicate, not a second move', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const proposal = proposed.value.proposals[0]!;
    const store = new EvolutionStore(sqlite as never);
    const first = await plane.transitionNow(proposal.proposal_id, {
      to: 'evaluated',
      actor: { kind: 'system', id: 'plane' },
      reason: 'gate',
    });
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;
    const replayed = await store.appendTransition(proposal, first.value.transition, proposal.revision);
    expect(replayed.status).toBe('duplicate');
    const transitions = await store.listTransitions(proposal.proposal_id);
    expect(transitions).toHaveLength(1);
  });

  it('recovers the same lineage and state after a restart', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const { confirmed } = await confirmedDiagnosis(plane, sqlite);
    const proposed = await plane.proposeNow(confirmed.diagnosis_id);
    if (proposed.status !== 'ok') throw new Error(proposed.status);
    const proposal = proposed.value.proposals[0]!;
    await plane.transitionNow(proposal.proposal_id, { to: 'evaluated', actor: { kind: 'system', id: 'plane' }, reason: 'gate' });

    // A new plane and store over the same database: no in-memory state survives.
    const restarted = planeFor(sqlite);
    const view = await restarted.proposalView(proposal.proposal_id);
    expect(view.status).toBe('ok');
    if (view.status !== 'ok') return;
    expect(view.value.proposal.state).toBe('evaluated');
    expect(view.value.transitions).toHaveLength(1);
    expect(view.value.lineage?.parent_organization_version).toBe(proposal.parent_organization_version);
    const restored = await restarted.listProposals(confirmed.diagnosis_id);
    expect(restored.status).toBe('ok');
    if (restored.status === 'ok') expect(restored.value).toHaveLength(proposed.value.proposals.length);
  });

  it('evaluates a supplied candidate organization without touching the active one', async () => {
    const sqlite = await freshDb();
    const plane = planeFor(sqlite);
    const before = await activeRevision(sqlite);
    const canonical = await plane.activeParent();

    const valid = await plane.evaluateCandidate({ revision: canonical.revision + 1, payload: canonical.payload });
    expect(valid.status).toBe('ok');
    if (valid.status === 'ok') {
      expect(valid.value.status).toBe('valid');
      expect(valid.value.team_count).toBe(11);
      expect(valid.value.specialty_count).toBe(119);
    }

    const forged = await plane.evaluateCandidate({
      revision: canonical.revision + 1,
      payload: { units: [{ teams: [{ domain: 'not-a-team' }] }] },
    });
    expect(forged.status).toBe('ok');
    if (forged.status === 'ok') expect(forged.value.status).toBe('invalid');

    expect(await activeRevision(sqlite)).toBe(before);
  });

  it('reports migration_not_applied instead of pretending the plane works', async () => {
    const sqlite = new SqliteD1();
    await sqlite.exec(migration('0001_missions.sql'));
    await sqlite.exec(migration('0002_mission_recovery.sql'));
    const plane = planeFor(sqlite);
    const diagnosed = await plane.diagnoseNow();
    expect(diagnosed.status).toBe('unavailable');
    if (diagnosed.status === 'unavailable') expect(diagnosed.code).toBe('migration_not_applied');
    expect(await new EvolutionStore(sqlite as never).available()).toBe(false);

    // Reads and the other writes degrade the same way: a client gets a typed
    // 503 at the route, never a raw D1 "no such table" failure.
    for (const outcome of [
      await plane.listProposals(),
      await plane.proposalView('prop_missing'),
      await plane.decideNow('prop_missing', {
        decision: 'authorize',
        actor: { kind: 'human', id: 'ops' },
        reason: 'unapplied',
      }),
      await plane.transitionNow('prop_missing', {
        to: 'evaluated',
        actor: { kind: 'human', id: 'ops' },
        reason: 'unapplied',
      }),
    ]) {
      expect(outcome.status).toBe('unavailable');
      if (outcome.status === 'unavailable') expect(outcome.code).toBe('migration_not_applied');
    }
  });
});
