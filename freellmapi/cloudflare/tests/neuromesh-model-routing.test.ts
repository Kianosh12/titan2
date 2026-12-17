/**
 * Agent Pro provider routing and failure reporting.
 *
 * The handler, the store, the SQL and the runner are the production ones;
 * storage is a real SQLite database behind a D1-shaped adapter with the real
 * 0008 migration plus the `models`/`api_keys` tables the catalog reads. The
 * team-run entry point (`deps.launch`) is the Worker's own seam, so the model
 * the mission is launched with and the frames the runner mirrors are the real
 * production path.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import { publicFailure } from '../src/neuromesh/runner';
import { defaultOrganization, type OrganizationDocument } from '../src/neuromesh/organization';
import { NeuromeshStore, type MissionRecord } from '../src/neuromesh/store';
import { FREEPI_COMPOSER_MODELS } from '../src/providers/freepi';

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

/** The catalog reads these; the Worker's own pool migrations live outside the snapshot. */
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
CREATE TABLE IF NOT EXISTS rate_limit_cooldowns (
  platform TEXT NOT NULL,
  key_id INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);
`;

function d1(db: Database.Database): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const execute = () => db.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: execute().changes } }),
      all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      _execute: () => ({ success: true, meta: { changes: execute().changes } }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

const FREEPI_ROUTES = FREEPI_COMPOSER_MODELS.map((model) => model.route);

interface Harness {
  db: D1Database;
  store: NeuromeshStore;
  sqlite: Database.Database;
  deps: NeuromeshDeps;
  launched: Record<string, unknown>[];
  pending: Promise<unknown>[];
}

function harness(options: {
  frames?: (body: Record<string, unknown>) => Response;
  freepiConnected?: boolean;
  freepiCli?: boolean;
  models?: { platform: string; model_id: string; display_name?: string }[];
  keys?: string[];
  organization?: OrganizationDocument;
}): Harness {
  const sqlite = new Database(':memory:');
  sqlite.exec(migration);
  sqlite.exec(catalogSchema);
  for (const model of options.models ?? []) {
    sqlite
      .prepare('INSERT INTO models (platform, model_id, display_name, enabled) VALUES (?, ?, ?, 1)')
      .run(model.platform, model.model_id, model.display_name ?? model.model_id);
  }
  for (const platform of options.keys ?? []) {
    sqlite.prepare("INSERT INTO api_keys (platform, key, enabled, status) VALUES (?, 'fixture', 1, 'active')").run(platform);
  }
  if (options.organization) {
    sqlite
      .prepare('INSERT INTO neuromesh_organization (id, revision, document, updated_at) VALUES (1, 1, ?, ?)')
      .run(JSON.stringify(options.organization), new Date().toISOString());
  }
  const db = d1(sqlite);
  const store = new NeuromeshStore(db);
  const launched: Record<string, unknown>[] = [];
  const pending: Promise<unknown>[] = [];
  const frames = options.frames ?? (() => completed());
  const deps: NeuromeshDeps = {
    cors: { 'access-control-allow-origin': '*' },
    freepi: {
      connected: options.freepiConnected ?? true,
      cli: options.freepiCli === false
        ? null
        : { ready: true, cli_running: true, tmux_session: true },
    },
    launch: async (body) => {
      launched.push(body);
      return frames(body);
    },
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
  return { db, store, sqlite, deps, launched, pending };
}

function sse(...frames: { type: string; data: Record<string, unknown> }[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function completed(): Response {
  return sse(
    { type: 'run_started', data: { run_id: 'run-ok' } },
    {
      type: 'run_final',
      data: {
        result: {
          run_id: 'run-ok',
          status: 'completed',
          tasks: [],
          mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
        },
      },
    },
  );
}

const BASE = 'http://worker.test';

function createRequest(body: Record<string, unknown>): Request {
  return new Request(`${BASE}/v1/neuromesh/missions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ objective: 'route the mission', mode: 'pro', ...body }),
  });
}

async function create(
  h: Harness,
  body: Record<string, unknown>,
): Promise<{ status: number; body: { mission?: MissionRecord; error?: { code?: string; message?: string } } }> {
  const response = await handleNeuromesh(createRequest(body), h.db, h.deps);
  const parsed = (await response.json()) as {
    mission?: MissionRecord;
    error?: { code?: string; message?: string };
  };
  await Promise.all(h.pending);
  return { status: response.status, body: parsed };
}

const cerebrasModel = { platform: 'cerebras', model_id: 'gpt-oss-120b' };
const groqModel = { platform: 'groq', model_id: 'gpt-oss-20b' };

