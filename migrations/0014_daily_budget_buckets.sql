-- Split each daily provider counter into a regular bucket and a live reserve.
ALTER TABLE provider_quota ADD COLUMN regular_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_quota ADD COLUMN live_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_quota ADD COLUMN live_until INTEGER NOT NULL DEFAULT 0;

-- Existing usage today belongs to the regular bucket.
UPDATE provider_quota SET regular_used = used WHERE regular_used = 0 AND live_used = 0;
