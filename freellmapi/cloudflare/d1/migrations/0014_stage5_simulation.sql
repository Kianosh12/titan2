-- Stage 5 P3 — simulation and validation.
--
-- Additive and replay-safe: every statement is IF NOT EXISTS, nothing existing
-- is altered, and no row is written. Created as a local file only; it is not
-- applied to any database by this stage, so the simulation routes answer
-- `503 migration_not_applied` until an operator applies it deliberately.
--
-- One row per run carries the manifest and the run's current status; trials are
-- one row per (run, scenario, arm) with a deterministic id, so a retried trial
-- is an idempotent write rather than a second result. Reports and decisions are
-- append-only: a validation is an audit record, and no table here can move the
-- active organization pointer.

CREATE TABLE IF NOT EXISTS neuromesh_simulation_runs (
  run_id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  proposal_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  seed INTEGER NOT NULL,
  scenario_set_digest TEXT NOT NULL,
  evaluation_protocol_digest TEXT NOT NULL,
  candidate_digest TEXT NOT NULL,
  reproducible INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_simulation_runs_by_proposal
  ON neuromesh_simulation_runs (proposal_id, status);

CREATE TABLE IF NOT EXISTS neuromesh_simulation_trials (
  trial_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  arm TEXT NOT NULL CHECK (arm IN ('baseline', 'candidate')),
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'skipped')),
  execution_kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_simulation_trials_by_run
  ON neuromesh_simulation_trials (run_id, scenario_id);

CREATE TABLE IF NOT EXISTS neuromesh_simulation_reports (
  report_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('passed', 'failed', 'insufficient_evidence')),
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_simulation_reports_by_run
  ON neuromesh_simulation_reports (run_id);

CREATE TABLE IF NOT EXISTS neuromesh_simulation_comparisons (
  comparison_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_simulation_comparisons_by_run
  ON neuromesh_simulation_comparisons (run_id);

CREATE TABLE IF NOT EXISTS neuromesh_simulation_decisions (
  decision_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('validate', 'reject', 'defer')),
  activates INTEGER NOT NULL DEFAULT 0 CHECK (activates = 0),
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_simulation_decisions_by_run
  ON neuromesh_simulation_decisions (run_id);
