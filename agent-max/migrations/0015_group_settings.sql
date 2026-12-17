-- Group persistence settings (configuration + archive state) for Nora
-- collaboration groups. Additive companion table; owner-scoped.

CREATE TABLE IF NOT EXISTS nora_group_settings (
  group_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  archived_at TEXT,
  config_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_nora_group_settings_owner
  ON nora_group_settings (owner_id, group_id);
