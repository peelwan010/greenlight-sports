CREATE TABLE IF NOT EXISTS player_closing_lines (
  line_key TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  event_date TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  player_name TEXT NOT NULL,
  player_id TEXT,
  stat TEXT NOT NULL,
  line REAL NOT NULL,
  over_odds REAL,
  under_odds REAL,
  books INTEGER NOT NULL DEFAULT 1,
  bookmaker TEXT,
  commence_time TEXT,
  captured_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_player_closing_lines_date
  ON player_closing_lines (sport, event_date);

CREATE INDEX IF NOT EXISTS idx_player_closing_lines_player
  ON player_closing_lines (sport, player_name, stat);
