-- Mission-scoped CLI conversations (Agent Pro).
--
-- One row per mission: the FreePi CLI session id that mission's turns run in.
-- Written only by src/agent-core/mission-store.ts; the bridge owns the pane and
-- the conversation on disk. A new mission never reads another mission's row,
-- so transient CLI state can never leak between missions; a resume reads its
-- own row and reconnects to the same conversation.
CREATE TABLE IF NOT EXISTS mission_cli_sessions (
  mission_id TEXT PRIMARY KEY REFERENCES missions(mission_id) ON DELETE CASCADE,
  cli_session_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
