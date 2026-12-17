-- Stage 5 P4 — controlled activation and rollback.
--
-- Additive and replay-safe: every statement is IF NOT EXISTS, nothing existing
-- is altered, and no row is written. Created as a local file only; it is not
-- applied by this change.
--
-- The active pointer itself stays `neuromesh_organization_active` (0012) and
-- the version rows stay `neuromesh_organization_versions`: activation reuses
-- them and adds only the authorization, request, record, rollout, observation
-- and rollback history around them.

CREATE TABLE IF NOT EXISTS neuromesh_activation_authorizations (
  authorization_id          TEXT PRIMARY KEY,
  proposal_id               TEXT NOT NULL,
  proposal_version          INTEGER NOT NULL,
  candidate_digest          TEXT NOT NULL,
  candidate_version_id      TEXT NOT NULL,
  parent_organization_version TEXT NOT NULL,
  validation_report_id      TEXT NOT NULL,
  actor_kind                TEXT NOT NULL CHECK (actor_kind = 'human'),
  actor_id                  TEXT NOT NULL,
  scope                     TEXT NOT NULL CHECK (scope = 'single_activation'),
  granted_at                TEXT NOT NULL,
  expires_at                TEXT NOT NULL,
  reason                    TEXT NOT NULL,
  consumed_at               TEXT,
  consumed_by               TEXT,
  payload                   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_activation_authorizations_proposal
  ON neuromesh_activation_authorizations (proposal_id, proposal_version);

CREATE TABLE IF NOT EXISTS neuromesh_activation_requests (
  activation_id             TEXT PRIMARY KEY,
  idempotency_key           TEXT NOT NULL UNIQUE,
  proposal_id               TEXT NOT NULL,
  proposal_version          INTEGER NOT NULL,
  candidate_digest          TEXT NOT NULL,
  candidate_version_id      TEXT NOT NULL,
  parent_organization_version TEXT NOT NULL,
  parent_revision           INTEGER NOT NULL,
  validation_report_id      TEXT NOT NULL,
  simulation_run_id         TEXT NOT NULL,
  authorization_id          TEXT NOT NULL,
  requested_by_kind         TEXT NOT NULL,
  requested_by_id           TEXT NOT NULL,
  requested_at              TEXT NOT NULL,
  status                    TEXT NOT NULL CHECK (status IN ('pending', 'active', 'blocked', 'conflict', 'cancelled')),
  plan                      TEXT NOT NULL,
  activated_revision        INTEGER,
  updated_at                TEXT NOT NULL,
  payload                   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_activation_requests_proposal
  ON neuromesh_activation_requests (proposal_id, status);

CREATE TABLE IF NOT EXISTS neuromesh_activation_records (
  activation_id             TEXT PRIMARY KEY,
  status                    TEXT NOT NULL CHECK (status IN ('pending', 'active', 'canary', 'measuring', 'rollout_progressing', 'retained', 'paused', 'rollback_pending', 'rolled_back', 'cancelled', 'blocked', 'conflict', 'expired')),
  stage_index               INTEGER NOT NULL,
  revision                  INTEGER NOT NULL,
  proposal_id               TEXT NOT NULL,
  proposal_version          INTEGER NOT NULL,
  candidate_version_id      TEXT NOT NULL,
  candidate_revision        INTEGER NOT NULL,
  candidate_digest          TEXT NOT NULL,
  parent_version_id         TEXT NOT NULL,
  parent_revision           INTEGER NOT NULL,
  validation_report_id      TEXT NOT NULL,
  simulation_run_id         TEXT NOT NULL,
  authorization_id          TEXT NOT NULL,
  approved_by_kind          TEXT NOT NULL,
  approved_by_id            TEXT NOT NULL,
  plan_id                   TEXT NOT NULL,
  plan_digest               TEXT NOT NULL,
  activated_at              TEXT,
  updated_at                TEXT NOT NULL,
  payload                   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_activation_records_status
  ON neuromesh_activation_records (status, stage_index);

CREATE TABLE IF NOT EXISTS neuromesh_activation_transitions (
  transition_id             TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  from_status               TEXT NOT NULL,
  to_status                 TEXT NOT NULL,
  actor_kind                TEXT NOT NULL,
  actor_id                  TEXT NOT NULL,
  at                        TEXT NOT NULL,
  reason                    TEXT NOT NULL,
  evidence                  TEXT NOT NULL,
  idempotency_key           TEXT,
  UNIQUE (activation_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_activation_transitions_activation
  ON neuromesh_activation_transitions (activation_id, at);

CREATE TABLE IF NOT EXISTS neuromesh_rollout_stages (
  stage_id                  TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  stage_index               INTEGER NOT NULL,
  name                      TEXT NOT NULL,
  status                    TEXT NOT NULL CHECK (status IN ('open', 'passed', 'failed', 'paused', 'cancelled')),
  cohort_percent            INTEGER NOT NULL,
  parent_version_id         TEXT NOT NULL,
  candidate_version_id      TEXT NOT NULL,
  opened_at                 TEXT NOT NULL,
  closed_at                 TEXT,
  decision                  TEXT,
  UNIQUE (activation_id, stage_index)
);

CREATE TABLE IF NOT EXISTS neuromesh_rollout_routes (
  activation_id             TEXT PRIMARY KEY,
  stage_index               INTEGER NOT NULL,
  cohort_percent            INTEGER NOT NULL,
  parent_version_id         TEXT NOT NULL,
  candidate_version_id      TEXT NOT NULL,
  status                    TEXT NOT NULL CHECK (status IN ('open', 'paused')),
  updated_at                TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS neuromesh_rollout_assignments (
  assignment_id             TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  mission_id                TEXT NOT NULL,
  cohort                    TEXT NOT NULL CHECK (cohort IN ('baseline', 'candidate')),
  stage_index               INTEGER NOT NULL,
  pinned_version_id         TEXT NOT NULL,
  pinned_revision           INTEGER NOT NULL,
  assigned_at               TEXT NOT NULL,
  UNIQUE (activation_id, mission_id)
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_rollout_assignments_mission
  ON neuromesh_rollout_assignments (mission_id);

CREATE TABLE IF NOT EXISTS neuromesh_rollout_observations (
  observation_id            TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  stage_index               INTEGER NOT NULL,
  mission_id                TEXT NOT NULL,
  organization_version_id   TEXT NOT NULL,
  cohort                    TEXT NOT NULL CHECK (cohort IN ('baseline', 'candidate')),
  success                   INTEGER NOT NULL,
  verified                  INTEGER NOT NULL,
  latency_ms                REAL,
  cost_usd                  REAL,
  retries                   INTEGER NOT NULL,
  regression_severity       TEXT NOT NULL CHECK (regression_severity IN ('none', 'minor', 'major', 'critical')),
  evidence_integrity        TEXT NOT NULL CHECK (evidence_integrity IN ('ok', 'broken')),
  observed_at               TEXT NOT NULL,
  payload                   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_neuromesh_rollout_observations_stage
  ON neuromesh_rollout_observations (activation_id, stage_index, cohort);

CREATE TABLE IF NOT EXISTS neuromesh_rollback_decisions (
  decision_id               TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  target_version_id         TEXT NOT NULL,
  target_revision           INTEGER NOT NULL,
  reason_code               TEXT NOT NULL CHECK (reason_code IN ('health_threshold', 'operator', 'escalation', 'retention_failed')),
  automatic                 INTEGER NOT NULL,
  within_policy_scope       INTEGER NOT NULL,
  actor_kind                TEXT NOT NULL,
  actor_id                  TEXT NOT NULL,
  decided_at                TEXT NOT NULL,
  rationale                 TEXT NOT NULL,
  payload                   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS neuromesh_rollback_records (
  rollback_id               TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  from_version_id           TEXT NOT NULL,
  to_version_id             TEXT NOT NULL,
  decision_id               TEXT NOT NULL,
  applied_revision          INTEGER NOT NULL,
  applied_at                TEXT NOT NULL,
  idempotency_key           TEXT NOT NULL UNIQUE,
  payload                   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS neuromesh_activation_recovery (
  recovery_id               TEXT PRIMARY KEY,
  activation_id             TEXT NOT NULL,
  kind                      TEXT NOT NULL CHECK (kind IN ('resume_activation', 'abandon_activation', 'resume_rollback', 'abandon_rollback', 'version_mismatch')),
  outcome                   TEXT NOT NULL,
  at                        TEXT NOT NULL,
  payload                   TEXT NOT NULL
);
