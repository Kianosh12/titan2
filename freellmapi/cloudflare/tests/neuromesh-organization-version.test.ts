/**
 * Stage 5 P1 — active organization resolution in the Worker.
 *
 * Real SQLite behind the Worker's D1-shaped adapter with the real migrations, and
 * the real `runMission` through `handleNeuromesh`. Nothing here fakes the store,
 * the SQL or the guarded pointer swap.
 *
 * What the concurrency test can and cannot prove: node:sqlite executes one
 * statement at a time inside this process, so it cannot show two writers racing at
 * the engine level. What it does show is that the decision is a single conditional
 * `UPDATE ... WHERE ... RETURNING` — every competitor reaches that statement with
 * the same expected revision and exactly one gets a row back — and that no
 * read-then-write in `activate` can be tricked by an interleaved call.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import {
  OrganizationVersionStore,
  organizationFromVersion,
  resolveMissionOrganization,
} from '../src/neuromesh/organization-version';
import { TEAM_CATALOG } from '../src/neuromesh/catalog';
import { cognitiveOrganization } from '../src/neuromesh/cognitive/brains';
import { SqliteD1 } from './fixtures/d1-sqlite';

function migration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
}

interface Counters {
  pointerReads: number;
}

/**
 * The Library module is outside this package's root, so vitest may load it once
 * for the test graph and once for the source graph; `instanceof` would then fail
 * on a correct error. The name and code are the contract, so assert those.
 */
function isOrganizationVersionError(error: unknown, code?: string): boolean {
  const typed = error as Error & { code?: string };
  return typed instanceof Error
    && typed.name === 'OrganizationVersionError'
    && (code === undefined || typed.code === code);
}

function counting(fixture: SqliteD1, counters?: Counters): D1Database {
  return {
    prepare(sql: string) {
      if (counters && /^\s*select/i.test(sql) && /neuromesh_organization_active/.test(sql)) {
        counters.pointerReads += 1;
      }
      return fixture.prepare(sql);
    },
    batch: (statements: never[]) => fixture.batch(statements),
    exec: (sql: string) => fixture.exec(sql),
  } as unknown as D1Database;
}

interface Harness {
  db: D1Database;
  sqlite: SqliteD1;
  store: NeuromeshStore;
}

async function freshDb(options: { withOrganizations?: boolean; counters?: Counters } = {}): Promise<Harness> {
  const sqlite = new SqliteD1();
  await sqlite.exec(migration('0008_neuromesh.sql'));
  // The Agent Pro launch/resume gates fail closed without the durable budget
  // ledger, so the fixture applies the migration the production schema has.
  await sqlite.exec(migration('0017_mission_budget_ledger.sql'));
  // The launch runs under the durable execution lease (S4.2), which fails
  // closed when its table is missing.
  await sqlite.exec(migration('0018_mission_execution_lease.sql'));
  if (options.withOrganizations !== false) await sqlite.exec(migration('0012_stage5_evolution.sql'));
  const db = counting(sqlite, options.counters);
  return { db, sqlite, store: new NeuromeshStore(db) };
}

function row<T>(sqlite: SqliteD1, sql: string, ...params: unknown[]): T | undefined {
  return sqlite.db.prepare(sql).get(...(params as never[])) as T | undefined;
}

/** The organization document shape the composer writes: one unit, every catalogued team. */
function organizationDocument(overrides: { drop?: string; enabled?: boolean } = {}): Record<string, unknown> {
  return {
    revision: 2,
    default_route: null,
    units: [
      {
        unit_id: 'neuromesh-core',
        title: 'NeuroMesh Core',
        enabled: true,
        teams: TEAM_CATALOG.filter((team) => team.key !== overrides.drop).map((team) => ({
          domain: team.domain,
          title: team.title,
          enabled: overrides.enabled ?? true,
          route: null,
          analysis_level: null,
        })),
      },
    ],
  };
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function deps(launch: NeuromeshDeps['launch'], learningDb: unknown, pending: Promise<unknown>[] = []): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch,
    learningDb: learningDb as NeuromeshDeps['learningDb'],
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
}

