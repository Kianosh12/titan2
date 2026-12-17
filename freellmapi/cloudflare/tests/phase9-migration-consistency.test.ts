/**
 * Phase 9 closure — migration folder consistency.
 *
 * The local dev D1 drifted because migrations were applied by hand per file and
 * wrangler had no `migrations_dir`, so nothing enforced the set. This test pins
 * the contract the folder now relies on: every migration is additive and
 * re-runnable (no DROP, every CREATE carries IF NOT EXISTS), the whole set
 * applies cleanly in filename order to an empty database, and applying it twice
 * changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const dir = fileURLToPath(new URL('../d1/migrations/', import.meta.url).href);
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

function apply(db: Database.Database, sql: string) {
  db.exec(sql);
}

describe('Phase 9 — migration folder consistency', () => {
  it('lists the migrations in numeric order', () => {
    expect(files).toEqual([
      '0001_missions.sql',
      '0002_mission_recovery.sql',
      '0003_mission_tool_budget.sql',
      '0004_storm_connect.sql',
      '0005_connection_requests.sql',
      '0006_connect_lifecycle_capabilities.sql',
      '0007_connect_execution_intelligence.sql',
      '0008_neuromesh.sql',
      '0009_phase6_memory.sql',
      '0010_memory_sources.sql',
      '0011_learning_lifecycle.sql',
      '0012_stage5_evolution.sql',
      '0013_stage5_evolution_plane.sql',
      '0014_stage5_simulation.sql',
      '0015_stage5_activation.sql',
      '0016_mission_cli_sessions.sql',
      '0017_mission_budget_ledger.sql',
      '0018_mission_execution_lease.sql',
      '0019_nora_request_nonces.sql',
    ]);
  });

  it('every migration is additive: no DROP and every CREATE is IF NOT EXISTS', () => {
    for (const file of files) {
      const sql = readFileSync(dir + file, 'utf8');
      expect(sql, `${file} drops an object`).not.toMatch(/\bDROP\s+(TABLE|INDEX|COLUMN)\b/i);
      const creates = sql.match(/\bCREATE\s+(TABLE|INDEX|UNIQUE INDEX)\b/gi) ?? [];
      const guarded = sql.match(/\bCREATE\s+(TABLE|INDEX|UNIQUE INDEX)\s+IF\s+NOT\s+EXISTS\b/gi) ?? [];
      expect(guarded.length, `${file} has an unguarded CREATE`).toBe(creates.length);
    }
  });

  it('the whole set applies to an empty database and is safe to re-run', () => {
    const db = new Database(':memory:');
    for (const file of files) apply(db, readFileSync(dir + file, 'utf8'));
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
      (r) => r.name,
    );
    for (const expected of [
      'missions',
      'mission_runtime_state',
      'mission_task_state',
      'mission_attempts',
      'mission_resume_leases',
      'mission_budget_state',
      'connect_connections',
      'connect_requests',
      'connect_executions',
      'phase6_memory_sources',
      'learning_rewards',
      'learning_adaptations',
      'neuromesh_organization_versions',
      'neuromesh_organization_active',
      'neuromesh_evolution_diagnoses',
      'neuromesh_evolution_proposals',
      'neuromesh_evolution_transitions',
      'neuromesh_evolution_decisions',
      'neuromesh_evolution_comparisons',
      'neuromesh_simulation_runs',
      'neuromesh_simulation_trials',
      'neuromesh_simulation_comparisons',
      'neuromesh_simulation_reports',
      'neuromesh_simulation_decisions',
      'neuromesh_activation_authorizations',
      'neuromesh_activation_requests',
      'neuromesh_activation_records',
      'neuromesh_activation_transitions',
      'neuromesh_rollout_stages',
      'neuromesh_rollout_routes',
      'neuromesh_rollout_assignments',
      'neuromesh_rollout_observations',
      'neuromesh_rollback_decisions',
      'neuromesh_rollback_records',
      'neuromesh_activation_recovery',
    ]) {
      expect(tables).toContain(expected);
    }
    for (const file of files) apply(db, readFileSync(dir + file, 'utf8'));
    const after = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
    expect(after.n).toBe(tables.length);
    db.close();
  });
});
