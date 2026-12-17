/**
 * API Tuning Engine acceptance tests. The engine runs against a real SQLite
 * database (better-sqlite3) behind a minimal D1-shaped adapter, and probes a
 * real local HTTP server — the engine itself is not mocked.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import Database from 'better-sqlite3';
import { runApiTuningOp } from '../src/api-tuning';
import { sealKey } from '../src/crypto';

function d1(sqlite: Database.Database) {
  const adapt = (stmt: Database.Statement) => ({
    bind: (...params: unknown[]) => ({
      all: async () => ({ results: stmt.all(...(params as never[])) }),
      first: async () => stmt.get(...(params as never[])) ?? null,
      run: async () => ({ meta: { changes: stmt.run(...(params as never[])).changes } }),
    }),
    all: async () => ({ results: stmt.all() }),
  });
  return { prepare: (sql: string) => adapt(sqlite.prepare(sql)) } as unknown as D1Database;
}

// ENCRYPTION_KEY must be 64 hex chars; generated per run, never a literal.
const env = {
  ENCRYPTION_KEY: Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join(''),
} as never;
const GOOD = `probe-${crypto.randomUUID()}`;
const BAD = `probe-${crypto.randomUUID()}`;

let server: Server;
let sqlite: Database.Database;
let db: D1Database;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  server = createServer((req, res) => {
    const ok = req.headers.authorization === `Bearer ${GOOD}` && req.url?.endsWith('/models');
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { object: 'list', data: [] } : { error: 'bad key' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // Route the provider host to our real local server; the request path,
  // headers and status handling stay exactly as in production.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return realFetch(url.replace(/^https?:\/\/[^/]+/, base), init);
  }) as typeof fetch;

  sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE api_keys (id INTEGER PRIMARY KEY, platform TEXT, label TEXT, enabled INTEGER, status TEXT, encrypted_key TEXT, iv TEXT, auth_tag TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_checked_at TEXT)`);
  sqlite.exec(`CREATE TABLE models (id TEXT PRIMARY KEY, enabled INTEGER)`);
  sqlite.prepare(`INSERT INTO models (id, enabled) VALUES ('test-model', 1)`).run();
  const insert = sqlite.prepare(`INSERT INTO api_keys (id, platform, label, enabled, encrypted_key, iv, auth_tag) VALUES (?, 'openrouter', ?, 1, ?, ?, ?)`);
  const g = await sealKey(GOOD, (env as { ENCRYPTION_KEY: string }).ENCRYPTION_KEY);
  const b = await sealKey(BAD, (env as { ENCRYPTION_KEY: string }).ENCRYPTION_KEY);
  insert.run(1, 'healthy', g.encrypted_key, g.iv, g.auth_tag);
  insert.run(2, 'rejected', b.encrypted_key, b.iv, b.auth_tag);
  db = d1(sqlite);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  server.close();
  sqlite.close();
});

describe('api_tuning engine', () => {
  it('provider_health probes keys for real, persists status, never returns key material', async () => {
    const res = await runApiTuningOp(db, 'provider_health', {}, env);
    const body = (await res.json()) as { data: Array<{ id: number; ok: boolean; http_status: number | null }>; healthy: number; total: number };
    expect(body.total).toBe(2);
    expect(body.healthy).toBe(1);
    expect(body.data.find((c) => c.id === 1)).toMatchObject({ ok: true, http_status: 200 });
    expect(body.data.find((c) => c.id === 2)).toMatchObject({ ok: false, http_status: 401 });
    const text = JSON.stringify(body);
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(BAD);
    const rows = sqlite.prepare(`SELECT id, status, last_checked_at FROM api_keys ORDER BY id`).all() as Array<{ status: string; last_checked_at: string | null }>;
    expect(rows.map((r) => r.status)).toEqual(['ok', 'error']);
    expect(rows.every((r) => r.last_checked_at)).toBe(true);
  });

  it('key_status lists rows without encrypted material', async () => {
    const res = await runApiTuningOp(db, 'key_status', {}, env);
    const body = (await res.json()) as { data: unknown[] };
    expect(body.data).toHaveLength(2);
    expect(JSON.stringify(body)).not.toMatch(/encrypted_key|auth_tag/);
  });

  it('tune_model disables and re-enables a model for real', async () => {
    const off = await runApiTuningOp(db, 'tune_model', { model_id: 'test-model', enabled: false }, env);
    expect(((await off.json()) as { model: { enabled: number } }).model.enabled).toBe(0);
    expect(sqlite.prepare(`SELECT enabled FROM models WHERE id='test-model'`).get()).toEqual({ enabled: 0 });
    const on = await runApiTuningOp(db, 'tune_model', { model_id: 'test-model', enabled: true }, env);
    expect(((await on.json()) as { model: { enabled: number } }).model.enabled).toBe(1);
  });

  it('tune_model 404s an unknown model; an unknown op 400s', async () => {
    expect((await runApiTuningOp(db, 'tune_model', { model_id: 'nope', enabled: true }, env)).status).toBe(404);
    expect((await runApiTuningOp(db, 'teleport', {}, env)).status).toBe(400);
  });
});
