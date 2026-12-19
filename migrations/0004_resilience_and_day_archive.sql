-- Durable last-good ESPN responses. Used when the upstream feed fails, is rate
-- limited (429) or its circuit breaker is open, including after a Worker restart.
CREATE TABLE IF NOT EXISTS feed_snapshots (
  url         TEXT PRIMARY KEY,
  payload     TEXT NOT NULL,
  fetched_at  TEXT NOT NULL
);

-- Rolling three-day prediction archive. One row per match per IST calendar day.
-- predictions are captured once (tips_json never overwritten) and results fill
-- in when the match finishes, so yesterday's calls stay auditable after the date
-- changes. Rows for past days are never deleted by the app.
CREATE TABLE IF NOT EXISTS day_fixtures (
  sport             TEXT NOT NULL CHECK (sport IN ('football', 'basketball')),
  match_id          TEXT NOT NULL,
  day_ist           TEXT NOT NULL,
  league            TEXT NOT NULL,
  league_short      TEXT,
  kickoff           TEXT NOT NULL,
  home_team         TEXT NOT NULL,
  away_team         TEXT NOT NULL,
  status_state      TEXT NOT NULL DEFAULT 'pre',
  home_score        INTEGER,
  away_score        INTEGER,
  home_ht_score     INTEGER,
  away_ht_score     INTEGER,
  tips_json         TEXT NOT NULL,
  players_json      TEXT,
  tips_captured_at  TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (sport, match_id, day_ist)
);

CREATE INDEX IF NOT EXISTS idx_day_fixtures_day ON day_fixtures (day_ist, sport, kickoff);
