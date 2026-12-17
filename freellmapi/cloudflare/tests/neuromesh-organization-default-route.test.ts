/**
 * Organization default route healing.
 *
 * A stored `default_route` that the live catalog no longer offers (the stale
 * `gpt-oss-120b` default) must not reach a keyless provider: `load` repairs it
 * to the first FreePi route in the same document, in place, so a mission
 * request without `model_route` resolves to a valid route. A route still in
 * the catalog is never touched — an unavailable one is refused at creation
 * with a named error instead of being switched silently.
 */
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OrganizationStore } from '../src/neuromesh/organization';

const migration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0008_neuromesh.sql', import.meta.url).href),
  'utf8',
);

function d1(sqlite: Database.Database): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => sqlite.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: sqlite.prepare(positional).run(...(params as never[])).changes } }),
      all: async () => ({ results: sqlite.prepare(positional).all(...(params as never[])) }),
    };
  };
  return { prepare: (sql: string) => make(sql, []), batch: async () => [] } as unknown as D1Database;
}

function doc(defaultRoute: string | null): string {
  return JSON.stringify({
    object: 'neuromesh.organization',
    revision: 7,
    updated_at: new Date().toISOString(),
    default_route: defaultRoute,
    units: [
      {
        unit_id: 'unit-core',
        title: 'Core',
        enabled: true,
        teams: [],
      },
    ],
  });
}

const freepiRoutes = ['freepi:particle', 'freepi:deepseek-v4.1-flash', 'freepi:glm-5.3-flash'];

function storeWith(defaultRoute: string | null): { store: OrganizationStore; sqlite: Database.Database } {
  const sqlite = new Database(':memory:');
  sqlite.exec(migration);
  sqlite
    .prepare('INSERT INTO neuromesh_organization (id, revision, document, updated_at) VALUES (1, 7, ?, ?)')
    .run(doc(defaultRoute), new Date().toISOString());
  return { store: new OrganizationStore(d1(sqlite)), sqlite };
}

describe('OrganizationStore.load heals a stale default route', () => {
  it('replaces a catalog-absent default with the first FreePi route and keeps revision and units', async () => {
    const { store, sqlite } = storeWith('gpt-oss-120b');
    const loaded = await store.load(freepiRoutes);
    expect(loaded.default_route).toBe('freepi:particle');
    expect(loaded.revision).toBe(7);
    expect(loaded.units[0]?.unit_id).toBe('unit-core');
    // The repair is read-path only: the stored document keeps its history
    // until a real write happens, so nothing is silently rewritten on disk.
    const row = sqlite.prepare('SELECT document FROM neuromesh_organization WHERE id = 1').get() as { document: string };
    expect(JSON.parse(row.document).default_route).toBe('gpt-oss-120b');
  });

  it('keeps a FreePi default and a still-known catalog route untouched', async () => {
    const freepi = await storeWith('freepi:glm-5.3-flash').store.load(freepiRoutes);
    expect(freepi.default_route).toBe('freepi:glm-5.3-flash');
    const groq = await storeWith('gpt-oss-20b').store.load(['gpt-oss-20b', ...freepiRoutes]);
    expect(groq.default_route).toBe('gpt-oss-20b');
  });

  it('falls back to null when the catalog offers no route at all', async () => {
    const loaded = await storeWith('gpt-oss-120b').store.load([]);
    expect(loaded.default_route).toBeNull();
  });
});
