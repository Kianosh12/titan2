-- Bot Intelligence versioned profiles, evaluations and improvement proposals
-- (AMX-Nora Phase C). Additive tables only.

CREATE TABLE IF NOT EXISTS bot_intelligence_profiles (
  profile_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  profile_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, bot_id, version)
);
CREATE INDEX IF NOT EXISTS idx_bot_profiles_owner ON bot_intelligence_profiles (owner_id, bot_id, version);

CREATE TABLE IF NOT EXISTS bot_intelligence_evaluations (
  evaluation_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  rubric_version INTEGER NOT NULL,
  evaluation_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, bot_id, execution_id, rubric_version)
);
CREATE INDEX IF NOT EXISTS idx_bot_evaluations_owner ON bot_intelligence_evaluations (owner_id, bot_id, created_at);

CREATE TABLE IF NOT EXISTS bot_intelligence_improvements (
  proposal_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  status TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_improvements_owner ON bot_intelligence_improvements (owner_id, bot_id, created_at);
