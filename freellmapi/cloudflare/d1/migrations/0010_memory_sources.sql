-- Stage 4 provenance lineage (additive).
--
-- One append-only row per cited origin of a memory revision. `source_digest`
-- identifies the cited artifact; `root_digest` identifies the lineage root, so
-- several URLs, tasks or documents derived from one root share it and count as
-- one independent source. Independence is derived from these rows, never
-- claimed by the caller.
--
-- No existing table is altered. The primary key makes duplicate event delivery
-- idempotent; the indexes serve root collapse, digest lookup and producer
-- correlation.

CREATE TABLE IF NOT EXISTS phase6_memory_sources (
  memory_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  source_digest TEXT NOT NULL,
  root_digest TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  producer_kind TEXT NOT NULL,
  producer_id TEXT NOT NULL,
  model_id TEXT,
  provider TEXT,
  mission_id TEXT NOT NULL,
  task_id TEXT,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (memory_id, revision, source_digest)
);

CREATE INDEX IF NOT EXISTS phase6_memory_sources_root ON phase6_memory_sources (root_digest, memory_id);
CREATE INDEX IF NOT EXISTS phase6_memory_sources_digest ON phase6_memory_sources (source_digest, memory_id);
CREATE INDEX IF NOT EXISTS phase6_memory_sources_mission ON phase6_memory_sources (mission_id, producer_id);
