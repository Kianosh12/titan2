/**
 * Stage 3 route propagation (regression).
 *
 * Before Stage 3 the mission host computed per-team routes as `modelForDomain`
 * and handed them to the team-run entry point, whose options only ever read
 * `modelForProfile`: every mission therefore ran on the fallback model. This
 * test drives the real runner and asserts what the host actually passes to the
 * Worker seam, and that a revision record reaches the mission event log.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import type { TeamRunLauncher, TeamRunOverrides } from '../src/neuromesh/runner';
import { defaultOrganization } from '../src/neuromesh/organization';
import { routeDomainForSpecialist } from '../src/neuromesh/catalog';
import { NeuromeshStore } from '../src/neuromesh/store';
import type { AdaptiveExecutionOptions } from '../src/agent-core/adaptive-execution';
import type { ExecutionPlan } from '../src/agent-core/contracts';

/** The exact payload a revision hook receives, taken from its own signature. */
type PersistArgs = Parameters<NonNullable<AdaptiveExecutionOptions['persist_revision']>>;
type RevisionRecord = PersistArgs[0];
type ExecutionGraph = PersistArgs[1];

const migration = [
  readFileSync(fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href), 'utf8'),
  // The Agent Pro launch gate fails closed without the durable budget ledger,
  // so the fixture applies the migration the production schema has.
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0017_mission_budget_ledger.sql', import.meta.url).href),
    'utf8',
  ),
  readFileSync(
    fileURLToPath(new URL('../d1/migrations/0018_mission_execution_lease.sql', import.meta.url).href),
    'utf8',
  ),
].join('\n');

const catalogSchema = `
CREATE TABLE IF NOT EXISTS models (
  platform TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active'
);
`;

interface Captured {
  body: Record<string, unknown>;
  overrides: {
    modelForProfile?: (profile: { id: string }) => string | null;
    adaptive?: AdaptiveExecutionOptions;
  };
}

function d1(sqlite: DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const run = () => sqlite.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => sqlite.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ meta: { changes: run().changes } }),
      all: async () => ({ results: sqlite.prepare(positional).all(...(params as never[])) }),
      _execute: run,
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

