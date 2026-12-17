-- Migration 0017 — durable Agent Pro budget ledger.
--
-- Additive only: a new companion table, no existing table/column/row touched.
-- Safe to run repeatedly (IF NOT EXISTS).
--
-- One row per mission holds what the mission has already spent, so a pause, a
-- restart, a budget extension or a resume continues inside the SAME pool. The
-- counters are monotonic (MAX on write): a replayed checkpoint or a duplicate
-- event can never lower, reset or double count them. `configured` holds the
-- current ceiling overrides (JSON), written last-writer-wins by an extension;
-- it never carries consumed values.

CREATE TABLE IF NOT EXISTS mission_budget_ledger (
  mission_id            TEXT    PRIMARY KEY,
  attempted_calls       INTEGER NOT NULL DEFAULT 0,
  confirmed_invocations INTEGER NOT NULL DEFAULT 0,
  unknown_outcomes      INTEGER NOT NULL DEFAULT 0,
  transport_failures    INTEGER NOT NULL DEFAULT 0,
  retries               INTEGER NOT NULL DEFAULT 0,
  tool_calls            INTEGER NOT NULL DEFAULT 0,
  prompt_tokens         INTEGER NOT NULL DEFAULT 0,
  completion_tokens     INTEGER NOT NULL DEFAULT 0,
  estimated_tokens      INTEGER NOT NULL DEFAULT 0,
  missing_usage_records INTEGER NOT NULL DEFAULT 0,
  configured            TEXT,
  updated_at            TEXT    NOT NULL,
  FOREIGN KEY (mission_id) REFERENCES missions(mission_id) ON DELETE CASCADE
);
