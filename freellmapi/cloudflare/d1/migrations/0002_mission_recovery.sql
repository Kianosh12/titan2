-- Migration 0002 — Phase F: persistent mission storage & recovery.
--
-- Additive only: no existing table, column, index or row is altered or dropped,
-- and every statement is IF NOT EXISTS, so re-applying is a no-op (migration
-- 0001's contract). It only creates the Phase F companion tables and adds one
-- dedup index on the existing evidence table.
--
-- Why companion tables instead of ALTER TABLE on the 0001 tables:
--   * SQLite has no `ADD COLUMN IF NOT EXISTS`; ALTER would make the file fail
--     on a second apply, which this repository's migrations must survive.
--   * 0001's CHECK constraints cannot be widened without a table rebuild
--     (not additive) — and Phase F needs states 0001 never allowed: the real
--     13-value lifecycle, task states `pending`/`ready`/`unknown`, and durable
--     per-attempt rows. `mission_task_state` therefore supersedes the narrower
--     `mission_tasks`; the 0001 tables stay in place, untouched.
--
-- Owners: every table is written only by src/agent-core/mission-store.ts and
-- read back by the explicit resume route + the Mission Supervisor restore path.

-- Mission lifecycle, timers, failure/degraded record and revision counters.
CREATE TABLE IF NOT EXISTS mission_runtime_state (
  mission_id TEXT PRIMARY KEY REFERENCES missions(mission_id) ON DELETE CASCADE,
  run_id TEXT,
  -- The real supervisor lifecycle (Phase E), not 0001's coarse legacy status.
  lifecycle_status TEXT NOT NULL DEFAULT 'created'
    CHECK (lifecycle_status IN (
      'created', 'analyzing', 'specifying', 'planning', 'validating', 'ready',
      'running', 'paused', 'recovering', 'verifying', 'completed', 'failed', 'cancelled'
    )),
  legacy_status TEXT,
  objective TEXT,
  -- Degraded record: the run fell back to the legacy planning path, and why.
  degraded INTEGER NOT NULL DEFAULT 0 CHECK (degraded IN (0, 1)),
  degraded_reason TEXT,
  pause_reason TEXT,
  failure_reason TEXT,
  -- JSON: MissionRecoveryPlan | MissionVerification | MissionProgress | MissionStatusChange[]
  recovery_json TEXT,
  verification_json TEXT,
  progress_json TEXT,
  history_json TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  paused_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mission_runtime_lifecycle ON mission_runtime_state (lifecycle_status, updated_at);

-- Per-task state with the full supervised vocabulary plus the durable result.
CREATE TABLE IF NOT EXISTS mission_task_state (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  plan_version INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  agent_id TEXT,
  assigned_agent TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'ready', 'running', 'blocked', 'completed', 'failed', 'cancelled',
    -- A task left `running` by a dead process: never re-executed automatically.
    'unknown'
  )),
  attempts INTEGER NOT NULL DEFAULT 0,
  tools_used TEXT NOT NULL DEFAULT '[]',
  content_chars INTEGER NOT NULL DEFAULT 0,
  execution_status TEXT,
  error TEXT,
  -- JSON TaskResult (content included): the completed-task evidence a restart
  -- replays into the orchestrator's existing resumeResults seam.
  result TEXT,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (mission_id, plan_version, task_id)
);

CREATE INDEX IF NOT EXISTS idx_mission_task_state_status ON mission_task_state (mission_id, plan_version, status);

-- One row per real execution attempt (idempotent per mission/plan/task/attempt).
CREATE TABLE IF NOT EXISTS mission_attempts (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  plan_version INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  agent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'not_started')),
  failure_kind TEXT,
  error TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY (mission_id, plan_version, task_id, attempt_no)
);

-- Append-only mission event log. `client_event_id` is the AgentEvent event_id,
-- so replaying the same stream (restart, retry) inserts nothing new.
CREATE TABLE IF NOT EXISTS mission_event_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  client_event_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  task_id TEXT,
  agent_id TEXT,
  plan_version INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (mission_id, client_event_id)
);

CREATE INDEX IF NOT EXISTS idx_mission_event_log_seq ON mission_event_log (mission_id, seq);

-- Evidence identity on the existing 0001 table: a replayed verification pass
-- (same criterion, task, kind and detail) records nothing new.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mission_evidence_identity
  ON mission_evidence (
    mission_id, plan_version, criterion_id, task_id, kind,
    COALESCE(tool_id, ''), COALESCE(tool_call_id, ''), COALESCE(artifact_path, ''), detail
  );

-- Recovery leases: double-resume protection. One row per mission; a terminal
-- mission is never claimed again, and a completed lease answers with the
-- stored outcome instead of re-running tasks.
CREATE TABLE IF NOT EXISTS mission_resume_leases (
  mission_id TEXT PRIMARY KEY REFERENCES missions(mission_id) ON DELETE CASCADE,
  lease_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'completed', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  claimed_at TEXT NOT NULL,
  released_at TEXT,
  outcome TEXT
);

CREATE INDEX IF NOT EXISTS idx_mission_resume_leases_status ON mission_resume_leases (status, claimed_at);