function completed(): Response {
  return new Response(
    `data: ${JSON.stringify({ type: 'run_final', data: { status: 'completed', summary: 'done', task_results: [] } })}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function harness(): {
  db: D1Database;
  sqlite: DatabaseSync;
  store: NeuromeshStore;
  captured: Captured[];
  deps: NeuromeshDeps;
  pending: Promise<unknown>[];
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migration);
  sqlite.exec(catalogSchema);
  const db = d1(sqlite);
  const store = new NeuromeshStore(db);
  const captured: Captured[] = [];
  const pending: Promise<unknown>[] = [];
  const deps: NeuromeshDeps = {
    cors: { 'access-control-allow-origin': '*' },
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    launch: (async (body: Record<string, unknown>, overrides: unknown) => {
      captured.push({ body, overrides: overrides as Captured['overrides'] });
      return completed();
    }) as TeamRunLauncher,
    // The creation run is fire-and-forget in production; the fixture keeps it
    // so a test can await the launch instead of racing it.
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
  };
  return { db, sqlite, store, captured, deps, pending };
}

async function createMission(h: ReturnType<typeof harness>, organization: unknown): Promise<string> {
  h.sqlite
    .prepare('INSERT INTO neuromesh_organization (id, revision, document, updated_at) VALUES (1, 1, ?, ?)')
    .run(JSON.stringify(organization), new Date().toISOString());
  const request = new Request('http://worker.test/v1/neuromesh/missions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective: 'route the mission', mode: 'pro', acceptance_criteria: ['the answer is returned'] }),
  });
  const response = await handleNeuromesh(request, h.db, h.deps);
  expect(response.status).toBe(202);
  const body = (await response.json()) as { mission?: { id?: string } };
  // The launch is fire-and-forget; await it so the capture is not a race.
  await Promise.all(h.pending);
  return body.mission?.id ?? '';
}

describe('Stage 3 route propagation', () => {
  it('resolves a specialist route from its canonical team through modelForProfile', async () => {
    const h = harness();
    const testDomain = routeDomainForSpecialist('qa_engineer');
    expect(testDomain).not.toBeNull();
    const document = defaultOrganization(['freepi:particle', 'freepi:glm-5.3-flash']);
    document.units = document.units.map((unit) => ({
      ...unit,
      teams: unit.teams.map((team) => (team.domain === testDomain ? { ...team, route: 'freepi:glm-5.3-flash' } : team)),
    }));
    await createMission(h, document);

    expect(h.captured).toHaveLength(1);
    const overrides = h.captured[0]?.overrides ?? {};
    expect(typeof overrides.modelForProfile).toBe('function');
    expect(overrides.modelForProfile?.({ id: 'qa_engineer' })).toBe('freepi:glm-5.3-flash');
    // A team without its own route keeps the run-level model (null override).
    expect(overrides.modelForProfile?.({ id: 'backend_engineer' })).toBeNull();
    // The old, silently-dropped name must be gone from the seam.
    expect(overrides).not.toHaveProperty('modelForDomain');
  });

  it('hands the mission an adaptive configuration whose revision persists to the event log', async () => {
    const h = harness();
    const testDomain = routeDomainForSpecialist('qa_engineer');
    const document = defaultOrganization(['freepi:particle', 'freepi:glm-5.3-flash']);
    document.units = document.units.map((unit) => ({
      ...unit,
      teams: unit.teams.map((team) => (team.domain === testDomain ? { ...team, route: 'freepi:glm-5.3-flash' } : team)),
    }));

    // The engine persists a revision while the run is live, i.e. under the
    // attempt's lease. The stub launcher stands in for that call so the hook
    // runs inside the run instead of after it released ownership.
    const inner = h.deps.launch;
    let revision: RevisionRecord | null = null;
    h.deps.launch = (async (body: Record<string, unknown>, overrides?: TeamRunOverrides) => {
      const response = await inner(body, overrides);
      const adaptive = h.captured.at(-1)?.overrides.adaptive;
      const mission_id = adaptive?.mission_id ?? '';
      const created_at = new Date().toISOString();
      revision = {
        contract_version: '1.0.0',
        revision_id: `${mission_id}:v2`,
        mission_id,
        graph_version: 2,
        parent_version: 1,
        trigger: 'capability_failure',
        reason: 'task t1 failed; reassigned',
        evidence_ids: ['task:t1:failed:attempt1'],
        added: [],
        removed: [],
        modified: [],
        reassigned: ['t1'],
        preserved_completed: [],
        signature: 'sig',
        created_at,
      };
      const plan: ExecutionPlan = {
        objective: 'x',
        mode: 'team_workflow',
        direct_response: null,
        synthesis_agent: 'project_manager',
        tasks: [],
      };
      const graph: ExecutionGraph = {
        contract_version: '1.0.0',
        mission_id,
        graph_version: 2,
        parent_version: 1,
        nodes: [],
        created_at,
      };
      await adaptive?.persist_revision?.(revision, graph, plan);
      return response;
    }) as TeamRunLauncher;

    const missionId = await createMission(h, document);

    const adaptive = h.captured[0]?.overrides.adaptive;
    expect(adaptive?.mission_id).toBe(missionId);
    expect(adaptive?.route_candidates?.map((candidate) => candidate.model_id)).toContain('freepi:glm-5.3-flash');
    expect(adaptive?.revision_policy?.max_revisions).toBe(3);

    const events = await h.store.events(missionId, 0, 200);
    const revised = events.filter((event) => event.kind === 'plan.revised');
    expect(revised).toHaveLength(1);
    expect((revised[0]?.payload as { revision_id?: string })?.revision_id).toBe(`${missionId}:v2`);
    expect(revision).not.toBeNull();
  });
});
