-- Prospective prediction ledger. Append-only: a stored prediction is never edited.
-- Settlement only fills the settled_* columns, once, for a finished event.

CREATE TABLE IF NOT EXISTS predictions (
  prediction_id      TEXT PRIMARY KEY,
  fingerprint        TEXT NOT NULL UNIQUE,
  predicted_at       TEXT NOT NULL,
  sport              TEXT NOT NULL CHECK (sport IN ('football', 'basketball')),
  league             TEXT NOT NULL,
  match_id           TEXT NOT NULL,
  match_date         TEXT NOT NULL,
  home_team          TEXT NOT NULL,
  away_team          TEXT NOT NULL,
  market_group       TEXT NOT NULL,
  selection_key      TEXT NOT NULL,
  selection_label    TEXT NOT NULL,
  line               REAL,
  player_id          TEXT,
  stat               TEXT,
  side               TEXT,
  verdict            TEXT NOT NULL,
  raw_prob           REAL NOT NULL,
  calibrated_prob    REAL,
  model_version      TEXT NOT NULL,
  rule_version       TEXT NOT NULL,
  ratings_through    TEXT,
  data_generated_at  TEXT,
  board_fetched_at   TEXT,
  odds_decimal       REAL,
  odds_implied       REAL,
  odds_american      TEXT,
  odds_provider      TEXT,
  -- filled once, at settlement
  settled_at         TEXT,
  outcome            REAL CHECK (outcome IS NULL OR outcome IN (0, 0.5, 1)),
  actual_value       REAL,
  settlement_detail  TEXT,
  settlement_source  TEXT
);

CREATE INDEX IF NOT EXISTS idx_predictions_pending ON predictions (settled_at, match_date);
CREATE INDEX IF NOT EXISTS idx_predictions_sport_match ON predictions (sport, match_id);
CREATE INDEX IF NOT EXISTS idx_predictions_verdict ON predictions (sport, verdict);
