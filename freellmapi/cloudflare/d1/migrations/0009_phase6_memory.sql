-- Phase 6 memory (the Library's `MEMORY_MIGRATIONS`, applied to the Worker's D1).
-- Source of truth: neuromesh/src/memory/durable.ts — keep these statements in
-- sync; the Worker never creates tables at request time.

CREATE TABLE IF NOT EXISTS phase6_memory_records (
  memory_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  category TEXT NOT NULL,
  stage TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  owner_brain_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  record_json TEXT NOT NULL,
  PRIMARY KEY (memory_id, revision)
);
CREATE INDEX IF NOT EXISTS phase6_memory_owner ON phase6_memory_records (owner_brain_id, memory_id);
CREATE INDEX IF NOT EXISTS phase6_memory_mission ON phase6_memory_records (mission_id, memory_id);

CREATE TABLE IF NOT EXISTS phase6_memory_tombstones (
  tombstone_id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  last_revision INTEGER NOT NULL,
  reason TEXT NOT NULL,
  record_digest TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  tombstoned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS phase6_memory_tombstone_memory ON phase6_memory_tombstones (memory_id);
CREATE UNIQUE INDEX IF NOT EXISTS phase6_memory_tombstone_one_per_memory ON phase6_memory_tombstones (memory_id);

CREATE TABLE IF NOT EXISTS phase6_memory_tombstone_digests (
  tombstone_id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  digest TEXT NOT NULL
);