function sse(...frames: { type: string; data: Record<string, unknown> }[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const completedRun = () => sse(
  { type: 'run_started', data: { run_id: 'run-org-1' } },
  {
    type: 'planning_completed',
    data: { plan: { objective: 'probe', tasks: [] }, tasks: [{ task_id: 't1', status: 'planned' }] },
  },
  { type: 'task_completed', data: { task_id: 't1', status: 'completed', artifact: 'pong' } },
  { type: 'verification_completed', data: { task_id: 't1', status: 'verified', evidence: { ok: true } } },
  {
    type: 'run_final',
    data: {
      status: 'completed',
      summary: 'done',
      plan: { objective: 'probe', mode: 'single_agent', direct_response: null, tasks: [] },
      task_results: [{ task_id: 't1', status: 'completed' }],
      review: { verdict: 'approved', reasons: [], review_received: true },
      verification: { ok: true, passed: 1, failed: 0 },
      mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
    },
  },
);

function createRequest(objective: string): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective, mode: 'pro', acceptance_criteria: ['the probe answer is returned'] }),
  });
}

async function organizationEvents(db: D1Database, missionId: string) {
  const events = await new NeuromeshStore(db).events(missionId, 0, 500);
  return events
    .filter((event) => event.kind === 'organization.resolved' || event.kind === 'organization.unavailable')
    .map((event) => ({ kind: event.kind, payload: event.payload as Record<string, unknown> }));
}

