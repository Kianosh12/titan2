-- Migration 0001 — Supervisor missions (Phase B).
--
-- Additive only: no existing table, column, index or row is altered or
-- dropped. Safe to run repeatedly (every statement is IF NOT EXISTS), so it can
-- be re-applied after a partial run.
--
-- Apply locally:   npx wrangler d1 execute <db-name> --local --file=./d1/migrations/0001_missions.sql
-- Apply remotely:  npx wrangler d1 execute <db-name> --remote --file=./d1/migrations/0001_missions.sql
--
-- Versioning: `mission_documents` keeps one version line per (mission, kind);
-- `missions.current_*` points at the version in force. `mission_tasks`,
-- `mission_evidence` and `mission_events` are keyed by the plan version they
-- belong to, so an old revision stays readable after a replan.

CREATE TABLE IF NOT EXISTS missions (
  mission_id TEXT PRIMARY KEY,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'briefed', 'specified', 'planned', 'running', 'blocked', 'completed', 'failed', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 0,
  current_brief INTEGER NOT NULL DEFAULT 0,
  current_specification INTEGER NOT NULL DEFAULT 0,
  current_plan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_missions_status_updated ON missions (status, updated_at);

CREATE TABLE IF NOT EXISTS mission_documents (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('brief', 'specification', 'plan')),
  version INTEGER NOT NULL CHECK (version >= 1),
  -- JSON of MissionBrief | Specification | ExecutionPlan; validated in code,
  -- never trusted from storage without re-validation.
  payload TEXT NOT NULL,
  -- Why this version exists ('initial', 'replan: <reason>', …).
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (mission_id, kind, version)
);

CREATE TABLE IF NOT EXISTS mission_tasks (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  plan_version INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'blocked')),
  -- JSON arrays: requirement ids (["REQ-x"]), criterion ids, dependency ids.
  requirement_ids TEXT NOT NULL DEFAULT '[]',
  criterion_ids TEXT NOT NULL DEFAULT '[]',
  depends_on TEXT NOT NULL DEFAULT '[]',
  -- JSON ExecutionPolicy; empty object when the task inherits the run budget.
  policy TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (mission_id, plan_version, task_id)
);

CREATE INDEX IF NOT EXISTS idx_mission_tasks_status ON mission_tasks (mission_id, plan_version, status);

CREATE TABLE IF NOT EXISTS mission_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  plan_version INTEGER NOT NULL,
  criterion_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('tool_execution', 'artifact', 'review')),
  tool_id TEXT,
  tool_call_id TEXT,
  artifact_path TEXT,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mission_evidence_criterion ON mission_evidence (mission_id, criterion_id);
CREATE INDEX IF NOT EXISTS idx_mission_evidence_task ON mission_evidence (mission_id, plan_version, task_id);

CREATE TABLE IF NOT EXISTS mission_events (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  task_id TEXT,
  plan_version INTEGER,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (mission_id, seq)
);
