-- Storm Connect (Phase 1) — connections, per-agent grants, audit log.
-- Additive only: no existing table is touched. Safe to re-apply (IF NOT EXISTS).
--
-- Credentials are never stored in plaintext: `credential_encrypted_key`,
-- `credential_iv` and `credential_auth_tag` hold an AES-256-GCM envelope
-- produced by the worker's Credential Vault; `credential_keys` holds only the
-- NAMES of the stored credential fields.

CREATE TABLE IF NOT EXISTS connect_connections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('pending', 'connected', 'expired', 'disabled', 'error')),
  credential_keys TEXT NOT NULL DEFAULT '[]',
  credential_encrypted_key TEXT,
  credential_iv TEXT,
  credential_auth_tag TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  last_tested_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_connect_connections_owner
  ON connect_connections (owner_id, created_at);

CREATE TABLE IF NOT EXISTS connect_grants (
  connection_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'write', 'restricted')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (connection_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_connect_grants_owner
  ON connect_grants (owner_id, agent_id);

CREATE TABLE IF NOT EXISTS connect_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  capability TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'denied', 'error')),
  error_code TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_connect_audit_connection
  ON connect_audit (owner_id, connection_id, id);
