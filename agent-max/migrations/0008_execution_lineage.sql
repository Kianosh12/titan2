-- Agent Max production hardening: explicit resume lineage for executions.
-- Companion table keeps the migration additive (SQLite has no
-- ADD COLUMN IF NOT EXISTS). Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS execution_lineage (
  execution_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  parent_execution_id TEXT,
  resumed_from_execution_id TEXT,
  resume_generation INTEGER NOT NULL DEFAULT 0,
  lineage_root_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_lineage_owner_parent
  ON execution_lineage (owner_id, parent_execution_id);

CREATE INDEX IF NOT EXISTS idx_execution_lineage_owner_root
  ON execution_lineage (owner_id, lineage_root_id, resume_generation);

INSERT OR IGNORE INTO execution_lineage
  (execution_id, owner_id, parent_execution_id, resumed_from_execution_id,
   resume_generation, lineage_root_id, created_at)
SELECT execution_id, owner_id, NULL, NULL, 0, execution_id, created_at
FROM executions;
