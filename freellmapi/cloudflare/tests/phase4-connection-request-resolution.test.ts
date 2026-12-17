/**
 * A pending connection request may only be satisfied by a connection the
 * provider accepted.
 *
 * Live failure this pins: the token form created a Cloudflare connection that
 * ended at `error` (HTTP 401, "Invalid API Token"), yet the create route would
 * still flip every waiting request to `connected` — the agent would then resume
 * believing a service it cannot reach was connected.
 */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

import '../src/connect/connectors';
import { handleConnectRoute } from '../src/connect/api';
import { ConnectionStore } from '../src/connect/store';
import type { Env } from '../src/chat';

const schema = readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8');
const connectMigrations = ['0004_storm_connect.sql', '0005_connection_requests.sql', '0006_connect_lifecycle_capabilities.sql'].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);
const KEY = 'fixture-inference-key';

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

let env: Env;
let db: Database.Database;
let seq = 0;

async function call(path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  seq += 1;
  const request = new Request(`https://worker.test/v1/connect${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'x-storm-request-id': `p4r-${seq}`,
    },
  });
  const res = await handleConnectRoute(request, env, new URL(request.url));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function createRequest(): Promise<string> {
  const created = await call('/requests', {
    connector_id: 'cloudflare',
    agent_id: 'coupler',
    reason: 'برای فهرست zoneها به اتصال Cloudflare نیاز است',
    permissions: ['zone.list'],
    run_id: 'run-p4-resolution',
    mission_id: 'mis-p4-resolution',
    resume_run_id: 'run-p4-resolution',
  });
  expect(created.status).toBe(201);
  return (created.body.request as { id: string }).id;
}

function insertConnection(id: string, status: 'connected' | 'error', lastError: string | null): void {
  db.prepare(
    `INSERT INTO connect_connections (id, owner_id, connector_id, name, config, status, credential_keys, last_error, created_at)
     VALUES (?, 'owner', 'cloudflare', 'Cloudflare', '{}', ?, '["token"]', ?, datetime('now'))`,
  ).run(id, status, lastError);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(schema);
  for (const migration of connectMigrations) db.exec(migration);
  seq = 0;
  env = { DB: d1(db), UNIFIED_API_KEY: KEY, ENCRYPTION_KEY: crypto.randomUUID() } as unknown as Env;
});

describe('a pending request is satisfied only by a connected connection', () => {
  it('leaves the request pending when the created connection failed validation', async () => {
    const requestId = await createRequest();
    insertConnection('conn-rejected', 'error', 'HTTP 401 — Invalid API Token');

    const flipped = await new ConnectionStore(env.DB!).resolveRequestsForConnector(
      'owner',
      'cloudflare',
      'conn-rejected',
      'owner',
    );
    expect(flipped).toBe(0);
    expect((await call(`/requests/${requestId}`)).body.status).toBe('pending');
  });

  it('flips the request once a connection the provider accepted exists', async () => {
    const requestId = await createRequest();
    insertConnection('conn-good', 'connected', null);

    const flipped = await new ConnectionStore(env.DB!).resolveRequestsForConnector(
      'owner',
      'cloudflare',
      'conn-good',
      'owner',
    );
    expect(flipped).toBe(1);
    const read = await call(`/requests/${requestId}`);
    expect(read.body.status).toBe('connected');
    expect(read.body.connection_id).toBe('conn-good');
  });
});