/** The canonical document the composer itself writes, with overrides applied. */
function organization(overrides: { default_route?: string; teamRoute?: { domain: string; route: string } }): OrganizationDocument {
  const document = defaultOrganization([...FREEPI_ROUTES, 'gpt-oss-120b', 'gpt-oss-20b']);
  if (overrides.default_route !== undefined) document.default_route = overrides.default_route;
  if (overrides.teamRoute) {
    document.units = document.units.map((unit) => ({
      ...unit,
      teams: unit.teams.map((team) =>
        team.domain === overrides.teamRoute?.domain ? { ...team, route: overrides.teamRoute.route } : team,
      ),
    }));
  }
  return document;
}

describe('Agent Pro provider routing', () => {
  for (const route of FREEPI_ROUTES) {
    it(`launches a mission on the selected FreePi model '${route}'`, async () => {
      const h = harness({ models: [cerebrasModel, groqModel], keys: ['groq'] });
      const created = await create(h, { model_route: route, acceptance_criteria: ['the answer is returned'] });
      expect(created.status).toBe(202);
      expect(h.launched).toHaveLength(1);
      expect(h.launched[0]!.model).toBe(route);
      const mission = await h.store.get(created.body.mission?.id ?? '');
      expect(mission?.model_route).toBe(route);
    });
  }

  it("prefers the composer's explicit route over the organization default", async () => {
    const h = harness({
      models: [cerebrasModel, groqModel],
      keys: ['groq'],
      organization: organization({ default_route: 'gpt-oss-20b' }),
    });
    const created = await create(h, { model_route: 'freepi:glm-5.3-flash' });
    expect(created.status).toBe(202);
    expect(h.launched[0]!.model).toBe('freepi:glm-5.3-flash');
  });

  it('uses the organization default when no route is sent', async () => {
    const h = harness({
      models: [groqModel],
      keys: ['groq'],
      organization: organization({ default_route: 'gpt-oss-20b' }),
    });
    const created = await create(h, {});
    expect(created.status).toBe(202);
    expect(h.launched[0]!.model).toBe('gpt-oss-20b');
  });

  it('refuses a selected model whose provider has no usable key, naming the platform', async () => {
    const h = harness({ models: [cerebrasModel, groqModel], keys: ['groq'] });
    const created = await create(h, { model_route: 'gpt-oss-120b' });
    expect(created.status).toBe(400);
    expect(created.body.error?.code).toBe('model_unavailable');
    expect(created.body.error?.message).toContain('cerebras');
    expect(h.launched).toHaveLength(0);
    expect(h.sqlite.prepare('SELECT COUNT(*) AS n FROM neuromesh_missions').get()).toEqual({ n: 0 });
  });

  it('refuses a stale default route that cannot run instead of switching models silently', async () => {
    const h = harness({
      models: [cerebrasModel, groqModel],
      keys: ['groq'],
      organization: organization({ default_route: 'gpt-oss-120b' }),
    });
    const created = await create(h, {});
    expect(created.status).toBe(400);
    expect(created.body.error?.code).toBe('model_unavailable');
    expect(h.launched).toHaveLength(0);
  });

  it('refuses an unknown model route', async () => {
    const h = harness({ models: [groqModel], keys: ['groq'] });
    const created = await create(h, { model_route: 'no-such-model' });
    expect(created.status).toBe(400);
    expect(created.body.error?.code).toBe('invalid_request');
    expect(created.body.error?.message).toContain('unknown model route');
  });

  it('refuses a FreePi route while the CLI is disconnected', async () => {
    const h = harness({ freepiConnected: false, models: [groqModel], keys: ['groq'] });
    const created = await create(h, { model_route: 'freepi:particle' });
    expect(created.status).toBe(400);
    expect(created.body.error?.code).toBe('model_unavailable');
    expect(created.body.error?.message).toContain('FreePi CLI is not connected');
  });

  it('keeps team route settings out of the executed model while storing them', async () => {
    const h = harness({
      models: [cerebrasModel, groqModel],
      keys: ['groq'],
      organization: organization({
        default_route: 'gpt-oss-20b',
        teamRoute: { domain: 'frontend-ui-engineering', route: 'gpt-oss-20b' },
      }),
    });
    const created = await create(h, { model_route: 'freepi:particle', domains: ['frontend-ui-engineering'] });
    expect(created.status).toBe(202);
    expect(h.launched[0]!.model).toBe('freepi:particle');
    const mission = await h.store.get(created.body.mission?.id ?? '');
    expect(mission?.model_route).toBe('freepi:particle');
    expect((mission?.execution.teams as Record<string, string>)['frontend-ui-engineering']).toBe('gpt-oss-20b');
  });

  it('runs every mission autonomously under the execution policy', async () => {
    const granted = harness({ models: [cerebrasModel, groqModel], keys: ['groq'] });
    const withGrant = await create(granted, {
      model_route: 'freepi:particle',
      execution: { allow_sensitive: true, approved_tools: ['terminal_exec', 'read_file'] },
    });
    expect(withGrant.status).toBe(202);
    expect(granted.launched[0]!.policy).toBe('autonomous');
    expect(granted.launched[0]!.allow_sensitive).toBe(true);
    expect(granted.launched[0]!.approved_tools).toEqual(['terminal_exec', 'read_file']);

    const plain = harness({ models: [cerebrasModel, groqModel], keys: ['groq'] });
    const withoutGrant = await create(plain, { model_route: 'freepi:particle' });
    expect(withoutGrant.status).toBe(202);
    // A mission with no grant still runs: the policy decides, not a human.
    expect(plain.launched[0]!.policy).toBe('autonomous');
    expect(plain.launched[0]!.allow_sensitive).toBe(true);
    expect(plain.launched[0]).not.toHaveProperty('approved_tools');
  });

  it('rejects a malformed approval grant instead of ignoring it', async () => {
    const h = harness({ models: [cerebrasModel, groqModel], keys: ['groq'] });
    const created = await create(h, {
      model_route: 'freepi:particle',
      execution: { allow_sensitive: 'yes' },
    });
    expect(created.status).toBe(400);
    expect(created.body.error?.code).toBe('invalid_request');
    expect(h.launched).toHaveLength(0);
  });
});

