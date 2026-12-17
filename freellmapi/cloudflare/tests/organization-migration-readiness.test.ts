/**
 * Migration readiness for the Stage 5 organization plane.
 *
 * Two schemas meet in production: a fresh database that applies every migration
 * in order, and a database that already carries the pre-Stage-5 schema and is
 * upgraded. Both must answer the same way, and a database missing 0012 must say
 * so by name — never answer as if the canonical baseline were an activated
 * organization.
 */

import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { OrganizationVersionStore, resolveMissionOrganization } from '../src/neuromesh/organization-version';

const MIGRATIONS = fileURLToPath(new URL('../d1/migrations', import.meta.url).href);

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function sql(name: string): string {
  return readFileSync(`${MIGRATIONS}/${name}`, 'utf8');
}

function d1(db: Database.Database): D1Database {
  return {
    prepare(statement: string) {
      const positional = statement.replace(/\?\d+/g, '?');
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

/** Every migration, in order, exactly as `wrangler d1 migrations apply` does. */
function migrated(): { env: D1Database; raw: Database.Database } {
  const raw = new Database(':memory:');
  for (const file of migrationFiles()) raw.exec(sql(file));
  return { env: d1(raw), raw };
}

/** The schema as it stood before Stage 5: 0001 through 0011 only. */
function preStage5(): { env: D1Database; raw: Database.Database } {
  const raw = new Database(':memory:');
  for (const file of migrationFiles().filter((f) => f < '0012')) raw.exec(sql(file));
  return { env: d1(raw), raw };
}

describe('organization plane — migration readiness', () => {
  it('a fresh database ends at the canonical organization, not an activated one', async () => {
    const { env } = migrated();
    const resolution = await new OrganizationVersionStore(env).resolve();
    expect(resolution.version.source).toBe('canonical');
    expect(resolution.version.revision).toBe(0);
    expect(resolution.fallback?.reason).toBe('no_active_version');
    expect(resolution.version.shape.teams.length).toBeGreaterThan(0);
  });

  it('a pre-Stage-5 database upgraded in place keeps its rows and resolves the same way', async () => {
    const { env, raw } = preStage5();
    // A mission recorded before the upgrade must survive it.
    await env
      .prepare(
        "INSERT INTO missions (mission_id, objective, status, created_at, updated_at) VALUES ('mission-legacy', 'before the upgrade', 'completed', '2026-01-01', '2026-01-01')",
      )
      .run();

    const pending = await resolveMissionOrganization(env);
    expect(pending.status).toBe('unavailable');
    expect(pending.status === 'unavailable' ? pending.code : '').toBe('migration_not_applied');

    for (const file of migrationFiles().filter((f) => f >= '0012')) raw.exec(sql(file));

    const resolution = await new OrganizationVersionStore(env).resolve();
    expect(resolution.version.revision).toBe(0);
    expect(resolution.version.source).toBe('canonical');
    const kept = await env.prepare("SELECT objective FROM missions WHERE mission_id = 'mission-legacy'").first<{ objective: string }>();
    expect(kept?.objective).toBe('before the upgrade');
  });
});
