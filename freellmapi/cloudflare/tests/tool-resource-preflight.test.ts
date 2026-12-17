/**
 * Resource-aware preflight (Phase B) — real SQLite behind a D1-shaped adapter,
 * so the readiness verdict comes from rows the Resource Manager would read.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  checkResourceReadiness,
  checkToolReadiness,
  describeToolReadiness,
  withResourceReadiness,
} from '../src/agent-core/tool-preflight';

const schema = readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8');

/** Minimal D1-shaped adapter over better-sqlite3 (prepare/bind/first). */
function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      // D1 uses ?1-style numbered placeholders; better-sqlite3 only takes `?`.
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

function seeded(): D1Database {
  const db = new Database(':memory:');
  db.exec(schema);
  const insert = db.prepare(
    'INSERT INTO resources (id, category, name, endpoint, credential_ref, scopes, state) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run('res-http-healthy', 'http', 'docs', 'https://example.com', '', '[]', 'healthy');
  insert.run('res-http-unprobed', 'http', 'staging', 'https://staging.example.com', '', '[]', 'registered');
  insert.run('res-ssh', 'ssh', 'prod-box', 'ssh://box', 'ssh/prod', '[]', 'healthy');
  insert.run('res-broken', 'http', 'flaky', 'https://flaky.example.com', '', '[]', 'unreachable');
  return d1(db);
}

describe('checkResourceReadiness', () => {
  it('is a no-op when the task names no resource', async () => {
    const r = await checkResourceReadiness(undefined, { db: seeded() });
    expect(r).toEqual({ checked: true, ready: true, missing: [], preparedOnly: [], unready: [] });
  });

  it('accepts a healthy registered resource', async () => {
    const r = await checkResourceReadiness(['res-http-healthy'], { db: seeded() });
    expect(r.ready).toBe(true);
    expect(r.unready).toEqual([]);
  });

  it('never calls a prepared-only category ready', async () => {
    const r = await checkResourceReadiness(['res-ssh'], { db: seeded() });
    expect(r.ready).toBe(false);
    expect(r.preparedOnly).toEqual(['res-ssh']);
  });

  it('never calls an unprobed or failing state ready', async () => {
    const r = await checkResourceReadiness(['res-http-unprobed', 'res-broken'], { db: seeded() });
    expect(r.ready).toBe(false);
    expect(r.unready.map((u) => u.id)).toEqual(['res-http-unprobed', 'res-broken']);
    expect(r.unready[0]!.reason).toMatch(/registered/);
    expect(r.unready[1]!.reason).toMatch(/unreachable/);
  });

  it('reports an unregistered id as missing', async () => {
    const r = await checkResourceReadiness(['nope'], { db: seeded() });
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(['nope']);
  });

  it('fails closed when no Resource Manager is available at all', async () => {
    const r = await checkResourceReadiness(['res-http-healthy'], {});
    expect(r.checked).toBe(false);
    expect(r.ready).toBe(false);
    expect(r.unready[0]!.reason).toMatch(/unavailable/);
  });
});

describe('withResourceReadiness / describeToolReadiness', () => {
  it('keeps tool readiness untouched when resources are fine', async () => {
    const tools = checkToolReadiness(['read_file'], { allowSensitive: false });
    const combined = withResourceReadiness(tools, await checkResourceReadiness(['res-http-healthy'], { db: seeded() }));
    expect(combined).toEqual({ ready: true, missing: [], requiresApproval: [] });
  });

  it('blocks when a resource is not ready even though every tool exists', async () => {
    const tools = checkToolReadiness(['read_file'], { allowSensitive: false });
    const combined = withResourceReadiness(tools, await checkResourceReadiness(['res-ssh'], { db: seeded() }));
    expect(combined.ready).toBe(false);
    expect(describeToolReadiness(combined)).toMatch(/prepared-only/);
  });

  it('keeps a missing tool a blocking problem regardless of resources', async () => {
    const tools = checkToolReadiness(['not_a_tool'], { allowSensitive: false });
    const combined = withResourceReadiness(tools, await checkResourceReadiness([], { db: seeded() }));
    expect(combined.ready).toBe(false);
    expect(describeToolReadiness(combined)).toMatch(/not_a_tool/);
  });
});
