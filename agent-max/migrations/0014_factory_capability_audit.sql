-- Factory capability assignment and permission grant audit (additive).
-- Separates blueprint capability assignment from tool permission grants and
-- records the server policy provenance for every decision.

CREATE TABLE IF NOT EXISTS factory_capability_audit (
  grant_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES factory_executions(execution_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  capability_kind TEXT NOT NULL CHECK (capability_kind IN ('tool', 'skill')),
  capability_ref TEXT NOT NULL,
  assigned INTEGER NOT NULL CHECK (assigned IN (0, 1)),
  permission_granted INTEGER CHECK (permission_granted IN (0, 1)),
  decision TEXT NOT NULL CHECK (decision IN ('granted', 'denied_by_policy', 'denied_default')),
  policy_id TEXT NOT NULL,
  policy_source TEXT NOT NULL CHECK (policy_source IN ('policy', 'deny_default', 'legacy_tool_policy')),
  request_source TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (execution_id, role_key, capability_kind, capability_ref)
);

CREATE INDEX IF NOT EXISTS idx_factory_capability_audit_owner_execution
  ON factory_capability_audit (owner_id, execution_id);