describe('OrganizationVersionStore', () => {
  it('resolves the canonical organization on a database with no activation', async () => {
    const { db } = await freshDb();
    const resolved = await new OrganizationVersionStore(db).resolve();
    expect(resolved.version.source).toBe('canonical');
    expect(resolved.version.revision).toBe(0);
    expect(resolved.fallback?.reason).toBe('no_active_version');
    expect(resolved.version.shape.teams.length).toBe(11);
    expect(resolved.version.shape.specialty_count).toBe(119);
  });

  it('activates a valid snapshot and resolves it back with its identity', async () => {
    const { db, sqlite } = await freshDb();
    const store = new OrganizationVersionStore(db, () => '2026-12-10T01:00:00.000Z');
    const activated = await store.activate({ expected_revision: 0, payload: organizationDocument() });
    expect(activated.revision).toBe(1);

    const resolved = await store.resolve();
    expect(resolved.fallback).toBeNull();
    expect(resolved.version.version_id).toBe(activated.version_id);
    expect(resolved.version.source).toBe('persisted');
    expect(resolved.version.revision).toBe(1);
    expect(resolved.version.activated_at).toBe('2026-12-10T01:00:00.000Z');
    expect(resolved.version.digest).toMatch(/^[0-9a-f]{64}$/);

    expect(row<{ version_id: string; revision: number }>(
      sqlite,
      'SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1',
    )).toEqual({ version_id: activated.version_id, revision: 1 });
  });

  it('refuses an activated organization that is not the canonical shape', async () => {
    const { db, sqlite } = await freshDb();
    const store = new OrganizationVersionStore(db);
    const refusal = await store
      .activate({ expected_revision: 0, payload: organizationDocument({ drop: 'network' }) })
      .catch((error: unknown) => error);
    expect(isOrganizationVersionError(refusal, 'shape_mismatch')).toBe(true);

    const stored = row<{ n: number }>(sqlite, 'SELECT COUNT(*) AS n FROM neuromesh_organization_versions');
    expect(stored?.n).toBe(0);
    // The refusal lands before any write: no pointer row is even seeded.
    const pointer = row<{ revision: number }>(sqlite, 'SELECT revision FROM neuromesh_organization_active WHERE id = 1');
    expect(pointer?.revision ?? 0).toBe(0);
  });

  it('rejects an activation whose expected revision is stale', async () => {
    const { db } = await freshDb();
    const store = new OrganizationVersionStore(db);
    const first = await store.activate({ expected_revision: 0, payload: organizationDocument() });
    const refusal = await store
      .activate({ expected_revision: 0, payload: organizationDocument({ enabled: false }) })
      .catch((error: unknown) => error);
    expect(isOrganizationVersionError(refusal, 'revision_conflict')).toBe(true);
    expect((refusal as Error).message).toMatch(/revision 0 is no longer active/);
    const resolved = await store.resolve();
    expect(resolved.version.version_id).toBe(first.version_id);
  });

  it('lets exactly one of many competing activations become active', async () => {
    const { db, sqlite } = await freshDb();
    const store = new OrganizationVersionStore(db);
    const competitors = Array.from({ length: 6 }, () => ({
      expected_revision: 0,
      payload: organizationDocument(),
    }));
    const results = await Promise.allSettled(competitors.map((input) => store.activate(input)));
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(5);
    for (const result of rejected) {
      expect(isOrganizationVersionError((result as PromiseRejectedResult).reason, 'revision_conflict')).toBe(true);
    }

    const winner = (fulfilled[0] as PromiseFulfilledResult<{ version_id: string }>).value;
    expect(row<{ version_id: string; revision: number }>(
      sqlite,
      'SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1',
    )).toEqual({ version_id: winner.version_id, revision: 1 });
    const resolved = await store.resolve();
    expect(resolved.version.version_id).toBe(winner.version_id);
  });

  it('keeps competing activations from both becoming active after a read', async () => {
    const { db, sqlite } = await freshDb();
    const store = new OrganizationVersionStore(db);
    await store.activate({ expected_revision: 0, payload: organizationDocument() });
    // Both competitors read the same active revision, as a UI would.
    const active = row<{ revision: number }>(sqlite, 'SELECT revision FROM neuromesh_organization_active WHERE id = 1');
    expect(active?.revision).toBe(1);
    const results = await Promise.allSettled([
      store.activate({ expected_revision: 1, payload: organizationDocument() }),
      store.activate({ expected_revision: 1, payload: organizationDocument({ enabled: false }) }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(row<{ revision: number }>(sqlite, 'SELECT revision FROM neuromesh_organization_active WHERE id = 1')?.revision).toBe(2);
  });
});

describe('invalid snapshots never enter runtime', () => {
  function writeStoredRow(
    sqlite: SqliteD1,
    overrides: { payload?: string; digest?: string; schema?: number; revision?: number } = {},
  ): string {
    const version_id = 'orgv_tampered0000000000000000000000';
    const revision = overrides.revision ?? 1;
    sqlite.db
      .prepare(
        `INSERT INTO neuromesh_organization_versions
           (version_id, revision, source, schema_version, digest, teams, specialty_count, payload, activated_at)
         VALUES (?, ?, 'persisted', ?, ?, ?, 119, ?, '2026-12-10T00:00:00.000Z')`,
      )
      .run(
        version_id,
        revision,
        overrides.schema ?? 1,
        overrides.digest ?? 'not-the-document-digest',
        JSON.stringify(TEAM_CATALOG.map((team) => team.key)),
        overrides.payload ?? JSON.stringify(organizationDocument()),
      );
    sqlite.db
      .prepare(
        `INSERT INTO neuromesh_organization_active (id, version_id, revision, updated_at)
         VALUES (1, ?, ?, '2026-12-10T00:00:00.000Z')
         ON CONFLICT (id) DO UPDATE SET version_id = excluded.version_id, revision = excluded.revision`,
      )
      .run(version_id, revision);
    return version_id;
  }

  it('falls back to canonical when the pinned bytes do not match the digest', async () => {
    const { db, sqlite } = await freshDb();
    const rejected = writeStoredRow(sqlite);
    const resolved = await new OrganizationVersionStore(db).resolve();
    expect(resolved.version.source).toBe('canonical');
    expect(resolved.fallback?.reason).toBe('digest_mismatch');
    expect(resolved.fallback?.rejected_version_id).toBe(rejected);
  });

  it('falls back to canonical when the stored schema is from another version', async () => {
    const { db, sqlite } = await freshDb();
    writeStoredRow(sqlite, { schema: 99 });
    const resolved = await new OrganizationVersionStore(db).resolve();
    expect(resolved.fallback?.reason).toBe('schema_incompatible');
    expect(resolved.version.shape.teams.length).toBe(11);
  });

  it('falls back to canonical when the pinned document is not canonical-shaped', async () => {
    const { db, sqlite } = await freshDb();
    writeStoredRow(sqlite, { payload: JSON.stringify({ units: 'none' }) });
    const resolved = await new OrganizationVersionStore(db).resolve();
    expect(resolved.fallback?.reason).toBe('shape_mismatch');
  });

  it('falls back to canonical when the pointer names a version with no row', async () => {
    const { db, sqlite } = await freshDb();
    sqlite.db
      .prepare(
        `INSERT INTO neuromesh_organization_active (id, version_id, revision, updated_at)
         VALUES (1, 'orgv_missing', 3, '2026-12-10T00:00:00.000Z')`,
      )
      .run();
    const resolved = await new OrganizationVersionStore(db).resolve();
    expect(resolved.fallback?.reason).toBe('snapshot_missing');
  });

  it('reports an unapplied migration instead of throwing on the mission path', async () => {
    const { db } = await freshDb({ withOrganizations: false });
    const state = await resolveMissionOrganization(db);
    expect(state.status).toBe('unavailable');
    if (state.status === 'unavailable') expect(state.code).toBe('migration_not_applied');
  });
});

describe('Brain projection', () => {
  it('stamps the resolved version and keeps the canonical eleven team brains', async () => {
    const { db } = await freshDb();
    const store = new OrganizationVersionStore(db);
    const activated = await store.activate({ expected_revision: 0, payload: organizationDocument() });
    const resolution = await store.resolve();
    const projection = organizationFromVersion(resolution);
    expect(projection.teams.length).toBe(11);
    expect(projection.organization_version.version_id).toBe(activated.version_id);
    expect(projection.organization_evidence).toEqual({
      version_id: resolution.version.version_id,
      revision: 1,
      source: 'persisted',
      digest: resolution.version.digest,
      schema_version: 1,
      teams: cognitiveOrganization().teams.map((brain) => brain.brain_id.replace(/^brn_team_/, '')).sort(),
      specialty_count: 119,
      fallback_reason: null,
      fallback_detail: null,
      rejected_version_id: null,
    });
  });

  it('hands the mission path one evidence object for both the event and the projection', async () => {
    const { db } = await freshDb();
    await new OrganizationVersionStore(db).activate({ expected_revision: 0, payload: organizationDocument() });
    const state = await resolveMissionOrganization(db);
    expect(state.status).toBe('resolved');
    if (state.status !== 'resolved') return;
    expect(state.projection.organization_evidence).toBe(state.evidence);
    expect(state.projection.organization_version.version_id).toBe(state.evidence.version_id);
    expect(state.projection.teams.length).toBe(11);
  });

  it('refuses a version that leaves a team brain uncovered', async () => {
    const { db } = await freshDb();
    const resolution = await new OrganizationVersionStore(db).resolve();
    const shapeMissingOneTeam = {
      ...resolution,
      version: { ...resolution.version, shape: { ...resolution.version.shape, teams: resolution.version.shape.teams.slice(1) } },
    };
    expect(() => organizationFromVersion(shapeMissingOneTeam)).toThrow(/missing team brains/);
  });
});

describe('mission path', () => {
  it('pins one organization version for the whole mission and records it once', async () => {
    const counters: Counters = { pointerReads: 0 };
    const { db, sqlite } = await freshDb({ counters });
    const store = new OrganizationVersionStore(db);
    const activated = await store.activate({ expected_revision: 0, payload: organizationDocument() });
    counters.pointerReads = 0;

    const pending: Promise<unknown>[] = [];
    const api = deps(() => Promise.resolve(completedRun()), db, pending);
    const created = await handleNeuromesh(createRequest('resolve the organization'), db, api);
    expect(created.status).toBe(202);
    const body = (await created.json()) as { mission: { id: string } };
    await Promise.all(pending);

    const events = await organizationEvents(db, body.mission.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('organization.resolved');
    expect(events[0]!.payload).toMatchObject({
      version_id: activated.version_id,
      revision: 1,
      source: 'persisted',
      teams: expect.arrayContaining(['ai', 'architecture', 'backend', 'connector', 'deployment', 'frontend', 'network', 'os', 'quality', 'security', 'test']),
      specialty_count: 119,
      fallback_reason: null,
    });
    // One resolution per mission: a single read of the pointer row.
    expect(counters.pointerReads).toBe(1);

    // A later activation must not rewrite what this mission already recorded.
    await store.activate({ expected_revision: 1, payload: organizationDocument({ enabled: false }) });
    const after = await organizationEvents(db, body.mission.id);
    expect(after).toHaveLength(1);
    expect(after[0]!.payload.version_id).toBe(activated.version_id);

    expect(row<{ status: string }>(sqlite, 'SELECT status FROM neuromesh_missions WHERE id = ?', body.mission.id)?.status)
      .toBe('completed');
  });

  it('keeps the mission runnable and says why when 0012 is missing', async () => {
    const { db } = await freshDb({ withOrganizations: false });
    const pending: Promise<unknown>[] = [];
    const api = deps(() => Promise.resolve(completedRun()), db, pending);
    const created = await handleNeuromesh(createRequest('no migration yet'), db, api);
    expect(created.status).toBe(202);
    const body = (await created.json()) as { mission: { id: string } };
    await Promise.all(pending);

    const events = await organizationEvents(db, body.mission.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('organization.unavailable');
    expect(events[0]!.payload).toMatchObject({ code: 'migration_not_applied' });
  });
});
