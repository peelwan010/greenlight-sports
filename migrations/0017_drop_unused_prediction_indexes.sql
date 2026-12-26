-- Drop prediction indexes that are redundant or unused so each ledger insert
-- writes fewer index rows (D1 counts every index entry as a row write).
-- Kept: idx_predictions_pending, idx_predictions_predicted_at,
--       idx_predictions_settled_predicted, plus the primary-key and unique
--       fingerprint autoindexes.
DROP INDEX IF EXISTS idx_predictions_verdict;
DROP INDEX IF EXISTS idx_predictions_settled_at;
DROP INDEX IF EXISTS idx_predictions_sport_match;
