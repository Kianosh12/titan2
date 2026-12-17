-- Agent Max production hardening: durable tool invocation state for
-- crash-safe, idempotent tool execution. Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS tool_invocations (
  invocation_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  lineage_root_id TEXT NOT NULL,
  plan_step_id TEXT,
  tool_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'outcome_unknown')),
  idempotent INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_owner_execution
  ON tool_invocations (owner_id, execution_id);

CREATE INDEX IF NOT EXISTS idx_tool_invocations_owner_root
  ON tool_invocations (owner_id, lineage_root_id);
