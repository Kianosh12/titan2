-- Migration 0019 — Nora ↔ Worker request replay protection.
-- Additive only: a new companion table; no existing table, column or row is touched.
CREATE TABLE IF NOT EXISTS nora_request_nonces (
  nonce        TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nora_request_nonces_expires
  ON nora_request_nonces (expires_at);
