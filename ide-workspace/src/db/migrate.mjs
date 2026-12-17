// src/db/migrate.mjs — ordered, idempotent migration runner over node:sqlite.
// Applies every *.sql file in src/db/migrations in filename order, inside a transaction,
// records (name, checksum, applied_at) and refuses to run if a previously applied file changed.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(HERE, 'migrations');
export const DEFAULT_DB_PATH = resolve(HERE, '../../data/accounting.db');

function checksum(sql) {
  return createHash('sha256').update(sql).digest('hex').slice(0, 16);
}

export function listMigrations(dir = MIGRATIONS_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, path: join(dir, name), sql: readFileSync(join(dir, name), 'utf8') }));
}

export function openDb(dbPath = DEFAULT_DB_PATH) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  return db;
}

export function migrate(db, { dir = MIGRATIONS_DIR } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name       TEXT PRIMARY KEY,
    checksum   TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const applied = new Map(
    db.prepare('SELECT name, checksum FROM schema_migrations').all().map((r) => [r.name, r.checksum]),
  );

  const result = { applied: [], skipped: [], changed: [] };

  for (const m of listMigrations(dir)) {
    const sum = checksum(m.sql);
    if (applied.has(m.name)) {
      if (applied.get(m.name) !== sum) result.changed.push(m.name);
      else result.skipped.push(m.name);
      continue;
    }
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare(
        "INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
      ).run(m.name, sum);
      db.exec('COMMIT');
      result.applied.push(m.name);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${m.name} failed: ${err.message}`);
    }
  }

  if (result.changed.length > 0) {
    throw new Error(
      `applied migration files changed on disk: ${result.changed.join(', ')} — add a new migration instead`,
    );
  }
  return result;
}

// CLI entry point: node src/db/migrate.mjs [dbPath]
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const dbPath = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_DB_PATH;
  const db = openDb(dbPath);
  const out = migrate(db);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  console.log(JSON.stringify({ dbPath, ...out, tables }, null, 2));
  db.close();
}
