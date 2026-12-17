-- NeuroMesh mission host (Agent Pro): organization document, missions,
-- mirrored run events and verification evidence.
--
-- Additive only. Missions created here run through the existing Mission
-- Engine/TeamOrchestrator; these tables are the host's record of what the
-- caller asked for and what the engine reported, never a second plan store.

CREATE TABLE IF NOT EXISTS neuromesh_organization (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  document TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS neuromesh_missions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  mode TEXT NOT NULL CHECK (mode IN ('chat', 'light', 'pro')),
  objective TEXT NOT NULL,
  outcomes TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL DEFAULT '[]',
  constraints TEXT NOT NULL DEFAULT '[]',
  domains TEXT NOT NULL DEFAULT '[]',
  model_route TEXT NOT NULL,
  execution TEXT NOT NULL,
  model_assignments TEXT NOT NULL DEFAULT '{}',
  max_parallel INTEGER,
  plan TEXT,
  brief TEXT,
  resolution TEXT,
  result TEXT,
  error_code TEXT,
  error_message TEXT,
  review TEXT,
  runner_run_id TEXT,
  pause_requested INTEGER NOT NULL DEFAULT 0,
  cancellation_requested INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS neuromesh_missions_idempotency
  ON neuromesh_missions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS neuromesh_missions_status ON neuromesh_missions (status, created_at);
CREATE INDEX IF NOT EXISTS neuromesh_missions_created ON neuromesh_missions (created_at);

CREATE TABLE IF NOT EXISTS neuromesh_mission_events (
  mission_id TEXT NOT NULL REFERENCES neuromesh_missions (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (mission_id, seq)
);

CREATE TABLE IF NOT EXISTS neuromesh_mission_evidence (
  mission_id TEXT NOT NULL REFERENCES neuromesh_missions (id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  criterion TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (mission_id, task_id, criterion)
);
