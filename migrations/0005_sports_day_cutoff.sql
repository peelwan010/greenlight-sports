-- Re-key archived fixtures to the 15:00 IST sports day (09:30 UTC cutoff):
-- a fixture belongs to the calendar day of (kickoff UTC - 9h30m).
UPDATE OR REPLACE day_fixtures
SET day_ist = date(kickoff, '-9 hours', '-30 minutes');
