-- Stage 5 P1 — active organization resolution.
--
-- Two tables, both additive and replay-safe:
--   neuromesh_organization_versions  one row per activated organization snapshot
--                                    (identity, digest and the pinned document)
--   neuromesh_organization_active    exactly one row (id = 1) holding the pointer
--                                    to the active version
--
-- The pointer is the single authority for "which organization is active": the
-- version rows are history, and nothing but the conditional pointer swap in
-- src/neuromesh/organization-version.ts decides what becomes active. revision 0
-- means the canonical organization (no activation has happened), so a fresh
-- database needs no seeded version row.
--
-- Local only. This file was added without being applied to any database, and it
-- must not be applied to production as part of its review.

CREATE TABLE IF NOT EXISTS neuromesh_organization_versions (
  version_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  source TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  teams TEXT NOT NULL,
  specialty_count INTEGER NOT NULL,
  payload TEXT NOT NULL,
  activated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_organization_versions_revision
  ON neuromesh_organization_versions (revision);

CREATE TABLE IF NOT EXISTS neuromesh_organization_active (
  id INTEGER PRIMARY KEY,
  version_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
