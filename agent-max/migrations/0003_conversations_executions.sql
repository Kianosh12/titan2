-- Agent Max Phase 3 (AMX-P3-001): durable conversations, messages,
-- executions, events and idempotency keys. Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,                -- cnv_<uuid>
  owner_id TEXT NOT NULL,             -- own_<uuid>
  bot_id TEXT NOT NULL,               -- bot_<uuid>
  title TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversations_owner_bot
  ON conversations (owner_id, bot_id, updated_at);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,                -- msg_<uuid>
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  execution_id TEXT,
  dedupe_key TEXT,
  sequence INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, sequence)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_dedupe
  ON conversation_messages (conversation_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conversation_sequence
  ON conversation_messages (conversation_id, sequence);

CREATE INDEX IF NOT EXISTS idx_messages_execution
  ON conversation_messages (conversation_id, execution_id);

CREATE TABLE IF NOT EXISTS executions (
  execution_id TEXT PRIMARY KEY,      -- exc_<uuid>
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  conversation_id TEXT,
  correlation_id TEXT,
  root_task_id TEXT,
  request_id TEXT,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_summary TEXT,
  failure_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_owner_request
  ON executions (owner_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_executions_owner_status
  ON executions (owner_id, status);

CREATE TABLE IF NOT EXISTS execution_events (
  event_id TEXT PRIMARY KEY,          -- evt_<uuid>
  owner_id TEXT NOT NULL,
  type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  envelope_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_events_owner
  ON execution_events (owner_id, occurred_at);
