/**
 * Phase 4 — the auth-method choice belongs to the real connection request.
 *
 * The card's choice must survive a reload and a dropped SSE, and it must be
 * tied to a request the server actually holds: a fabricated request id is
 * refused, and the recorded choice is read back from the request itself rather
 * than from the browser. Runs against a real SQLite database (D1-shaped
 * adapter) built from d1/schema.sql.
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

/** Minimal D1-shaped adapter over better-sqlite3. */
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
let seq = 0;

function req(path: string, init: RequestInit = {}): Request {
  seq += 1;
  return new Request(`https://worker.test/v1/connect${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'x-storm-request-id': `p4-${seq}`,
      ...(init.headers ?? {}),
    },
  });
}

async function call(path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = req(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  const res = await handleConnectRoute(request, env, new URL(request.url));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function createRequest(): Promise<string> {
  const created = await call('/requests', {
    connector_id: 'github',
    agent_id: 'coupler',
    reason: 'برای بررسی مخزن‌ها به اتصال GitHub نیاز است',
    permissions: ['repo.list'],
    run_id: 'run-p4-method',
    mission_id: 'mis-p4-method',
    resume_run_id: 'run-p4-method',
  });
  expect(created.status).toBe(201);
  const request = created.body.request as { id: string } | null;
  expect(request?.id).toBeTruthy();
  return request!.id;
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(schema);
  for (const migration of connectMigrations) db.exec(migration);
  seq = 0;
  env = { DB: d1(db), UNIFIED_API_KEY: KEY, ENCRYPTION_KEY: crypto.randomUUID() } as unknown as Env;
});

describe('Phase 4 — auth method is recorded on the real request', () => {
  it('stores the chosen method and reads it back from the request', async () => {
    const requestId = await createRequest();

    const selected = await call('/discovery/select', {
      service: 'GitHub',
      method: 'api_token',
      request_id: requestId,
    });
    expect(selected.status).toBe(200);
    expect(selected.body.method).toBe('api_token');

    const read = await call(`/requests/${requestId}`);
    expect(read.status).toBe(200);
    expect(read.body.selected_method).toBe('api_token');
  });

  it('refuses to attach a choice to a request the server does not hold', async () => {
    const refused = await call('/discovery/select', {
      service: 'GitHub',
      method: 'api_token',
      request_id: 'crq_does-not-exist',
    });
    expect(refused.status).toBe(404);
    expect((refused.body.error as { code?: string } | undefined)?.code).toBe('not_found');
  });

  it('keeps the latest choice when the user changes their mind', async () => {
    const requestId = await createRequest();
    await call('/discovery/select', { service: 'GitHub', method: 'api_token', request_id: requestId });

    const store = new ConnectionStore(env.DB!);
    const owner = 'owner';
    await store.recordRequestMethod(owner, requestId, 'browser_session', owner);
    expect((await store.requestMethod(owner, requestId))?.method).toBe('browser_session');
    await store.recordRequestMethod(owner, requestId, 'ssh', owner);

    const latest = await store.requestMethod(owner, requestId);
    expect(latest?.method).toBe('ssh');
    const read = await call(`/requests/${requestId}`);
    expect(read.body.selected_method).toBe('ssh');
  });

  it('accepts a singular/plural capability guess when it names exactly one real capability', async () => {
    const created = await call('/requests', {
      connector_id: 'vercel',
      agent_id: 'connector_engineer',
      reason: 'برای بررسی پروژه‌های Vercel به اتصال نیاز است',
      permissions: ['project.list'],
      run_id: 'run-p4-plural',
      mission_id: 'mis-p4-plural',
      resume_run_id: 'run-p4-plural',
    });
    expect(created.status).toBe(201);
    expect((created.body.request as { permissions?: string[] } | null)?.permissions).toEqual(['projects.list']);
  });

  it('still refuses a capability the connector does not expose', async () => {
    const refused = await call('/requests', {
      connector_id: 'vercel',
      agent_id: 'connector_engineer',
      reason: 'برای بررسی پروژه‌های Vercel به اتصال نیاز است',
      permissions: ['project.delete'],
      run_id: 'run-p4-unknown',
      mission_id: 'mis-p4-unknown',
      resume_run_id: 'run-p4-unknown',
    });
    expect(refused.status).toBe(400);
    const message = (refused.body.error as { message?: string } | undefined)?.message ?? '';
    expect(message).toContain('valid ids');
  });

  it('reports no method before the user chooses, and still validates without a request id', async () => {
    const requestId = await createRequest();
    const read = await call(`/requests/${requestId}`);
    expect(read.body.selected_method).toBeNull();

    const standalone = await call('/discovery/select', { service: 'GitHub', method: 'api_token' });
    expect(standalone.status).toBe(200);
    expect(standalone.body.request_id).toBeNull();
    expect(standalone.body.method).toBe('api_token');
  });
});
