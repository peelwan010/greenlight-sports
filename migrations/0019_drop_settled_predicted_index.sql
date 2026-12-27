-- Drop the (settled_at, predicted_at) index so each prediction insert and
-- settlement update writes one fewer index row. Reads that need settled rows
-- ordered by predicted_at can use idx_predictions_predicted_at.
DROP INDEX IF EXISTS idx_predictions_settled_predicted;
