-- Seasonal sport activation switches. Portable across Cloudflare D1 and local SQLite.
-- mode: 'auto' follows the league season calendar, 'on' and 'off' are manual overrides.
CREATE TABLE IF NOT EXISTS sport_settings (
  sport TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'auto',
  updated_at TEXT NOT NULL
);
