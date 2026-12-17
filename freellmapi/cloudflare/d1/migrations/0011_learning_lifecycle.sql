-- Stage 4 learning lifecycle (additive): NeuroReward reports and
-- Neuroplasticity adaptations get a real D1 ledger in the Worker database.
--
-- These tables mirror `LEARNING_MIGRATIONS` in
-- neuromesh/src/learning/durable.ts (0001_learning) so the Library's
-- `D1LearningStore`, `RewardEngine` and `NeuroplasticityController` run against
-- the Worker's own database. No existing table is altered.
--
-- Proposals live here, never in phase6_memory_*: an adaptation is a governed
-- proposal, not an admitted memory. State moves propose → experiment → activate
-- → measure and can be reverted through the stored rollback_config.

CREATE TABLE IF NOT EXISTS learning_experiences (
  experience_id TEXT PRIMARY KEY,
  mission_id    TEXT NOT NULL,
  brain_id      TEXT NOT NULL,
  kind          TEXT NOT NULL,
  outcome       TEXT NOT NULL,
  strategy_id   TEXT,
  quarantined   INTEGER NOT NULL,
  digest        TEXT NOT NULL,
  captured_at   TEXT NOT NULL,
  record_json   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_knowledge (
  memory_id   TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  mission_id  TEXT NOT NULL,
  brain_id    TEXT NOT NULL,
  tier        TEXT NOT NULL,
  state       TEXT NOT NULL,
  subject     TEXT NOT NULL,
  digest      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  record_json TEXT NOT NULL,
  PRIMARY KEY (memory_id, revision)
);

CREATE TABLE IF NOT EXISTS learning_tombstones (
  tombstone_id TEXT PRIMARY KEY,
  memory_id    TEXT NOT NULL,
  last_revision INTEGER NOT NULL,
  reason       TEXT NOT NULL,
  record_digest TEXT NOT NULL,
  tombstoned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_rewards (
  reward_id      TEXT PRIMARY KEY,
  mission_id     TEXT NOT NULL,
  brain_id       TEXT NOT NULL,
  subject_id     TEXT NOT NULL,
  domain         TEXT NOT NULL,
  policy_id      TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  aggregate      REAL,
  digest         TEXT NOT NULL,
  recorded_at    TEXT NOT NULL,
  record_json    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_adaptations (
  adaptation_id TEXT NOT NULL,
  revision      INTEGER NOT NULL,
  mission_id    TEXT NOT NULL,
  state         TEXT NOT NULL,
  target_kind   TEXT NOT NULL,
  risk          TEXT NOT NULL,
  config_digest TEXT NOT NULL,
  digest        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  record_json   TEXT NOT NULL,
  PRIMARY KEY (adaptation_id, revision)
);

CREATE TABLE IF NOT EXISTS learning_experiments (
  experiment_id TEXT NOT NULL,
  revision      INTEGER NOT NULL,
  mission_id    TEXT NOT NULL,
  state         TEXT NOT NULL,
  verdict       TEXT,
  digest        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  record_json   TEXT NOT NULL,
  PRIMARY KEY (experiment_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_learning_experiences_mission ON learning_experiences (mission_id, brain_id, captured_at);
CREATE INDEX IF NOT EXISTS idx_learning_knowledge_mission ON learning_knowledge (mission_id, brain_id, tier);
CREATE INDEX IF NOT EXISTS idx_learning_rewards_mission ON learning_rewards (mission_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_learning_adaptations_mission ON learning_adaptations (mission_id, created_at);
