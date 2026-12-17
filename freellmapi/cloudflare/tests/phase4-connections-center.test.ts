/**
 * Storm Connect — Phase 4 (Connections Center) acceptance tests.
 *
 * Same discipline as Phase 1: real D1 schema on real SQLite, real vault,
 * real manager and real HTTP routes. Covers the new surfaces the Connections
 * Center UI consumes: serializable connector catalog, connections overview,
 * cross-connection audit query (filters + keyset pagination), PATCH update,
 * manual health check, secret redaction and owner isolation.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorCapability, ConnectorContext } from '../src/connect/contracts';
import { connectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { handleConnectRoute } from '../src/connect/api';
import '../src/connect/connectors';
import type { Env } from '../src/chat';

const migration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0004_storm_connect.sql', import.meta.url).href),
  'utf8',
);
const lifecycleMigration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0006_connect_lifecycle_capabilities.sql', import.meta.url).href),
  'utf8',
);

const KEY = 'ab'.repeat(32);
const FIXTURE_AUTH = 'fixture-inference-key';
const TOKEN = 'real-service-token-value';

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

class ProbeConnector implements Connector {
  readonly id: string = 'probe_service';
  readonly label = 'Probe Service';
  readonly description = 'phase 4 test connector';
  readonly auth = 'api_token' as const;
  down = false;
  getCapabilities(): ConnectorCapability[] {
    return [
      { id: 'profile.read', description: 'read the profile', access: 'read' },
      { id: 'items.create', description: 'create an item', access: 'write' },
    ];
  }
  async authenticate(ctx: ConnectorContext) {
    if (ctx.credentials.token !== TOKEN) throw new Error('service rejected the token');
    return { status: 'connected' as const };
  }
  async testConnection() {
    return this.down ? { ok: false, message: 'probe down' } : { ok: true, details: { account: 'acme' } };
  }
  async getStatus(): Promise<{ status: 'connected' | 'error'; message?: string }> {
    if (this.down) return { status: 'error', message: 'probe down' };
    return { status: 'connected' };
  }
  async execute(_capability: string, _args: Record<string, unknown>, ctx: ConnectorContext) {
    return { ok: true, echo: ctx.credentials.token };
  }
}

interface Harness {
  db: Database.Database;
  env: Env;
  store: ConnectionStore;
  manager: ConnectionManager;
  connector: ProbeConnector;
}

function harness(): Harness {
  const db = new Database(':memory:');
  db.exec(migration);
  db.exec(lifecycleMigration);
  const env = { DB: d1(db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: FIXTURE_AUTH } as unknown as Env;
  const store = new ConnectionStore(env.DB as D1Database);
  const connector = new ProbeConnector();
  connectorRegistry.replace(connector);
  const manager = new ConnectionManager({ store, registry: connectorRegistry, encryptionKey: KEY });
  return { db, env, store, manager, connector };
}

async function call(
  h: Harness,
  method: string,
  path: string,
  body?: unknown,
  options: { owner?: string; key?: string | null } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const key = options.key === undefined ? FIXTURE_AUTH : options.key;
  if (key) headers.authorization = `Bearer ${key}`;
  if (options.owner) headers['x-storm-user'] = options.owner;
  const request = new Request(`https://worker.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleConnectRoute(request, h.env, new URL(request.url));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}

async function makeConnection(h: Harness, name: string, owner = 'owner'): Promise<string> {
  const res = await call(h, 'POST', '/v1/connect/connections', {
    connector_id: 'probe_service',
    name,
    config: { region: 'eu' },
    credentials: { token: TOKEN },
  }, { owner });
  expect(res.status).toBe(201);
  return String(res.body.connection.id);
}

describe('phase 4 — connector catalog', () => {
  it('lists every registered connector with serializable metadata, including dynamically registered ones', async () => {
    const h = harness();
    const res = await call(h, 'GET', '/v1/connect/connectors');
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<Record<string, unknown>>).map((c) => c.id);
    expect(ids).toContain('probe_service');
    expect(ids).toContain('github');
    const probe = (res.body.data as Array<Record<string, any>>).find((c) => c.id === 'probe_service')!;
    expect(probe.label).toBe('Probe Service');
    expect(probe.auth).toBe('api_token');
    expect(probe.capabilities.map((c: { id: string }) => c.id)).toEqual(['profile.read', 'items.create']);
    expect(JSON.stringify(probe)).not.toContain('undefined');
  });
});

describe('phase 4 — connections overview', () => {
  it('counts real connection states and returns recent activity', async () => {
    const h = harness();
    await makeConnection(h, 'alpha');
    await makeConnection(h, 'beta');
    await call(h, 'POST', '/v1/connect/connections', {
      connector_id: 'probe_service', name: 'broken', credentials: { token: 'wrong' },
    });
    const res = await call(h, 'GET', '/v1/connect/overview');
    expect(res.status).toBe(200);
    expect(res.body.connections.total).toBe(3);
    expect(res.body.connections.connected).toBe(2);
    expect(res.body.connections.failed).toBe(1);
    expect(res.body.disconnected).toBe(0);
    expect(res.body.connectors_available).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.recent_activity)).toBe(true);
    expect(res.body.recent_activity.length).toBeGreaterThan(0);
  });
});

describe('phase 4 — update (PATCH) and health', () => {
  it('renames and reconfigs without touching credentials, and rejects credential keys in config', async () => {
    const h = harness();
    const id = await makeConnection(h, 'before');
    const res = await call(h, 'PATCH', `/v1/connect/connections/${id}`, { name: 'after', config: { region: 'us' } });
    expect(res.status).toBe(200);
    expect(res.body.connection.name).toBe('after');
    expect(res.body.connection.config).toEqual({ region: 'us' });
    expect(res.body.connection.status).toBe('connected');

    const leak = await call(h, 'PATCH', `/v1/connect/connections/${id}`, { config: { Authorization: 'x' } });
    expect(leak.status).toBe(400);
  });

  it('returns the real probe result from a manual health check and audits it', async () => {
    const h = harness();
    const id = await makeConnection(h, 'health');
    const ok = await call(h, 'POST', `/v1/connect/connections/${id}/health`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('connected');
    expect(ok.body.checked_at).toBeTruthy();

    h.connector.down = true;
    const bad = await call(h, 'POST', `/v1/connect/connections/${id}/health`);
    expect(bad.status).toBe(200);
    expect(bad.body.status).toBe('error');
    expect(bad.body.message).toBe('probe down');

    const connection = await call(h, 'GET', `/v1/connect/connections/${id}`);
    expect(connection.body.connection.status).toBe('error');
  });
});

describe('phase 4 — activity & audit query', () => {
  it('filters by connector, agent, outcome and paginates with a stable keyset', async () => {
    const h = harness();
    const id = await makeConnection(h, 'audited');
    await call(h, 'POST', `/v1/connect/execute`, {
      connection_id: id, capability: 'profile.read', args: {}, agent_id: 'agent-1',
    });
    await call(h, 'POST', `/v1/connect/execute`, {
      connection_id: id, capability: 'items.create', args: {}, agent_id: 'agent-2',
    });

    const byAgent = await call(h, 'GET', '/v1/connect/audit?agent=agent-1');
    expect(byAgent.status).toBe(200);
    expect(byAgent.body.data.every((e: Record<string, unknown>) => e.actor_id === 'agent-1')).toBe(true);

    const page1 = await call(h, 'GET', '/v1/connect/audit?limit=2');
    expect(page1.body.data).toHaveLength(2);
    const next = page1.body.next_after_id;
    const page2 = await call(h, 'GET', `/v1/connect/audit?limit=2&after_id=${next}`);
    const ids1 = page1.body.data.map((e: { id: number }) => e.id);
    const ids2 = page2.body.data.map((e: { id: number }) => e.id);
    expect(ids1.every((a: number) => ids2.every((b: number) => a > b))).toBe(true);

    const bad = await call(h, 'GET', '/v1/connect/audit?outcome=nope');
    expect(bad.status).toBe(400);
  });

  it('scrubs credential values from every audit and execution response', async () => {
    const h = harness();
    const id = await makeConnection(h, 'scrub');
    const exec = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id, capability: 'profile.read', args: {}, agent_id: 'agent-9',
    });
    expect(JSON.stringify(exec.body)).not.toContain(TOKEN);
    const audit = await call(h, 'GET', `/v1/connect/audit`);
    expect(JSON.stringify(audit.body)).not.toContain(TOKEN);
  });
});

describe('phase 4 — owner isolation and auth gate', () => {
  it("never shows one principal's connections or audit rows to another", async () => {
    const h = harness();
    const id = await makeConnection(h, 'secret-conn', 'alice');
    const other = await call(h, 'GET', `/v1/connect/connections/${id}`, undefined, { owner: 'bob' });
    expect(other.status).toBe(404);
    const audit = await call(h, 'GET', '/v1/connect/audit', undefined, { owner: 'bob' });
    expect(audit.body.data).toHaveLength(0);
  });

  it('rejects requests without the inference key on the new routes', async () => {
    const h = harness();
    for (const path of ['/v1/connect/overview', '/v1/connect/audit', '/v1/connect/connectors']) {
      const res = await call(h, 'GET', path, undefined, { key: null });
      expect(res.status).toBe(401);
    }
  });
});
