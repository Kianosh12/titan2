-- Agent Max Phase 2 (AMX-P2-002): durable Personal Bot storage.
-- Additive only; safe to re-run (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS personal_bots (
  id TEXT PRIMARY KEY,                -- bot_<uuid>
  owner_id TEXT NOT NULL,             -- own_<uuid>; every query scopes on it
  agent_id TEXT NOT NULL,             -- agt_<uuid>, stable AgentDefinition reference
  display_name TEXT NOT NULL,
  description TEXT,
  avatar TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  active_version INTEGER NOT NULL CHECK (active_version >= 1),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  metadata_json TEXT,
  CHECK ((status = 'archived') = (archived_at IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS agent_definitions (
  id TEXT NOT NULL,                   -- agt_<uuid>
  owner_id TEXT NOT NULL,             -- own_<uuid>
  version INTEGER NOT NULL CHECK (version >= 1),
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE INDEX IF NOT EXISTS idx_agent_definitions_owner ON agent_definitions (owner_id, id, version);

CREATE INDEX IF NOT EXISTS idx_personal_bots_owner ON personal_bots (owner_id, created_at);
-- An owner holds at most one default bot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_personal_bots_owner_default
  ON personal_bots (owner_id) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS personal_bot_conversations (
  bot_id TEXT NOT NULL REFERENCES personal_bots (id),
  owner_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,      -- cnv_<uuid>, stable id — never a name
  bound_at TEXT NOT NULL,
  PRIMARY KEY (bot_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_personal_bot_conversations_owner ON personal_bot_conversations (owner_id, bot_id);
