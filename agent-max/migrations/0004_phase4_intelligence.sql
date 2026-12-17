-- Agent Max Phase 4 (Nora Agent Intelligence): durable execution plans,
-- step/budget state, decision logs and restart checkpoints. Additive only.

CREATE TABLE IF NOT EXISTS execution_plans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  intent TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  steps_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  usage_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, execution_id)
);

CREATE INDEX IF NOT EXISTS idx_execution_plans_owner_exec
  ON execution_plans (owner_id, execution_id);

CREATE TABLE IF NOT EXISTS execution_checkpoints (
  execution_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  completed_step_ids_json TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_checkpoints_owner
  ON execution_checkpoints (owner_id, execution_id);
