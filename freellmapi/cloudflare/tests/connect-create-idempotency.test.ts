/**
 * Storm Connect — create idempotency and card-sync resilience (Phase 5 hardening).
 *
 * A create retry used to write a second connection (the request-sync 500 left
 * three duplicate GitHub rows), and a failure of the chat-card sync used to
 * turn an already-persisted connection into a 500. These tests drive the real
 * route (`handleConnectRoute`) over the real D1 schema on SQLite.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorCapability, ConnectorContext } from '../src/connect/contracts';
import { connectorRegistry } from '../src/connect/registry';
import { handleConnectRoute } from '../src/connect/api';
import type { Env } from '../src/chat';

function read(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
}

const KEY = 'cd'.repeat(32);
const AUTH = 'fixture-inference-key';
const GOOD = 'idem-token-good-value';
const OWNER = 'owner-idem';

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

class IdemConnector implements Connector {
  readonly id = 'idem_service';
  readonly label = 'Idem Service';
  readonly description = 'idempotency test connector';
  readonly auth = 'api_token' as const;
  down = false;
  authenticateCalls = 0;
  getCapabilities(): ConnectorCapability[] {
    return [{ id: 'profile.read', description: 'read the profile', access: 'read' }];
  }
  async authenticate(ctx: ConnectorContext) {
    this.authenticateCalls += 1;
    if (this.down) throw new Error('service rejected the token');
    if (ctx.credentials.token !== GOOD) throw new Error('service rejected the token');
    return { status: 'connected' as const };
  }
  async testConnection() {
    return this.down ? { ok: false, message: 'down' } : { ok: true, details: { account: 'acme' } };
  }
  async getStatus(): Promise<{ status: 'connected' | 'error'; message?: string }> {
    return this.down ? { status: 'error', message: 'down' } : { status: 'connected' };
  }
  async execute() {
    return { ok: true };
  }
}

const connector = new IdemConnector();
if (!connectorRegistry.get('idem_service')) connectorRegistry.register(connector);

function harness(options: { withRequestsTable?: boolean } = {}) {
  const withRequests = options.withRequestsTable !== false;
  const db = new Database(':memory:');
  db.exec(read('0004_storm_connect.sql'));
  if (withRequests) db.exec(read('0005_connection_requests.sql'));
  db.exec(read('0006_connect_lifecycle_capabilities.sql'));
  connector.down = false;
  connector.authenticateCalls = 0;
  const env = { DB: d1(db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: AUTH } as unknown as Env;
  return { db, env, connector };
}

async function post(env: Env, body: Record<string, unknown>) {
  const request = new Request('http://test/v1/connect/connections', {
    method: 'POST',
    headers: { authorization: `Bearer ${AUTH}`, 'content-type': 'application/json', 'x-storm-user': OWNER },
    body: JSON.stringify(body),
  });
  return handleConnectRoute(request, env, new URL(request.url));
}

function rowCount(db: Database.Database): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM connect_connections').get() as { n: number }).n;
}

describe('connection create idempotency', () => {
  it('returns the same connection for an identical retry and writes one row', async () => {
    const h = harness();
    const body = { connector_id: 'idem_service', name: 'primary', credentials: { token: GOOD } };

    const first = await post(h.env, body);
    const second = await post(h.env, body);
    const firstBody = (await first.json()) as { connection: { id: string; status: string } };
    const secondBody = (await second.json()) as { connection: { id: string; status: string } };

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(secondBody.connection.id).toBe(firstBody.connection.id);
    expect(secondBody.connection.status).toBe('connected');
    expect(rowCount(h.db)).toBe(1);
  });

  it('repairs a row left in error instead of adding a second connection', async () => {
    const h = harness();
    h.connector.down = true;
    const failed = await post(h.env, { connector_id: 'idem_service', name: 'primary', credentials: { token: GOOD } });
    expect(failed.status).toBe(502);
    expect(rowCount(h.db)).toBe(1);

    h.connector.down = false;
    const retried = await post(h.env, { connector_id: 'idem_service', name: 'primary', credentials: { token: GOOD } });
    const body = (await retried.json()) as { connection: { id: string; status: string } };
    expect(retried.status).toBe(201);
    expect(body.connection.status).toBe('connected');
    expect(rowCount(h.db)).toBe(1);

    const row = h.db.prepare('SELECT status FROM connect_connections').get() as { status: string };
    expect(row.status).toBe('connected');
  });

  it('still creates the connection when the chat-card sync fails', async () => {
    // Real failure mode: connect_requests is missing, exactly what produced
    // the 500 that caused duplicate GitHub connections.
    const h = harness({ withRequestsTable: false });
    const response = await post(h.env, { connector_id: 'idem_service', name: 'primary', credentials: { token: GOOD } });
    const body = (await response.json()) as { connection?: { status: string } };

    expect(response.status).toBe(201);
    expect(body.connection?.status).toBe('connected');
    expect(rowCount(h.db)).toBe(1);
  });
});
