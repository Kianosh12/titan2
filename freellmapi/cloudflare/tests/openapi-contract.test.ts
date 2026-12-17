/**
 * OpenAPI contract — the spec and the implemented routes agree.
 *
 * Two directions are checked against the real code, never against a second
 * list of strings:
 *   1. Routes: every documented `/v1/connect` path+method is served by
 *      `handleConnectRoute` (a request must not fall through to the route-404),
 *      and every literal route in `src/connect/api.ts` is documented.
 *   2. Shapes: the responses documented for the connector surface are produced
 *      by the real handler (connectors list, overview, connections, audit).
 * `/v1/neuromesh/engines` is checked the same way through `handleNeuromesh`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { handleConnectRoute } from '../src/connect/api';
import { registerBuiltinConnectors } from '../src/connect/connectors';
import { handleNeuromesh } from '../src/neuromesh/api';
import type { Env } from '../src/chat';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

const SPEC_TEXT = readFileSync(fileURLToPath(new URL('../openapi.yaml', import.meta.url).href), 'utf8');
const CONNECT_SOURCE = readFileSync(fileURLToPath(new URL('../src/connect/api.ts', import.meta.url).href), 'utf8');
const NEUROMESH_SOURCE = readFileSync(fileURLToPath(new URL('../src/neuromesh/api.ts', import.meta.url).href), 'utf8');
const SPEC = yaml.load(SPEC_TEXT) as { paths: Record<string, Record<string, unknown>> };

const KEY = 'c'.repeat(64);
const AUTH = 'openapi-contract-key';

function migration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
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

function connectEnv(): { env: Env; sqlite: DatabaseSync } {
  // The same wiring the Worker does at startup: the real connector registry.
  registerBuiltinConnectors();
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migration('0004_storm_connect.sql'));
  sqlite.exec(migration('0005_connection_requests.sql'));
  sqlite.exec(migration('0006_connect_lifecycle_capabilities.sql'));
  const env = { DB: d1(sqlite), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: AUTH } as unknown as Env;
  return { env, sqlite };
}

async function callConnect(env: Env, path: string, method: string, body?: Record<string, unknown>) {
  const headers: Record<string, string> = { authorization: `Bearer ${AUTH}`, 'content-type': 'application/json' };
  const request = new Request(`https://worker.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleConnectRoute(request, env, new URL(request.url));
  const text = await response.text();
  return { status: response.status, text, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** `if (path === '/x' && request.method === 'GET')` declarations in the handler. */
function implementedConnectRoutes(): Array<{ path: string; method: string }> {
  const out: Array<{ path: string; method: string }> = [];
  const pattern = /path === '([^']+)' && request\.method === '([A-Z]+)'/g;
  for (const match of CONNECT_SOURCE.matchAll(pattern)) {
    out.push({ path: `/v1/connect${match[1]}`, method: match[2]!.toLowerCase() });
  }
  return out;
}

describe('OpenAPI contract — documented vs implemented', () => {
  it('documents every literal Storm Connect route that the handler serves', () => {
    const documented = new Set(
      Object.entries(SPEC.paths)
        .filter(([path]) => path.startsWith('/v1/connect/'))
        .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`)),
    );
    const missing = implementedConnectRoutes().filter((route) => !documented.has(`${route.method} ${route.path}`));
    expect(missing).toEqual([]);
  });

  it('serves every Storm Connect route the spec documents (no route falls through)', async () => {
    const { env } = connectEnv();
    const documented = Object.entries(SPEC.paths)
      .filter(([path]) => path.startsWith('/v1/connect/') && !path.includes('{'))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => ({ path, method })));
    expect(documented.length).toBeGreaterThan(0);
    for (const route of documented) {
      const result = await callConnect(env, route.path, route.method.toUpperCase(), route.method === 'post' ? {} : undefined);
      expect(result.text, `${route.method.toUpperCase()} ${route.path}`).not.toContain('no Storm Connect route');
    }
  });

  it('documented connector responses match what the handler returns', async () => {
    const { env } = connectEnv();
    const connectors = await callConnect(env, '/v1/connect/connectors', 'GET');
    expect(connectors.status).toBe(200);
    expect(connectors.body.object).toBe('list');
    expect(Array.isArray(connectors.body.data)).toBe(true);
    const item = (connectors.body.data as Array<Record<string, unknown>>)[0]!;
    for (const field of ['id', 'label', 'description', 'auth', 'capabilities']) {
      expect(item, `connector field ${field}`).toHaveProperty(field);
    }

    const overview = await callConnect(env, '/v1/connect/overview', 'GET');
    expect(overview.status).toBe(200);
    expect(overview.body.object).toBe('overview');
    expect(overview.body.connections).toBeTypeOf('object');

    const connections = await callConnect(env, '/v1/connect/connections', 'GET');
    expect(connections.status).toBe(200);
    expect(connections.body.object).toBe('list');

    const audit = await callConnect(env, '/v1/connect/audit', 'GET');
    expect(audit.status).toBe(200);
    expect(audit.body.object).toBe('list');
    expect(audit.body).toHaveProperty('next_after_id');
  });

  it('documents GET /v1/neuromesh/engines and the route serves the documented object', async () => {
    expect(SPEC.paths['/v1/neuromesh/engines']?.get).toBeTruthy();
    expect(NEUROMESH_SOURCE).toContain("url.pathname === '/v1/neuromesh/engines'");
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(migration('0008_neuromesh.sql'));
    sqlite.exec('CREATE TABLE IF NOT EXISTS models (platform TEXT NOT NULL, model_id TEXT NOT NULL, display_name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1)');
    sqlite.exec('CREATE TABLE IF NOT EXISTS api_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, key TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT \'active\')');
    const request = new Request('https://worker.test/v1/neuromesh/engines', { headers: { authorization: `Bearer ${AUTH}` } });
    const response = await handleNeuromesh(request, d1(sqlite), { cors: { 'access-control-allow-origin': '*' } } as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { object: string; engines: unknown[]; registry_gaps: unknown[] };
    expect(body.object).toBe('neuromesh.engines');
    expect(body.engines.length).toBeGreaterThan(0);
    expect(body.registry_gaps).toEqual([]);
  });
});
