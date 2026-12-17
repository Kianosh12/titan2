/**
 * Versioned D1 migrations (M2.3). Kept as data so runtime-neutral source has
 * no filesystem dependency; the adapter executes each statement in one batch.
 */

export interface DurableMigration {
  version: string;
  statements: readonly string[];
}

export const DURABLE_MIGRATIONS: readonly DurableMigration[] = [
  {
    version: '0001_durable',
    statements: [
      "CREATE TABLE IF NOT EXISTS missions (\n  mission_id      TEXT PRIMARY KEY,\n  revision        INTEGER NOT NULL CHECK (revision >= 0),\n  commit_token    TEXT NOT NULL,\n  state           TEXT NOT NULL,\n  plan_version    INTEGER NOT NULL CHECK (plan_version >= 0),\n  next_unit_index INTEGER NOT NULL CHECK (next_unit_index >= 0),\n  brain_id        TEXT NOT NULL,\n  updated_at      TEXT NOT NULL\n)",
      "CREATE TABLE IF NOT EXISTS checkpoints (\n  checkpoint_id   TEXT PRIMARY KEY,\n  mission_id      TEXT NOT NULL,\n  revision        INTEGER NOT NULL,\n  sequence        INTEGER NOT NULL,\n  idempotency_key TEXT NOT NULL UNIQUE,\n  commit_token    TEXT NOT NULL,\n  schema_version  TEXT NOT NULL,\n  contract_version TEXT NOT NULL,\n  envelope_json   TEXT NOT NULL,\n  digest          TEXT NOT NULL CHECK (length(digest) = 64),\n  created_at      TEXT NOT NULL,\n  UNIQUE (mission_id, sequence),\n  FOREIGN KEY (mission_id) REFERENCES missions (mission_id)\n)",
      "CREATE TABLE IF NOT EXISTS mission_events (\n  event_id         TEXT PRIMARY KEY,\n  mission_id       TEXT NOT NULL,\n  revision         INTEGER NOT NULL,\n  sequence         INTEGER NOT NULL,\n  event_kind       TEXT NOT NULL,\n  event_type       TEXT NOT NULL,\n  stage_id         TEXT,\n  brain_id         TEXT NOT NULL,\n  correlation_id   TEXT NOT NULL,\n  idempotency_key  TEXT,\n  recorded_at      TEXT NOT NULL,\n  logical_sequence INTEGER NOT NULL,\n  payload_json     TEXT NOT NULL,\n  schema_version   TEXT NOT NULL,\n  UNIQUE (mission_id, sequence),\n  FOREIGN KEY (mission_id) REFERENCES missions (mission_id)\n)",
      "CREATE TABLE IF NOT EXISTS idempotency_records (\n  mission_id      TEXT NOT NULL,\n  idempotency_key TEXT NOT NULL,\n  plan_version    INTEGER NOT NULL,\n  unit_index      INTEGER NOT NULL,\n  stage_id        TEXT NOT NULL,\n  payload_digest  TEXT NOT NULL,\n  checkpoint_id   TEXT NOT NULL,\n  commit_token    TEXT NOT NULL,\n  revision        INTEGER NOT NULL,\n  sequence        INTEGER NOT NULL,\n  created_at      TEXT NOT NULL,\n  PRIMARY KEY (mission_id, idempotency_key),\n  FOREIGN KEY (mission_id) REFERENCES missions (mission_id)\n)",
      "CREATE TABLE IF NOT EXISTS execution_leases (\n  mission_id    TEXT PRIMARY KEY,\n  lease_id      TEXT NOT NULL,\n  owner_id      TEXT NOT NULL,\n  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),\n  revision      INTEGER NOT NULL,\n  acquired_at   TEXT NOT NULL,\n  expires_at    TEXT NOT NULL,\n  renewals      INTEGER NOT NULL DEFAULT 0,\n  FOREIGN KEY (mission_id) REFERENCES missions (mission_id)\n)",
      "CREATE TABLE IF NOT EXISTS recovery_metadata (\n  mission_id    TEXT PRIMARY KEY,\n  request_id    TEXT NOT NULL,\n  state         TEXT NOT NULL,\n  attempts      INTEGER NOT NULL,\n  checkpoint_id TEXT,\n  reasons_json  TEXT NOT NULL,\n  updated_at    TEXT NOT NULL,\n  FOREIGN KEY (mission_id) REFERENCES missions (mission_id)\n)",
      "CREATE TABLE IF NOT EXISTS commit_tokens (\n  commit_token TEXT PRIMARY KEY,\n  mission_id   TEXT NOT NULL,\n  created_at   TEXT NOT NULL\n)",
      "CREATE INDEX IF NOT EXISTS idx_events_mission_sequence ON mission_events (mission_id, sequence)",
      "CREATE INDEX IF NOT EXISTS idx_checkpoints_mission_revision ON checkpoints (mission_id, revision)",
    ],
  },
];
