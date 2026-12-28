import { getBasketballBoard, type BasketballBoard } from "./basketball";
import { getArchivedDayBoard, type DayBoard, type DayKey, type DaySport } from "./day-archive";
import { getFootballBoard, type FootballBoard } from "./football";
import { resolveLedgerDb } from "./ledger-store";
import { loadSettings } from "./model-settings";
import { isSportEnabled } from "./sport-settings";

export type ThreeDayBoards = Record<DayKey, DayBoard>;

/**
 * Load the archived boards for yesterday, today and tomorrow in IST.
 * Boards passed in by the caller have already been fetched and archived; the
 * remaining sport is fetched here so every caller gets a complete window.
 */
export async function loadThreeDayBoards(opts: {
  sport?: DaySport | "all";
  football?: FootballBoard | null;
  basketball?: BasketballBoard | null;
  force?: boolean;
  now?: Date;
} = {}): Promise<ThreeDayBoards> {
  const sport = opts.sport ?? "all";
  const settings = await loadSettings(await resolveLedgerDb());
  const jobs: Promise<unknown>[] = [];
  if (sport !== "basketball" && opts.football === undefined) {
    jobs.push(getFootballBoard({ days: 4, force: opts.force, settings }).catch(() => null));
  }
  if (sport !== "football" && opts.basketball === undefined && (await isSportEnabled("nba", { now: opts.now }))) {
    jobs.push(getBasketballBoard({ days: 4, force: opts.force, settings }).catch(() => null));
  }
  if (jobs.length) await Promise.allSettled(jobs);

  const [yesterday, today, tomorrow] = await Promise.all([
    getArchivedDayBoard("yesterday", { sport, now: opts.now, refreshResults: true }),
    getArchivedDayBoard("today", { sport, now: opts.now }),
    getArchivedDayBoard("tomorrow", { sport, now: opts.now }),
  ]);
  return { yesterday, today, tomorrow };
}
