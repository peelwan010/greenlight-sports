-- Shared daily request counters for external data providers (for example PropLine).
-- One row per provider and UTC day, incremented atomically before each provider call.
CREATE TABLE IF NOT EXISTS provider_quota (
  provider TEXT NOT NULL,
  day TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider, day)
);
