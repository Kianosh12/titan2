/**
 * Storm Connect — Phase 2 acceptance tests (GitHub, Cloudflare, Generic HTTP /
 * OpenAPI, TeleBotHost).
 *
 * Everything runs against the real Phase 1 stack: the real D1 schema on SQLite,
 * the real AES-256-GCM vault, Connection Manager, Permission Manager, Gateway
 * and audit log, with the real Phase 2 connectors. The only double is the
 * network: an injected `fetchImpl` that records every request and answers from
 * a per-test handler. That proves the exact HTTP the connectors would send
 * (method, URL, headers, body) without touching a live provider.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { ConnectorContext } from '../src/connect/contracts';
import { ConnectError, connectorContractProblems } from '../src/connect/contracts';
import { ConnectorRegistry } from '../src/connect/registry';
import { registerBuiltinConnectors, builtinConnectors } from '../src/connect/connectors';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { GenericHttpConnector } from '../src/connect/connectors/generic-http';

const migration = readFileSync(fileURLToPath(new URL('../d1/migrations/0004_storm_connect.sql', import.meta.url).href), 'utf8');
const lifecycleMigration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0006_connect_lifecycle_capabilities.sql', import.meta.url).href),
  'utf8',
);

/** Fixture values only — no real key material or credentials anywhere in this file. */
const KEY = 'ef'.repeat(32);
const OWNER = 'owner-1';
const OTHER_OWNER = 'owner-2';
const AGENT = 'agent:writer';
/** Built at runtime so no secret-shaped literal lives in the repo. */
const GH_TOKEN = ['ghp', 'phase2fixturetoken', '0123456789'].join('_');
const CF_TOKEN = ['cf', 'phase2fixturetoken', '0123456789abcdef'].join('_');
const TBH_KEY = ['sk', 'phase2fixturekey', '0123456789'].join('_');
const BEARER = ['bearer', 'phase2fixturetoken', '0123456789'].join('-');
const API_KEY = ['apikey', 'phase2fixture', '0123456789'].join('-');
const ACCOUNT = 'a'.repeat(32);
const ZONE = 'b'.repeat(32);

function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

interface Recorded {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal | null | undefined;
}
type Handler = (request: Recorded) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

type ModuleRunner = (engine: string, op: string, args: Record<string, unknown>) => Promise<unknown>;

function harness(moduleRunner?: ModuleRunner) {
  const db = new Database(':memory:');
  db.exec(migration);
  db.exec(lifecycleMigration);
  const store = new ConnectionStore(d1(db));
  const registry = registerBuiltinConnectors(new ConnectorRegistry());
  const requests: Recorded[] = [];
  let handler: Handler = () => json({});
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? {}).forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    let body = '';
    if (init?.body !== undefined && init?.body !== null) {
      body = typeof init.body === 'string' ? init.body : Buffer.from(init.body as Uint8Array).toString('utf8');
    }
    const recorded: Recorded = { url, method: (init?.method ?? 'GET').toUpperCase(), headers, body, signal: init?.signal };
    requests.push(recorded);
    return handler(recorded);
  }) as typeof fetch;
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY, fetchImpl, ...(moduleRunner ? { moduleRunner } : {}) });
  const gateway = new ConnectGateway(manager, store);
  return {
    db,
    store,
    registry,
    manager,
    gateway,
    requests,
    setHandler(next: Handler) {
      handler = next;
    },
    clear() {
      requests.length = 0;
    },
  };
}

type H = ReturnType<typeof harness>;

const user = { kind: 'user' as const, id: OWNER };

