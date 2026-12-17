-- Agent Max Phase 6 (Nora Persistent Intelligence): owner-scoped memory,
-- experiences, skill registry, schedules and idempotent schedule runs.
-- Additive only.

CREATE TABLE IF NOT EXISTS nora_memories (
  memory_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  bot_id TEXT,
  conversation_id TEXT,
  memory_key TEXT,
  content TEXT NOT NULL,
  importance INTEGER NOT NULL DEFAULT 1,
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_execution_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_nora_memories_owner
  ON nora_memories (owner_id, scope, deleted_at);

CREATE TABLE IF NOT EXISTS nora_experiences (
  experience_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  execution_id TEXT,
  task_summary TEXT NOT NULL,
  outcome TEXT NOT NULL,
  lesson TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nora_experiences_owner
  ON nora_experiences (owner_id, bot_id, created_at);

CREATE TABLE IF NOT EXISTS nora_skills (
  skill_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  source_experience_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  validated_at TEXT,
  UNIQUE (owner_id, name)
);

CREATE INDEX IF NOT EXISTS idx_nora_skills_owner
  ON nora_skills (owner_id, skill_id);

CREATE TABLE IF NOT EXISTS nora_schedules (
  schedule_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  task TEXT NOT NULL,
  cadence_ms INTEGER NOT NULL,
  next_run_at TEXT NOT NULL,
  last_run_at TEXT,
  status TEXT NOT NULL,
  max_runs INTEGER,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nora_schedules_owner
  ON nora_schedules (owner_id, status, next_run_at);

CREATE TABLE IF NOT EXISTS nora_schedule_runs (
  run_id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  execution_id TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, schedule_id, scheduled_for)
);

CREATE INDEX IF NOT EXISTS idx_nora_schedule_runs_owner
  ON nora_schedule_runs (owner_id, schedule_id, created_at);
