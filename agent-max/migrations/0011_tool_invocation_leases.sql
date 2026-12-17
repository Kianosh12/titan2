-- Agent Max hardening: lease + fencing token state for tool invocations.
-- One active lease row per invocation; fencing_token is monotonic and
-- persistent per invocation (incremented on every claim/reclaim). The
-- lease is a companion table so the migration stays additive and safe to
-- re-run on existing databases. Additive only.

CREATE TABLE IF NOT EXISTS tool_invocation_leases (
  invocation_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  lease_owner TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL,
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (invocation_id) REFERENCES tool_invocations (invocation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tool_invocation_leases_owner
  ON tool_invocation_leases (owner_id, invocation_id);
