CREATE TABLE IF NOT EXISTS actual_bets (
  bet_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT,
  match TEXT,
  market TEXT,
  selection TEXT NOT NULL,
  bookmaker TEXT,
  odds_decimal REAL NOT NULL,
  stake REAL NOT NULL,
  placed_at TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT 'pending',
  closing_odds_decimal REAL,
  notes TEXT,
  settled_at TEXT,
  profit REAL
);

CREATE INDEX IF NOT EXISTS idx_actual_bets_placed_at ON actual_bets (placed_at);
CREATE INDEX IF NOT EXISTS idx_actual_bets_result ON actual_bets (result);
