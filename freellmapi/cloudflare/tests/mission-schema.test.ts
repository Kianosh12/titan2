/**
 * Phase B D1 migration — applied twice to a real SQLite database to prove it is
 * additive and repeatable, and that existing rows are never touched.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url).href), 'utf8');
const baseline = read('../d1/schema.sql');
const migration = read('../d1/migrations/0001_missions.sql');

function fresh(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(baseline);
  return db;
}

const MISSION_TABLES = ['missions', 'mission_documents', 'mission_tasks', 'mission_evidence', 'mission_events'];

function tables(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );
}

describe('0001_missions migration', () => {
  it('creates the five mission tables and is idempotent (second apply is a no-op)', () => {
    const db = fresh();
    db.exec(migration);
    const afterFirst = tables(db);
    for (const t of MISSION_TABLES) expect(afterFirst).toContain(t);

    expect(() => db.exec(migration)).not.toThrow();
    expect(tables(db)).toEqual(afterFirst);
  });

  it('leaves pre-existing tables and their rows untouched', () => {
    const db = fresh();
    db.prepare(
      "INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, enabled) VALUES ('openrouter', 'x/y', 'X', 1, 1, 1)",
    ).run();
    db.prepare("INSERT INTO resources (id, category, name, state) VALUES ('res-1', 'http', 'docs', 'healthy')").run();
    const modelsBefore = db.prepare('SELECT * FROM models').all();
    const resourcesBefore = db.prepare('SELECT * FROM resources').all();

    db.exec(migration);
    db.exec(migration);

    expect(db.prepare('SELECT * FROM models').all()).toEqual(modelsBefore);
    expect(db.prepare('SELECT * FROM resources').all()).toEqual(resourcesBefore);
  });

  it('keeps one row per (mission, kind, version) and cascades on mission delete', () => {
    const db = fresh();
    db.exec(migration);
    db.prepare("INSERT INTO missions (mission_id, objective) VALUES ('m-1', 'objective')").run();
    const insertDoc = db.prepare(
      "INSERT INTO mission_documents (mission_id, kind, version, payload) VALUES ('m-1', 'plan', 1, '{}')",
    );
    insertDoc.run();
    expect(() => insertDoc.run()).toThrow();
    db.prepare(
      "INSERT INTO mission_evidence (mission_id, plan_version, criterion_id, task_id, kind, detail) VALUES ('m-1', 1, 'REQ-a.AC-1', 't1', 'tool_execution', 'ok')",
    ).run();
    db.prepare("DELETE FROM missions WHERE mission_id = 'm-1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM mission_documents').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM mission_evidence').get()).toEqual({ n: 0 });
  });

  it('rejects a mission status outside the contract', () => {
    const db = fresh();
    db.exec(migration);
    expect(() =>
      db.prepare("INSERT INTO missions (mission_id, objective, status) VALUES ('m-2', 'o', 'invented')").run(),
    ).toThrow();
  });
});
