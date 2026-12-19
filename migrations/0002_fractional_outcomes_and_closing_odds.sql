-- Allow quarter-line outcomes: 0.25 (half loss) and 0.75 (half win) join
-- 0 (loss), 0.5 (push) and 1 (win). Also store closing odds for CLV where a
-- settlement source provides them. SQLite cannot change a CHECK constraint in
-- place, so the table is rebuilt and the existing rows are copied verbatim.

CREATE TABLE predictions_v2 (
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
  closing_odds_decimal REAL,
  closing_odds_implied REAL,
  -- filled once, at settlement
  settled_at         TEXT,
  outcome            REAL CHECK (outcome IS NULL OR (outcome >= 0 AND outcome <= 1)),
  actual_value       REAL,
  settlement_detail  TEXT,
  settlement_source  TEXT
);

INSERT INTO predictions_v2 (
  prediction_id, fingerprint, predicted_at, sport, league, match_id, match_date, home_team, away_team,
  market_group, selection_key, selection_label, line, player_id, stat, side, verdict, raw_prob,
  calibrated_prob, model_version, rule_version, ratings_through, data_generated_at, board_fetched_at,
  odds_decimal, odds_implied, odds_american, odds_provider, settled_at, outcome, actual_value,
  settlement_detail, settlement_source
)
SELECT
  prediction_id, fingerprint, predicted_at, sport, league, match_id, match_date, home_team, away_team,
  market_group, selection_key, selection_label, line, player_id, stat, side, verdict, raw_prob,
  calibrated_prob, model_version, rule_version, ratings_through, data_generated_at, board_fetched_at,
  odds_decimal, odds_implied, odds_american, odds_provider, settled_at, outcome, actual_value,
  settlement_detail, settlement_source
FROM predictions;

DROP TABLE predictions;
ALTER TABLE predictions_v2 RENAME TO predictions;

CREATE INDEX IF NOT EXISTS idx_predictions_pending ON predictions (settled_at, match_date);
CREATE INDEX IF NOT EXISTS idx_predictions_sport_match ON predictions (sport, match_id);
CREATE INDEX IF NOT EXISTS idx_predictions_verdict ON predictions (sport, verdict);
