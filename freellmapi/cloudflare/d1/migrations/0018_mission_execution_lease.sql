-- Migration 0018 — durable mission execution lease (attempt-scoped ownership).
--
-- Additive only: a new companion table, no existing table/column/row touched.
-- Safe to run repeatedly (IF NOT EXISTS).
--
-- One row per mission: the attempt that currently owns execution. The row is an
-- ownership/fencing token, never a mission state machine — `neuromesh_missions`
-- stays the only lifecycle authority. Timestamps are fixed-width UTC ISO-8601
-- with milliseconds (`2026-12-13T02:45:00.000Z`), so string comparison is a
-- correct time comparison.
CREATE TABLE IF NOT EXISTS mission_execution_lease (
  mission_id  TEXT PRIMARY KEY,
  attempt_id  TEXT NOT NULL UNIQUE,
  owner       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

-- Expiry sweeps and takeover classification read by expiry.
CREATE INDEX IF NOT EXISTS mission_execution_lease_expires ON mission_execution_lease (expires_at);
