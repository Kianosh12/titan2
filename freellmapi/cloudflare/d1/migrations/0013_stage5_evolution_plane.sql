-- Stage 5 P2 — evolution control plane.
--
-- Additive and replay-safe: every statement is IF NOT EXISTS, nothing existing
-- is altered, and no row is written. Created as a local file only; it is not
-- applied to any database by this stage.
--
-- The plane keeps one row per diagnosis, proposal, comparison and decision, and
-- one row per transition. A proposal's current state lives on its own row and is
-- only advanced by a guarded UPDATE (revision + expected state), so competing
-- writers cannot both win; nothing here is a second event store — transitions are
-- the audit trail of that one guarded column.

CREATE TABLE IF NOT EXISTS neuromesh_evolution_diagnoses (
  diagnosis_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'insufficient_data', 'rejected')),
  kind TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  confidence REAL NOT NULL,
  payload TEXT NOT NULL,
  diagnosed_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS neuromesh_evolution_proposals (
  proposal_id TEXT PRIMARY KEY,
  diagnosis_id TEXT NOT NULL,
  proposal_version INTEGER NOT NULL,
  state TEXT NOT NULL,
  parent_organization_version TEXT NOT NULL,
  kind TEXT NOT NULL,
  risk TEXT NOT NULL,
  structural INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_evolution_proposals_by_diagnosis
  ON neuromesh_evolution_proposals (diagnosis_id, state);

CREATE TABLE IF NOT EXISTS neuromesh_evolution_transitions (
  transition_id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  proposal_version INTEGER NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  at TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  parent_organization_version TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_evolution_transitions_by_proposal
  ON neuromesh_evolution_transitions (proposal_id);

CREATE TABLE IF NOT EXISTS neuromesh_evolution_decisions (
  decision_id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  proposal_version INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('authorize', 'reject', 'defer')),
  actor_kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  grant_scope TEXT,
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  decided_at TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS neuromesh_evolution_decisions_by_proposal
  ON neuromesh_evolution_decisions (proposal_id);

CREATE TABLE IF NOT EXISTS neuromesh_evolution_comparisons (
  comparison_id TEXT PRIMARY KEY,
  diagnosis_id TEXT NOT NULL,
  recommended_proposal_id TEXT,
  payload TEXT NOT NULL,
  compared_at TEXT NOT NULL
);
