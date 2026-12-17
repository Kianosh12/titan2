-- Migration 0003 — mission tool-call budget counter.
--
-- Additive only: a new companion table, no existing table/column/row touched.
-- Safe to run repeatedly (IF NOT EXISTS).
--
-- One row per mission holds tool calls already spent from the mission pool.
-- The value is monotonic: a retry, a reassignment or a resume adds to it and
-- never starts it over, so a resumed mission continues inside the same budget.

CREATE TABLE IF NOT EXISTS mission_budget_state (
  mission_id     TEXT    PRIMARY KEY,
  tool_calls_used INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT    NOT NULL,
  FOREIGN KEY (mission_id) REFERENCES missions(mission_id) ON DELETE CASCADE
);
