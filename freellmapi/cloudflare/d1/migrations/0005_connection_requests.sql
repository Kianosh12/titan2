-- Storm Connect — inline connection requests (Phase 5).
-- One row per (run, task, connector) an agent asked the user to connect while
-- a mission was running. The row is the durable link between the chat card and
-- the mission attempt that is waiting for it, so a refresh or a reconnect
-- restores the card instead of losing the pending request.

CREATE TABLE IF NOT EXISTS connect_requests (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  connection_id TEXT,
  agent_id    TEXT NOT NULL,
  run_id      TEXT,
  mission_id  TEXT,
  task_id     TEXT,
  reason      TEXT NOT NULL,
  permissions TEXT NOT NULL DEFAULT '[]',
  status      TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'connected', 'denied', 'expired')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by TEXT,
  resume_run_id TEXT
);

-- One live request per (run, task, connector): a retried attempt reuses it.
CREATE UNIQUE INDEX IF NOT EXISTS connect_requests_live
  ON connect_requests(owner_id, run_id, task_id, connector_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS connect_requests_run
  ON connect_requests(owner_id, run_id);
CREATE INDEX IF NOT EXISTS connect_requests_mission
  ON connect_requests(owner_id, mission_id);
