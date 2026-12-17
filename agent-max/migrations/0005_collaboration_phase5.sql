-- Agent Max Phase 5 (Nora Multi-Agent & Collaboration): delegations,
-- collaboration groups, member bots, dependency-aware group tasks,
-- structured group messages and shared evidence. Additive only.

CREATE TABLE IF NOT EXISTS nora_delegations (
  delegation_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  parent_bot_id TEXT NOT NULL,
  delegate_bot_id TEXT NOT NULL,
  parent_execution_id TEXT,
  execution_id TEXT,
  task TEXT NOT NULL,
  depth INTEGER NOT NULL,
  status TEXT NOT NULL,
  result_summary TEXT,
  error_category TEXT,
  error_message TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_nora_delegations_owner
  ON nora_delegations (owner_id, delegation_id);

CREATE TABLE IF NOT EXISTS nora_groups (
  group_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nora_groups_owner
  ON nora_groups (owner_id, group_id);

CREATE TABLE IF NOT EXISTS nora_group_members (
  group_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (group_id, bot_id)
);

CREATE TABLE IF NOT EXISTS nora_group_tasks (
  task_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  assigned_bot_id TEXT,
  status TEXT NOT NULL,
  result_summary TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, group_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_nora_group_tasks_group
  ON nora_group_tasks (owner_id, group_id);

CREATE TABLE IF NOT EXISTS nora_group_messages (
  message_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  sender_bot_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  dedupe_key TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, group_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_nora_group_messages_group
  ON nora_group_messages (owner_id, group_id, created_at);

CREATE TABLE IF NOT EXISTS nora_group_evidence (
  evidence_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  source_bot_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nora_group_evidence_group
  ON nora_group_evidence (owner_id, group_id, shared);