async function github(h: H) {
  h.setHandler(() => json({ login: 'octo', id: 1 }, 200, { 'x-oauth-scopes': 'repo, workflow' }));
  const connection = await h.manager.create({
    ownerId: OWNER,
    connectorId: 'github',
    name: 'gh',
    credentials: { token: GH_TOKEN },
  });
  return connection;
}
async function cloudflare(h: H, config: Record<string, unknown> = { account_id: ACCOUNT }) {
  h.setHandler((req) => {
    if (req.url.pathname === '/client/v4/user/tokens/verify') return json({ success: true, result: { status: 'active' } });
    if (req.url.pathname === '/client/v4/accounts') return json({ success: true, result: [{ id: ACCOUNT, name: 'Acme' }] });
    return json({ success: true, result: {} });
  });
  return h.manager.create({ ownerId: OWNER, connectorId: 'cloudflare', name: 'cf', config, credentials: { token: CF_TOKEN } });
}
async function telebothost(h: H) {
  h.setHandler(() => json({ ok: true }));
  return h.manager.create({ ownerId: OWNER, connectorId: 'telebothost', name: 'tbh', credentials: { api_key: TBH_KEY } });
}
async function generic(h: H, config: Record<string, unknown>, credentials: Record<string, string>) {
  h.setHandler(() => json({ ok: true }));
  return h.manager.create({ ownerId: OWNER, connectorId: 'http', name: 'api', config, credentials });
}

function ctxFor(connectionId: string, credentials: Record<string, string>, config: Record<string, unknown>, fetchImpl: typeof fetch): ConnectorContext {
  return { connection_id: connectionId, owner_id: OWNER, credentials, config, fetchImpl, signal: undefined } as ConnectorContext;
}

/* ================================================================== */
describe('registry', () => {
  it('registers every built-in connector and each satisfies the contract', () => {
    const registry = registerBuiltinConnectors(new ConnectorRegistry());
    const ids = builtinConnectors().map((connector) => connector.id).sort();
    // Phase 2 built-ins plus the Phase 4 universal sources (MCP, OpenConnector,
    // CLI, SDK, browser sessions) and the multi-service providers added on top of
    // them — every one must satisfy the same contract.
    expect(ids).toEqual([
      'adobe-firefly', 'browser', 'cli', 'cloudflare', 'github', 'http', 'mcp', 'openconnector',
      'render', 'sdk', 'ssh', 'telebothost', 'telegram-bot', 'telegram-mtproto', 'vercel',
    ]);
    for (const id of ids) {
      const connector = registry.get(id);
      expect(connector, id).toBeTruthy();
      expect(connectorContractProblems(connector!), id).toEqual([]);
    }
  });

  it('is idempotent: registering twice keeps the first instance', () => {
    const registry = new ConnectorRegistry();
    const first = registerBuiltinConnectors(registry);
    const second = registerBuiltinConnectors(registry);
    expect(second.get('github')).toBe(first.get('github'));
  });
});

