-- Storm Connect (Phase 3A) — connection health evidence and capability state.
--
-- Companion tables only: `connect_connections.status` stays the single source
-- of truth for the persisted lifecycle. Operational states (discovering,
-- auth_required, testing, degraded, recovering, ready, …) are derived at read
-- time from that status plus the health row below, never stored.
--
-- Additive and re-appliable: SQLite has no `ADD COLUMN IF NOT EXISTS`, so no
-- existing table is altered (same rule as 0002_mission_recovery.sql).

CREATE TABLE IF NOT EXISTS connect_health_state (
  connection_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  last_checked_at TEXT,
  last_ok_at TEXT,
  failure_kind TEXT CHECK (failure_kind IN ('authentication', 'authorization', 'network', 'rate_limit', 'configuration', 'unknown')),
  retryable INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  expiry_source TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_connect_health_owner
  ON connect_health_state (owner_id);

-- Per-connection capability evidence. A capability row exists only after a
-- real observation: static declarations are capped at 'documented' in code and
-- 'tested'/'verified' require a real gateway execution.
CREATE TABLE IF NOT EXISTS connect_capability_state (
  connection_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('discovered', 'documented', 'configured', 'tested', 'verified', 'unavailable')),
  source TEXT NOT NULL,
  detail TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (connection_id, capability_id)
);

CREATE INDEX IF NOT EXISTS idx_connect_capability_owner
  ON connect_capability_state (owner_id, connection_id);
