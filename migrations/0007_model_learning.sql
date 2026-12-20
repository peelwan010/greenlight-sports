-- Self-tuning model settings. One row ('active') holds the champion parameter set
-- that the verdict functions read; every candidate evaluated by the learner is
-- logged in model_experiments with the champion and challenger metrics so a
-- promoted change can be audited or rolled back.
CREATE TABLE IF NOT EXISTS model_settings (
  key          TEXT PRIMARY KEY,
  value        TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_experiments (
  id               TEXT PRIMARY KEY,
  created_at       TEXT NOT NULL,
  settings_version INTEGER NOT NULL,
  accepted         INTEGER NOT NULL,
  summary          TEXT NOT NULL,
  detail           TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_model_experiments_created ON model_experiments (created_at);
