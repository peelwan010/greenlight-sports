-- Server-side throttle state for the 6-digit access code.
-- One row per client (hashed IP) and one row per UTC day (key "day:YYYY-MM-DD").
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