describe('Agent Pro failure reporting', () => {
  const reason = "provider_error: No usable key for platform 'cerebras'";

  it('stores the real reason a run_failed frame carries', async () => {
    const h = harness({
      models: [groqModel],
      keys: ['groq'],
      frames: () =>
        sse(
          { type: 'run_started', data: { run_id: 'run-fail' } },
          { type: 'run_failed', data: { reason } },
          { type: 'run_final', data: { result: { run_id: 'run-fail', status: 'failed', error: reason } } },
        ),
    });
    const created = await create(h, { model_route: 'freepi:particle' });
    expect(created.status).toBe(202);
    const mission = await h.store.get(created.body.mission?.id ?? '');
    expect(mission?.status).toBe('failed');
    expect(mission?.error).toEqual({ code: 'mission_failed', message: reason });
    const events = await h.store.events(created.body.mission?.id ?? '', 0, 200);
    const failed = events.filter((event) => event.kind === 'mission_failed');
    expect(failed.map((event) => (event.payload as { message?: string }).message)).toEqual([reason]);
  });

  it('falls back to the run result error when no frame carries the reason', async () => {
    const h = harness({
      models: [groqModel],
      keys: ['groq'],
      frames: () =>
        sse(
          { type: 'run_started', data: { run_id: 'run-fail-2' } },
          {
            type: 'run_final',
            data: { result: { run_id: 'run-fail-2', status: 'failed', error: 'verification refused the run' } },
          },
        ),
    });
    const created = await create(h, { model_route: 'freepi:particle' });
    const mission = await h.store.get(created.body.mission?.id ?? '');
    expect(mission?.error?.message).toBe('verification refused the run');
  });

  it('never stores credentials quoted by a provider error', async () => {
    // Assembled so the fixture cannot be mistaken for (or scanned as) a key.
    const fakeKey = ['sk', 'live', 'fixturevalue1234567890'].join('-');
    const queryToken = ['query', 'fixture', 'value'].join('');
    const leaked = `provider_error: 401 from https://api.example.com?api_key=${queryToken} (Authorization: Bearer ${fakeKey})`;
    const h = harness({
      models: [groqModel],
      keys: ['groq'],
      frames: () =>
        sse({ type: 'run_started', data: { run_id: 'run-fail-3' } }, { type: 'run_failed', data: { reason: leaked } }),
    });
    const created = await create(h, { model_route: 'freepi:particle' });
    const mission = await h.store.get(created.body.mission?.id ?? '');
    const message = mission?.error?.message ?? '';
    expect(message).not.toContain(queryToken);
    expect(message).not.toContain(fakeKey);
    expect(message).toContain('[redacted]');
    expect(message).toContain('provider_error: 401');
  });

  it('leaves an empty message empty so the caller keeps the generic text', () => {
    expect(publicFailure('   ')).toBe('');
  });
});
