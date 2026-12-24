CREATE TABLE IF NOT EXISTS live_predictions (
  fingerprint TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  match_id TEXT NOT NULL,
  game_date TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  clock TEXT,
  home_prob REAL NOT NULL,
  away_prob REAL NOT NULL,
  pre_home_prob REAL,
  home_score INTEGER,
  away_score INTEGER,
  settled_at TEXT,
  outcome REAL,
  home_won INTEGER,
  settlement_detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_live_predictions_pending ON live_predictions (settled_at, first_seen_at);
