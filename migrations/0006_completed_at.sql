-- Official completion instant for the rolling 24-hour Finished window.
ALTER TABLE day_fixtures ADD COLUMN completed_at TEXT;
