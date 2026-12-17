-- Agent Max production hardening: retention scan index for the owner-scoped
-- event log. Additive only; safe to re-run.

CREATE INDEX IF NOT EXISTS idx_execution_events_owner_occurred
  ON execution_events (owner_id, occurred_at, event_id);
