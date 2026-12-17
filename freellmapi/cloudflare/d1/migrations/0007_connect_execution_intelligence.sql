-- Storm Connect — Phase 3B, execution intelligence.
--
-- Additive only: three companion tables next to 0004/0006. No existing table is
-- altered (SQLite has no ADD COLUMN IF NOT EXISTS), and the persisted connection
-- status set stays `pending | connected | expired | disabled | error`.
--
--   connect_discovered_capabilities — capabilities learned from a live source
--     (OpenAPI/Swagger, MCP tool list, provider docs) vs. the ones declared in
--     code. One row per (connection, capability); a capability that disappears
--     from its source is marked `unavailable`, never deleted, so the loss stays
--     visible.
--   connect_capability_verifications — append-only evidence history. Each row
--     is one observation with its timestamp; the ladder is never inferred from
--     the row's mere existence.
--   connect_executions — idempotency records for task retries plus the last
--     success/failure of every (connection, capability).

CREATE TABLE IF NOT EXISTS connect_discovered_capabilities (
  connection_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  description TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'read',
  input_schema TEXT,
  output_schema TEXT,
  required_scopes TEXT,
  risk_level TEXT NOT NULL DEFAULT 'low',
  verification_status TEXT NOT NULL DEFAULT 'documented',
  source TEXT NOT NULL DEFAULT 'documented',
  source_evidence TEXT,
  availability_status TEXT NOT NULL DEFAULT 'available',
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (connection_id, capability_id)
);

CREATE INDEX IF NOT EXISTS idx_connect_discovered_owner
  ON connect_discovered_capabilities (owner_id, connection_id, availability_status);

CREATE TABLE IF NOT EXISTS connect_capability_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  evidence TEXT,
  verified_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_connect_verifications_capability
  ON connect_capability_verifications (connection_id, capability_id, verified_at);

CREATE TABLE IF NOT EXISTS connect_executions (
  owner_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_connect_executions_connection
  ON connect_executions (owner_id, connection_id, updated_at);
