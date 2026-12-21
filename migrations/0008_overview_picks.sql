-- Published Overview recommendations, stored immutably at publication time.
-- First published recommendation per pick is locked; settlement only fills the
-- result columns once, using ESPN final scores/box scores.
CREATE TABLE IF NOT EXISTS overview_picks (
  pick_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  published_at TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  match_id TEXT NOT NULL,
  match_date TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  player_id TEXT,
  market_group TEXT NOT NULL,
  selection_key TEXT NOT NULL,
  selection_label TEXT NOT NULL,
  line REAL,
  stat TEXT,
  side TEXT,
  model_prob REAL NOT NULL,
  fair_odds REAL,
  odds_decimal REAL,
  odds_implied REAL,
  edge REAL,
  ev REAL,
  decision TEXT NOT NULL,
  model_version TEXT,
  settled_at TEXT,
  outcome REAL,
  actual_value REAL,
  settlement_detail TEXT,
  settlement_source TEXT
);

CREATE INDEX IF NOT EXISTS idx_overview_picks_published ON overview_picks (published_at);
CREATE INDEX IF NOT EXISTS idx_overview_picks_unsettled ON overview_picks (settled_at, match_date);
