-- Agent Factory durable state (AMX-Nora Phase B). Additive tables only.

CREATE TABLE IF NOT EXISTS factory_executions (
  execution_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  request_json TEXT NOT NULL,
  plan_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_factory_executions_owner ON factory_executions (owner_id, created_at);

CREATE TABLE IF NOT EXISTS factory_plans (
  plan_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES factory_executions (execution_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (execution_id, version)
);
CREATE INDEX IF NOT EXISTS idx_factory_plans_owner ON factory_plans (owner_id);

CREATE TABLE IF NOT EXISTS factory_artifacts (
  artifact_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES factory_executions (execution_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  blueprint_id TEXT,
  personal_bot_id TEXT,
  agent_id TEXT,
  group_id TEXT,
  version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (execution_id, kind, subject_key, version)
);
CREATE INDEX IF NOT EXISTS idx_factory_artifacts_owner ON factory_artifacts (owner_id, execution_id);

CREATE TABLE IF NOT EXISTS factory_improvement_proposals (
  proposal_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  status TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_factory_improvement_owner ON factory_improvement_proposals (owner_id, bot_id);