/* ================================================================== */
describe('github connector', () => {
  it('validates the token with a real GET /user and records the OAuth scopes', async () => {
    const h = harness();
    const connection = await github(h);
    expect(connection.status).toBe('connected');
    const call = h.requests.find((request) => request.url.pathname === '/user');
    expect(call).toBeTruthy();
    expect(call!.headers.authorization).toBe(`Bearer ${GH_TOKEN}`);
    expect(call!.headers['x-github-api-version']).toBe('2022-11-28');
    // The manager's public lifecycle is create/validate/enable; the connector's
    // testConnection result is recorded by validate() on the audit row.
    const audit = h.db
      .prepare("SELECT detail FROM connect_audit WHERE connection_id = ? AND action = 'connection.validated' ORDER BY id DESC LIMIT 1")
      .get(connection.id) as { detail: string } | undefined;
    expect(audit).toBeTruthy();
    expect((JSON.parse(audit!.detail).details as Record<string, unknown>).scopes).toEqual(['repo', 'workflow']);
  });

  it('rejects a token too short to be real before any network call', async () => {
    const h = harness();
    h.setHandler(() => json({}));
    await expect(
      h.manager.create({ ownerId: OWNER, connectorId: 'github', name: 'bad', credentials: { token: 'short' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(h.requests).toHaveLength(0);
  });

  it('lists repositories through GET /user/repos with sanitized fields', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    h.setHandler(() =>
      json([
        { full_name: 'acme/site', private: true, default_branch: 'main', html_url: 'https://github.com/acme/site', token: GH_TOKEN },
      ]),
    );
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'repo.list',
      args: { per_page: 5 },
    });
    const data = result.data as { repos: Array<Record<string, unknown>> };
    expect(data.repos[0]!.full_name).toBe('acme/site');
    expect(data.repos[0]!.token).toBeUndefined();
    const call = h.requests[0]!;
    expect(call.url.pathname).toBe('/user/repos');
    expect(call.url.searchParams.get('per_page')).toBe('5');
    expect(call.url.searchParams.get('sort')).toBe('updated');
  });

  it('reads a repository file and decodes its base64 content', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    const content = Buffer.from('# hello\n').toString('base64');
    h.setHandler(() => json({ type: 'file', sha: 'abc', size: 7, content, encoding: 'base64' }));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'file.read',
      args: { owner: 'acme', repo: 'site', path: 'README.md' },
    });
    expect((result.data as Record<string, unknown>).content).toBe('# hello\n');
    expect(h.requests[0]!.url.pathname).toBe('/repos/acme/site/contents/README.md');
  });

  it('creates/updates a file with a real PUT and base64 body (write capability)', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    h.setHandler(() => json({ content: { sha: 'newsha' }, commit: { sha: 'c0ffee' } }));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'file.write',
      args: { owner: 'acme', repo: 'site', path: 'docs/a.md', content: 'hello', message: 'update docs', sha: 'oldsha' },
    });
    expect((result.data as Record<string, unknown>).sha).toBe('newsha');
    const call = h.requests[0]!;
    expect(call.method).toBe('PUT');
    expect(call.url.pathname).toBe('/repos/acme/site/contents/docs/a.md');
    const body = JSON.parse(call.body) as Record<string, unknown>;
    expect(body.message).toBe('update docs');
    expect(body.content).toBe(Buffer.from('hello').toString('base64'));
    expect(body.sha).toBe('oldsha');
  });

  it('creates a repository with a real POST /user/repos and reports an existing one as an error', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    h.setHandler(() =>
      json({ full_name: 'octo/liam', private: false, visibility: 'public', default_branch: 'main', html_url: 'https://github.com/octo/liam', created_at: '2026-12-04T00:00:00Z' }),
    );
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'repo.create',
      args: { name: 'liam', private: false },
    });
    expect((result.data as Record<string, unknown>).full_name).toBe('octo/liam');
    expect((result.data as Record<string, unknown>).visibility).toBe('public');
    const call = h.requests[0]!;
    expect(call.method).toBe('POST');
    expect(call.url.pathname).toBe('/user/repos');
    expect(JSON.parse(call.body)).toEqual({ name: 'liam', private: false, auto_init: false });

    h.clear();
    h.setHandler(() => json({ message: 'Repository creation failed. name already exists on this account' }, 422));
    await expect(
      h.gateway.execute({
        ownerId: OWNER,
        actor: user,
        connectionId: connection.id,
        capability: 'repo.create',
        args: { name: 'liam' },
      }),
    ).rejects.toThrow(/already exists/);
  });

  it('creates a repository inside an organisation through POST /orgs/:org/repos', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    h.setHandler(() => json({ full_name: 'acme/liam', private: true, visibility: 'private' }));
    await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'repo.create',
      args: { name: 'liam', org: 'acme', private: true },
    });
    expect(h.requests[0]!.url.pathname).toBe('/orgs/acme/repos');
  });

  it('commits a base64 binary asset without re-encoding it', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    const woff2 = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0xff, 0x80, 0x01]);
    h.setHandler((recorded) => {
      const p = recorded.url.pathname;
      if (p.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'head1' } });
      if (p.includes('/git/commits/head1')) return json({ tree: { sha: 'tree1' } });
      if (p.endsWith('/git/blobs')) return json({ sha: 'blob1' }, 201);
      if (p.endsWith('/git/trees')) return json({ sha: 'tree2' }, 201);
      if (p.endsWith('/git/commits')) return json({ sha: 'commit2' }, 201);
      if (p.includes('/git/refs/heads/main')) return json({ object: { sha: 'commit2' } });
      return json({ message: 'unexpected path' }, 500);
    });
    await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'commit.create',
      args: {
        owner: 'octo',
        repo: 'liam',
        branch: 'main',
        message: 'add fonts',
        files: [{ path: 'fonts/vazirmatn-latin-400.woff2', content: woff2.toString('base64'), encoding: 'base64' }],
      },
    });
    const blobCall = h.requests.find((r) => r.url.pathname.endsWith('/git/blobs'))!;
    expect(JSON.parse(blobCall.body).content).toBe(woff2.toString('base64'));
  });

  it('commits file content byte-exact, including trailing newlines', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    const body = 'export const x = 1;\n\n';
    h.setHandler((recorded) => {
      const p = recorded.url.pathname;
      if (p.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'head1' } });
      if (p.includes('/git/commits/head1')) return json({ tree: { sha: 'tree1' } });
      if (p.endsWith('/git/blobs')) return json({ sha: 'blob1' }, 201);
      if (p.endsWith('/git/trees')) return json({ sha: 'tree2' }, 201);
      if (p.endsWith('/git/commits')) return json({ sha: 'commit2' }, 201);
      if (p.includes('/git/refs/heads/main')) return json({ object: { sha: 'commit2' } });
      return json({ message: 'unexpected path' }, 500);
    });
    await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'commit.create',
      args: { owner: 'octo', repo: 'liam', branch: 'main', message: 'm', files: [{ path: 'a.ts', content: body }] },
    });
    const blobCall = h.requests.find((r) => r.url.pathname.endsWith('/git/blobs'))!;
    expect(Buffer.from(JSON.parse(blobCall.body).content, 'base64').toString('utf8')).toBe(body);
  });

  it('denies a destructive pull-request merge without approval and allows it with approval', async () => {
    const h = harness();
    const connection = await github(h);
    await h.store.setGrant(OWNER, connection.id, AGENT, 'restricted');
    h.clear();
    h.setHandler(() => json({ merged: true, sha: 'merged' }));
    const args = { owner: 'acme', repo: 'site', number: 7 };

    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: { kind: 'agent', id: AGENT }, connectionId: connection.id, capability: 'pull.merge', args }),
    ).rejects.toMatchObject({ code: 'needs_approval' });
    expect(h.requests).toHaveLength(0);

    const allowed = await h.gateway.execute({
      ownerId: OWNER,
      actor: { kind: 'agent', id: AGENT },
      connectionId: connection.id,
      capability: 'pull.merge',
      args,
      approval: true,
    });
    expect((allowed.data as Record<string, unknown>).merged).toBe(true);
    expect(h.requests[0]!.method).toBe('PUT');
    expect(h.requests[0]!.url.pathname).toBe('/repos/acme/site/pulls/7/merge');
  });

  it('reports an unknown capability before any permission or network work', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'repo.teleport' }),
    ).rejects.toMatchObject({ code: 'unknown_capability' });
    expect(h.requests).toHaveLength(0);
  });

  it('refuses to refresh a personal access token connection (no OAuth credentials)', async () => {
    const h = harness();
    const connection = await github(h);
    await expect(h.manager.refresh(OWNER, connection.id)).rejects.toMatchObject({ code: 'refresh_not_supported' });
  });

  it('runs only bootstrap capabilities on a pending connection', async () => {
    const seen: Array<{ engine: string; op: string }> = [];
    const h = harness(async (engine, op) => {
      seen.push({ engine, op });
      return { session: 'probe', authorized: false };
    });
    const connection = await h.manager.create({
      ownerId: OWNER,
      connectorId: 'telegram-mtproto',
      name: 'mtproto',
      config: { session: 'probe' },
      credentials: {},
    });
    expect(connection.status).toBe('pending');

    const outcome = await h.manager.executeCapability(OWNER, connection.id, 'session.status', {});
    expect(outcome.data).toEqual({ session: 'probe', authorized: false });
    // One call runs the capability; the promotion check may probe it again — both
    // go through the bridge telegram engine.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((call) => call.engine === 'telegram' && call.op === 'session.status')).toBe(true);

    await expect(h.manager.executeCapability(OWNER, connection.id, 'dialogs.list', {})).rejects.toMatchObject({
      code: 'connection_not_ready',
    });
    expect(seen.every((call) => call.op === 'session.status')).toBe(true);
  });

  it('does not leak the token into an error message', async () => {
    const h = harness();
    const connection = await github(h);
    h.clear();
    h.setHandler(() => json({ message: `bad credentials for ${GH_TOKEN}` }, 401));
    const error = await h.manager.executeCapability(OWNER, connection.id, 'repo.list', {}).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ConnectError);
    expect(String((error as Error).message)).not.toContain(GH_TOKEN);
    expect(String((error as Error).message)).toContain('HTTP 401');
  });

  it('keeps two connections\' credentials isolated', async () => {
    const h = harness();
    const first = await github(h);
    h.setHandler(() => json({ login: 'second' }));
    const second = await h.manager.create({
      ownerId: OWNER,
      connectorId: 'github',
      name: 'gh2',
      credentials: { token: `${GH_TOKEN}-two` },
    });
    h.clear();
    h.setHandler(() => json([]));
    await h.manager.executeCapability(OWNER, first.id, 'repo.list', {});
    await h.manager.executeCapability(OWNER, second.id, 'repo.list', {});
    expect(h.requests[0]!.headers.authorization).toBe(`Bearer ${GH_TOKEN}`);
    expect(h.requests[1]!.headers.authorization).toBe(`Bearer ${GH_TOKEN}-two`);
  });

  it('keeps a connection unreadable by another owner', async () => {
    const h = harness();
    const connection = await github(h);
    await expect(
      h.gateway.execute({ ownerId: OTHER_OWNER, actor: { kind: 'user', id: OTHER_OWNER }, connectionId: connection.id, capability: 'repo.list' }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

/* ================================================================== */
describe('cloudflare connector', () => {
  it('verifies the token and discovers the single visible account', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    expect(connection.status).toBe('connected');
    const verify = h.requests.find((request) => request.url.pathname === '/client/v4/user/tokens/verify');
    expect(verify).toBeTruthy();
    expect(verify!.headers.authorization).toBe(`Bearer ${CF_TOKEN}`);
  });

  it('lists workers scripts for the configured account', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    h.clear();
    h.setHandler(() => json({ success: true, result: [{ id: 'my-worker', created_on: '2026-01-01', modified_on: '2026-01-02' }] }));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'workers.list',
      args: {},
    });
    expect((result.data as { scripts: Array<Record<string, unknown>> }).scripts[0]!.id).toBe('my-worker');
    expect(h.requests[0]!.url.pathname).toBe(`/client/v4/accounts/${ACCOUNT}/workers/scripts`);
  });

  it('lists zones filtered by account', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    h.clear();
    h.setHandler(() => json({ success: true, result: [{ id: ZONE, name: 'acme.dev', status: 'active' }] }));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'zone.list',
      args: { per_page: 10 },
    });
    expect((result.data as { zones: Array<Record<string, unknown>> }).zones[0]!.name).toBe('acme.dev');
    expect(h.requests[0]!.url.searchParams.get('per_page')).toBe('10');
  });

  it('writes a KV value (write capability) with a real PUT under a write grant', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    const args = { namespace_id: 'ns1', key: 'greeting', value: 'hello', ttl: 60 };
    h.clear();
    await h.store.setGrant(OWNER, connection.id, AGENT, 'read');
    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: { kind: 'agent', id: AGENT }, connectionId: connection.id, capability: 'kv.key.put', args }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(h.requests).toHaveLength(0);

    await h.store.setGrant(OWNER, connection.id, AGENT, 'write');
    h.clear();
    h.setHandler((req) => (req.method === 'PUT' ? json({ success: true, result: null }) : json({ success: true, result: null })));
    await h.gateway.execute({
      ownerId: OWNER,
      actor: { kind: 'agent', id: AGENT },
      connectionId: connection.id,
      capability: 'kv.key.put',
      args,
    });
    const call = h.requests[0]!;
    expect(call.method).toBe('PUT');
    expect(call.url.pathname).toBe(`/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces/ns1/values/greeting`);
    expect(call.url.searchParams.get('expiration_ttl')).toBe('60');
    expect(call.body).toBe('hello');
  });

  it('runs a D1 query only with explicit approval (restricted)', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    await h.store.setGrant(OWNER, connection.id, AGENT, 'restricted');
    h.clear();
    h.setHandler(() => json({ success: true, result: [{ results: [{ n: 1 }] }] }));
    const args = { database_id: 'db-1', sql: 'SELECT 1 AS n' };

    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: { kind: 'agent', id: AGENT }, connectionId: connection.id, capability: 'd1.query', args }),
    ).rejects.toMatchObject({ code: 'needs_approval' });
    expect(h.requests).toHaveLength(0);

    const allowed = await h.gateway.execute({
      ownerId: OWNER,
      actor: { kind: 'agent', id: AGENT },
      connectionId: connection.id,
      capability: 'd1.query',
      args,
      approval: true,
    });
    expect((allowed.data as Record<string, unknown>).results).toBeTruthy();
    expect(h.requests[0]!.method).toBe('POST');
    expect(h.requests[0]!.url.pathname).toBe(`/client/v4/accounts/${ACCOUNT}/d1/database/db-1/query`);
  });

  it('uploads a Worker module as multipart with main_module', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    h.clear();
    h.setHandler(() => json({ success: true, result: { id: 'app' } }));
    await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'workers.deploy',
      args: { script: 'app', content: 'export default { fetch() { return new Response("ok") } }', compatibility_date: '2026-01-01' },
      approval: true,
    });
    const call = h.requests[0]!;
    expect(call.method).toBe('PUT');
    expect(call.url.pathname).toBe(`/client/v4/accounts/${ACCOUNT}/workers/scripts/app`);
    expect(call.headers['content-type']).toContain('multipart/form-data');
    expect(call.body).toContain('main_module');
    expect(call.body).toContain('worker.js');
    expect(call.body).toContain('export default');
  });

  it('names the visible accounts instead of guessing when account_id is ambiguous', async () => {
    const h = harness();
    const connection = await cloudflare(h, {});
    h.clear();
    h.setHandler(() => json({ success: true, result: [{ id: ACCOUNT, name: 'Acme' }, { id: 'c'.repeat(32), name: 'Beta' }] }));
    const error = await h.manager
      .executeCapability(OWNER, connection.id, 'workers.list', {})
      .catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).code).toBe('invalid_request');
    expect(String((error as Error).message)).toContain('Acme');
    expect(String((error as Error).message)).toContain('Beta');
  });

  it('reports success:false envelopes as connective errors', async () => {
    const h = harness();
    const connection = await cloudflare(h);
    h.clear();
    h.setHandler(() => json({ success: false, errors: [{ message: 'authentication error' }] }));
    const error = await h.manager.executeCapability(OWNER, connection.id, 'account.list', {}).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ConnectError);
    expect(String((error as Error).message)).toContain('authentication error');
  });
});

