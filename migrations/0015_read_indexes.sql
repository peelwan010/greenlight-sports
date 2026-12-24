-- Add missing read indexes to stop full-table scans on predictions and day_fixtures.
-- Supports ORDER BY predicted_at DESC (ledger recent rows),
-- WHERE settled_at IS NOT NULL AND outcome IS NOT NULL ORDER BY predicted_at DESC (learner),
-- and WHERE kickoff >= ? AND kickoff <= ? (day archive range queries).
CREATE INDEX IF NOT EXISTS idx_predictions_predicted_at ON predictions (predicted_at DESC);
CREATE INDEX IF NOT EXISTS idx_predictions_settled_predicted ON predictions (settled_at, predicted_at DESC);
CREATE INDEX IF NOT EXISTS idx_predictions_settled_at ON predictions (settled_at);
CREATE INDEX IF NOT EXISTS idx_day_fixtures_kickoff ON day_fixtures (kickoff);