/* ================================================================== */
describe('generic http connector', () => {
  it('sends a bearer-authenticated GET and returns parsed JSON', async () => {
    const h = harness();
    const connection = await generic(h, { base_url: 'https://api.example.com', auth_mode: 'bearer' }, { bearer_token: BEARER });
    h.clear();
    h.setHandler(() => json({ items: [1, 2, 3], token: BEARER }, 200, { 'x-request-id': 'r1' }));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'http.read',
      args: { path: '/v1/items', query: { limit: '3' } },
    });
    const data = result.data as Record<string, unknown>;
    expect(data.status).toBe(200);
    expect(data.json).toEqual({ items: [1, 2, 3], token: '[redacted]' });
    expect((data.headers as Record<string, string>)['x-request-id']).toBe('r1');
    expect(h.requests[0]!.url.href).toBe('https://api.example.com/v1/items?limit=3');
    expect(h.requests[0]!.headers.authorization).toBe(`Bearer ${BEARER}`);
  });

  it('adds an API key as a query parameter when configured that way', async () => {
    const h = harness();
    const connection = await generic(
      h,
      { base_url: 'https://api.example.com', auth_mode: 'api_key', api_key_location: 'query' },
      { api_key: API_KEY },
    );
    h.clear();
    h.setHandler(() => json({ ok: true }));
    await h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'http.read', args: { path: '/ping' } });
    expect(h.requests[0]!.url.searchParams.get('api_key')).toBe(API_KEY);
    expect(h.requests[0]!.headers.authorization).toBeUndefined();
  });

  it('refuses POST for http.read and allows it for http.request', async () => {
    const h = harness();
    const connection = await generic(h, { base_url: 'https://api.example.com', auth_mode: 'bearer' }, { bearer_token: BEARER });
    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'http.read', args: { path: '/x', method: 'POST' } }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    h.clear();
    h.setHandler(() => json({ created: true }, 201));
    const result = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'http.request',
      args: { path: '/x', method: 'POST', body: { a: 1 } },
    });
    expect((result.data as Record<string, unknown>).status).toBe(201);
    expect(h.requests[0]!.method).toBe('POST');
    expect(h.requests[0]!.body).toBe('{"a":1}');
  });

  it('blocks private, loopback, encoded and metadata URLs before any fetch', async () => {
    const connector = new GenericHttpConnector();
    const urls = [
      'http://127.0.0.1/x',
      'http://localhost:8080/x',
      'http://10.0.0.5/x',
      'http://192.168.1.1/x',
      'http://169.254.169.254/latest/meta-data',
      'http://2130706433/x',
      'http://metadata.google.internal/x',
      'http://[::1]/x',
    ];
    let calls = 0;
    const ctx = ctxFor('c', { bearer_token: BEARER }, { base_url: 'https://api.example.com', auth_mode: 'bearer' }, (async () => {
      calls += 1;
      return json({});
    }) as typeof fetch);
    for (const url of urls) {
      await expect(connector.execute('http.read', { url } as Record<string, unknown>, ctx), url).rejects.toThrowError(
        /private|private or reserved|blocked|not a public/i,
      );
    }
    expect(calls).toBe(0);
  });

  it('revalidates a redirect target and refuses one into a private network', async () => {
    const connector = new GenericHttpConnector();
    const ctx = ctxFor('c', { bearer_token: BEARER }, { base_url: 'https://api.example.com', auth_mode: 'bearer' }, (async () =>
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })) as typeof fetch);
    await expect(connector.execute('http.read', { path: '/x' }, ctx)).rejects.toThrowError(/private|blocked|reserved/i);
  });

  it('retries a 429 and reports the attempt count', async () => {
    const h = harness();
    const connection = await generic(h, { base_url: 'https://api.example.com', auth_mode: 'bearer', max_retries: 2 }, { bearer_token: BEARER });
    h.clear();
    let attempt = 0;
    h.setHandler(() => {
      attempt += 1;
      if (attempt === 1) return json({ error: 'slow down' }, 429, { 'retry-after': '0' });
      return json({ ok: true });
    });
    const result = await h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'http.read', args: { path: '/x' } });
    expect((result.data as Record<string, unknown>).attempts).toBe(2);
  });

  it('maps a timeout to a connector error when the network hangs', async () => {
    const connector = new GenericHttpConnector();
    const ctx = ctxFor(
      'c',
      { bearer_token: BEARER },
      { base_url: 'https://api.example.com', auth_mode: 'bearer', timeout_ms: 1000, max_retries: 0 },
      ((_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })) as unknown as typeof fetch,
    );
    await expect(connector.execute('http.read', { path: '/x' }, ctx)).rejects.toThrowError(/timed out/i);
  });

  it('refuses credential-shaped default headers in config', async () => {
    const h = harness();
    h.setHandler(() => json({}));
    await expect(
      h.manager.create({
        ownerId: OWNER,
        connectorId: 'http',
        name: 'bad',
        config: { base_url: 'https://api.example.com', default_headers: { authorization: BEARER } },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('imports an OpenAPI spec and runs read and write operations by operation id', async () => {
    const spec = {
      openapi: '3.0.3',
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/items/{id}': {
          get: { operationId: 'getItem', parameters: [{ name: 'id', in: 'path', required: true }], responses: {} },
        },
        '/items': {
          post: {
            operationId: 'createItem',
            requestBody: { content: { 'application/json': {} } },
            responses: {},
          },
        },
      },
    };
    const h = harness();
    const connection = await generic(h, { base_url: 'https://api.example.com', auth_mode: 'bearer' }, { bearer_token: BEARER });
    h.clear();
    h.setHandler((req) => {
      if (req.url.pathname === '/openapi.json') return json(spec);
      return json({ ok: true, id: 'item-7' });
    });

    const described = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'spec.describe',
      args: {},
    });
    const operations = (described.data as { operations: Array<Record<string, unknown>> }).operations;
    expect(operations.map((operation) => operation.operation_id).sort()).toEqual(['createItem', 'getItem']);

    const read = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'openapi.read',
      args: { operation_id: 'getItem', path_params: { id: 'item-7' } },
    });
    expect((read.data as Record<string, unknown>).json).toEqual({ ok: true, id: 'item-7' });
    const readCall = h.requests.find((request) => request.url.pathname === '/items/item-7');
    expect(readCall?.method).toBe('GET');

    const write = await h.gateway.execute({
      ownerId: OWNER,
      actor: user,
      connectionId: connection.id,
      capability: 'openapi.write',
      args: { operation_id: 'createItem', body: { name: 'x' } },
    });
    expect((write.data as Record<string, unknown>).status).toBe(200);

    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'openapi.read', args: { operation_id: 'getItem' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'openapi.write', args: { operation_id: 'getItem' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

/* ================================================================== */
describe('telebothost connector', () => {
  it('validates an sk_ key against the documented /status endpoint', async () => {
    const h = harness();
    const connection = await telebothost(h);
    expect(connection.status).toBe('connected');
    const call = h.requests.find((request) => request.url.pathname === '/api/v1/status');
    expect(call).toBeTruthy();
    expect(call!.headers.authorization).toBe(`Bearer ${TBH_KEY}`);
  });

  it('rejects a key without the sk_ prefix before any network call', async () => {
    const h = harness();
    await expect(
      h.manager.create({ ownerId: OWNER, connectorId: 'telebothost', name: 'bad', credentials: { api_key: 'nope-12345678' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(h.requests).toHaveLength(0);
  });

  it('lists bots, reads logs and deletes an env var only with approval', async () => {
    const h = harness();
    const connection = await telebothost(h);
    await h.store.setGrant(OWNER, connection.id, AGENT, 'restricted');
    h.clear();
    h.setHandler((req) => json({ path: req.url.pathname }));
    const bots = await h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'bot.list', args: { limit: 5 } });
    expect((bots.data as Record<string, unknown>).path).toBe('/api/v1/bot');
    expect(h.requests[0]!.url.searchParams.get('limit')).toBe('5');

    await h.gateway.execute({ ownerId: OWNER, actor: user, connectionId: connection.id, capability: 'logs.get', args: { bot_id: 'b1', limit: 10 } });
    expect(h.requests[1]!.url.pathname).toBe('/api/v1/bot/b1/logs');
    expect(h.requests[1]!.url.searchParams.get('limit')).toBe('10');

    await expect(
      h.gateway.execute({ ownerId: OWNER, actor: { kind: 'agent', id: AGENT }, connectionId: connection.id, capability: 'env.delete', args: { bot_id: 'b1', env_id: 'e1' } }),
    ).rejects.toMatchObject({ code: 'needs_approval' });
    const before = h.requests.length;
    await h.gateway.execute({
      ownerId: OWNER,
      actor: { kind: 'agent', id: AGENT },
      connectionId: connection.id,
      capability: 'env.delete',
      args: { bot_id: 'b1', env_id: 'e1' },
      approval: true,
    });
    expect(h.requests.length).toBe(before + 1);
    expect(h.requests.at(-1)!.method).toBe('DELETE');
  });

  it('reports a rejected key as a failed test, not a connected one', async () => {
    const h = harness();
    h.setHandler(() => json({ error: 'unauthorized' }, 401));
    const error = await h.manager
      .create({ ownerId: OWNER, connectorId: 'telebothost', name: 'bad', credentials: { api_key: TBH_KEY } })
      .catch((value: unknown) => value);
    // Either creation is refused or the stored row is in 'error' — never 'connected'.
    if (error instanceof ConnectError) {
      expect(error.code).toBe('connection_test_failed');
    } else if (error) {
      const row = await h.store.get(OWNER, (error as { id: string }).id);
      expect(row?.status).not.toBe('connected');
    }
  });
});
