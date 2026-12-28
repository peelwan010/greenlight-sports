import type { FootballBoard } from "./football";
import type { BasketballBoard } from "./basketball";
import { listPredictions, resolveLedgerDb, type D1Like } from "./ledger-store";
import { fitSportsCalibration } from "./sports/calibration";
import { buildModelGovernance } from "./model-governor";
import {
  basketballArchiveRows,
  dayDates,
  footballArchiveRows,
  queryArchivedRowsByRange,
  refreshDayResults,
  rowToFixture,
  type DayFixture,
  type DaySport,
} from "./day-archive";
import { getFootballBoard } from "./football";
import { getBasketballBoard } from "./basketball";
import { slimBasketballBoard, slimDayFixture, slimFootballBoard } from "./client-board";
import { splitDashboardWindow, type SportKey } from "./tab-window";
import { buildOpportunities, buildWatchlist, type WatchItem } from "./opportunities";
import type { Opportunity } from "./decision";
import { BASKETBALL_MODEL_VERSION, FOOTBALL_MODEL_VERSION, reliabilityFromRows, sportsModelVersion, type Prediction } from "./ledger";
import { loadSettings, type ModelSettings } from "./model-settings";
import { combineRefresh, type BoardRefresh } from "./refresh";
import { isSportEnabled } from "./sport-settings";
import { getSportBoard, type LeagueKey, type SportsBoard } from "./sports";

export interface DashboardCounts {
  finished: number;
  today: number;
  upcoming: number;
}

export interface DashboardTabIds {
  live: string[];
  today: string[];
  upcoming: string[];
}

export interface FootballDashboard {
  sport: "football";
  now: string;
  finished: DayFixture[];
  board: FootballBoard;
  counts: DashboardCounts;
  ids: DashboardTabIds;
}

export interface BasketballDashboard {
  sport: "basketball";
  now: string;
  finished: DayFixture[];
  board: BasketballBoard;
  counts: DashboardCounts;
  ids: DashboardTabIds;
}

export type SportDashboard = FootballDashboard | BasketballDashboard;

const RANGE_BEHIND_MS = 36 * 3600 * 1000;
const RANGE_AHEAD_MS = 30 * 3600 * 1000;

function rangeFor(now: Date): { startIso: string; endIso: string } {
  return {
    startIso: new Date(now.getTime() - RANGE_BEHIND_MS).toISOString(),
    endIso: new Date(now.getTime() + RANGE_AHEAD_MS).toISOString(),
  };
}

async function refreshArchive(sport: DaySport, now: Date, db?: D1Like | null): Promise<void> {
  const dates = dayDates(now);
  await Promise.all([
    refreshDayResults(dates.yesterday, { sport, db, now }),
    refreshDayResults(dates.today, { sport, db, now }),
  ]).catch((e) => console.error("refreshDayResults", sport, e));
}

function fallbackArchiveFixtures(sport: "football", board: FootballBoard, knownIds: Set<string>): DayFixture[];
function fallbackArchiveFixtures(sport: "basketball", board: BasketballBoard, knownIds: Set<string>): DayFixture[];
function fallbackArchiveFixtures(sport: DaySport, board: FootballBoard | BasketballBoard, knownIds: Set<string>): DayFixture[] {
  if (sport === "football") {
    const fb = board as FootballBoard;
    const post = fb.fixtures.filter((f) => f.statusState === "post" && !knownIds.has(f.id));
    if (!post.length) return [];
    return footballArchiveRows({ ...fb, fixtures: post }).map(rowToFixture);
  }
  const bb = board as BasketballBoard;
  const post = bb.games.filter((g) => g.statusState === "post" && !knownIds.has(g.id));
  if (!post.length) return [];
  return basketballArchiveRows({ ...bb, games: post }).map(rowToFixture);
}

export interface OverviewDashboard {
  now: string;
  finished: DayFixture[];
  football: FootballDashboard | null;
  basketball: BasketballDashboard | null;
  opportunities: Opportunity[];
  watchlist: WatchItem[];
  counts: DashboardCounts;
  stale: boolean;
  models: { football: string; basketball: string; mlb?: string; tennis?: string };
  /** Enabled additional sports (MLB and tennis, each only when switched on). */
  sports?: SportsBoard[];
  refresh?: BoardRefresh;
}

export async function buildFootballDashboard(board: FootballBoard, now: Date, db?: D1Like | null): Promise<FootballDashboard> {
  await refreshArchive("football", now, db);
  const { startIso, endIso } = rangeFor(now);
  const { rows } = await queryArchivedRowsByRange(startIso, endIso, { sport: "football", db });
  const archived = rows.map(rowToFixture);

  const knownIds = new Set(archived.map((f) => f.id));
  archived.push(...fallbackArchiveFixtures("football", board, knownIds));

  const archiveSplit = splitDashboardWindow(
    archived.map((f) => ({ ...f, completedAt: f.completedAt ?? null, sport: "football" as const })),
    now,
  );
  const finished = archiveSplit.finished;
  const finishedIds = new Set(finished.map((f) => f.id));

  const boardSplit = splitDashboardWindow(
    board.fixtures.map((fx) => ({
      ...fx,
      sport: "football" as const,
      completedAt: fx.completedAt ?? null,
    })),
    now,
  );
  const live = boardSplit.live.map((f) => f.id).filter((id) => !finishedIds.has(id));
  const today = boardSplit.today.map((f) => f.id).filter((id) => !finishedIds.has(id));
  const upcoming = boardSplit.upcoming.map((f) => f.id).filter((id) => !finishedIds.has(id));

  return {
    sport: "football",
    now: now.toISOString(),
    finished: finished.map(slimDayFixture),
    board: slimFootballBoard(board),
    counts: { finished: finished.length, today: live.length + today.length, upcoming: upcoming.length },
    ids: { live, today, upcoming },
  };
}

async function settingsFor(db: D1Like | null | undefined): Promise<ModelSettings> {
  return loadSettings(db ?? (await resolveLedgerDb()));
}

export async function getFootballDashboard(opts: { now?: Date; force?: boolean; db?: D1Like | null } = {}): Promise<FootballDashboard> {
  const now = opts.now ?? new Date();
  const settings = await settingsFor(opts.db);
  const board = await getFootballBoard({ force: opts.force, now, settings });
  return buildFootballDashboard(board, now, opts.db);
}

export async function buildBasketballDashboard(board: BasketballBoard, now: Date, db?: D1Like | null): Promise<BasketballDashboard> {
  await refreshArchive("basketball", now, db);
  const { startIso, endIso } = rangeFor(now);
  const { rows } = await queryArchivedRowsByRange(startIso, endIso, { sport: "basketball", db });
  const archived = rows.map(rowToFixture);

  const knownIds = new Set(archived.map((f) => f.id));
  archived.push(...fallbackArchiveFixtures("basketball", board, knownIds));

  const archiveSplit = splitDashboardWindow(
    archived.map((f) => ({ ...f, completedAt: f.completedAt ?? null, sport: "basketball" as const })),
    now,
  );
  const finished = archiveSplit.finished;
  const finishedIds = new Set(finished.map((f) => f.id));

  const boardSplit = splitDashboardWindow(
    board.games.map((g) => ({
      ...g,
      sport: "basketball" as const,
      completedAt: g.completedAt ?? null,
    })),
    now,
  );
  const live = boardSplit.live.map((g) => g.id).filter((id) => !finishedIds.has(id));
  const today = boardSplit.today.map((g) => g.id).filter((id) => !finishedIds.has(id));
  const upcoming = boardSplit.upcoming.map((g) => g.id).filter((id) => !finishedIds.has(id));

  return {
    sport: "basketball",
    now: now.toISOString(),
    finished: finished.map(slimDayFixture),
    board: slimBasketballBoard(board),
    counts: { finished: finished.length, today: live.length + today.length, upcoming: upcoming.length },
    ids: { live, today, upcoming },
  };
}

export async function getBasketballDashboard(opts: { now?: Date; force?: boolean; db?: D1Like | null } = {}): Promise<BasketballDashboard> {
  const now = opts.now ?? new Date();
  const settings = await settingsFor(opts.db);
  const board = await getBasketballBoard({ force: opts.force, now, settings });
  return buildBasketballDashboard(board, now, opts.db);
}

export async function getSportDashboard(
  sport: SportKey,
  opts: { now?: Date; force?: boolean; db?: D1Like | null } = {},
): Promise<SportDashboard> {
  return sport === "basketball" ? getBasketballDashboard(opts) : getFootballDashboard(opts);
}

/** Combine both sports' finished windows, newest completion first. */
export function mergeFinished(football: FootballDashboard | null, basketball: BasketballDashboard | null): DayFixture[] {
  const all = [...(football?.finished ?? []), ...(basketball?.finished ?? [])];
  const seen = new Set<string>();
  const unique = all.filter((fx) => {
    const key = `${fx.sport}:${fx.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.sort((a, b) => {
    const doneA = Date.parse(a.completedAt ?? a.kickoff);
    const doneB = Date.parse(b.completedAt ?? b.kickoff);
    return doneB - doneA;
  });
}

export interface OverviewWithBoards {
  overview: OverviewDashboard;
  footballBoard: FootballBoard | null;
  basketballBoard: BasketballBoard | null;
  sportsBoards: SportsBoard[];
}

export async function getOverviewDashboard(opts: { now?: Date; force?: boolean; db?: D1Like | null } = {}): Promise<OverviewDashboard> {
  return (await getOverviewWithBoards(opts)).overview;
}

export async function getOverviewWithBoards(opts: { now?: Date; force?: boolean; db?: D1Like | null } = {}): Promise<OverviewWithBoards> {
  const now = opts.now ?? new Date();
  const settings = await settingsFor(opts.db);
  const nbaEnabled = await isSportEnabled("nba", { now, db: opts.db });
  const [footballBoard, basketballBoard] = await Promise.all([
    getFootballBoard({ force: opts.force, now, settings, scoreboardBudget: 24, intelBudget: 2 }).catch(() => null),
    nbaEnabled ? getBasketballBoard({ force: opts.force, now, settings, maxSummaries: 3 }).catch(() => null) : Promise.resolve(null),
  ]);
  const [football, basketball] = await Promise.all([
    footballBoard ? buildFootballDashboard(footballBoard, now, opts.db).catch(() => null) : null,
    basketballBoard ? buildBasketballDashboard(basketballBoard, now, opts.db).catch(() => null) : null,
  ]);
  const extraKeys: LeagueKey[] = [];
  for (const key of ["mlb", "tennis"] as const) {
    if (await isSportEnabled(key, { now, db: opts.db })) extraKeys.push(key);
  }
  const fetchedSports = await Promise.all(
    extraKeys.map((key) => getSportBoard(key, { force: opts.force, now }).catch(() => null)),
  );
  const extraSports = fetchedSports.filter((b): b is SportsBoard => Boolean(b) && !b!.disabled);
  const extraCounts = extraSports.reduce(
    (acc, board) => {
      const todayMs = now.getTime() + 12 * 3600_000;
      const aheadMs = now.getTime() + 30 * 3600_000;
      for (const g of board.games) {
        const t = Date.parse(g.date);
        if (g.status.state === "in" || (g.status.state === "pre" && t <= todayMs)) acc.today += 1;
        else if (g.status.state === "pre" && t > todayMs && t <= aheadMs) acc.upcoming += 1;
        else if (g.status.state === "post" && now.getTime() - t <= 36 * 3600_000) acc.finished += 1;
      }
      return acc;
    },
    { finished: 0, today: 0, upcoming: 0 },
  );
  let ledgerRows: Prediction[] = [];
  try {
    const ledgerDb = opts.db === undefined ? await resolveLedgerDb() : opts.db;
    ledgerRows = await listPredictions(ledgerDb, 2000);
  } catch (e) {
    console.error("overview reliability", e);
  }
  const sportsReliability = {
    mlb: reliabilityFromRows(ledgerRows, "mlb"),
    tennis: reliabilityFromRows(ledgerRows, "tennis"),
  };
  const opportunities = buildOpportunities({
    football: footballBoard,
    basketball: basketballBoard,
    sports: extraSports,
    sportsReliability,
    sportsCalibration: fitSportsCalibration(ledgerRows),
    governance: buildModelGovernance(ledgerRows, now),
    now,
    horizonDays: 2,
  });
  const watchlist = buildWatchlist({ football: footballBoard, basketball: basketballBoard, sports: extraSports, now, horizonDays: 2 });
  const finished = mergeFinished(football, basketball);
  const refresh = combineRefresh(
    [
      footballBoard?.refresh,
      basketballBoard?.refresh,
      ...extraSports.map((b) => ({
        status: b.refresh.status,
        attemptedAt: b.refresh.attemptedAt,
        lastSuccessAt: b.refresh.status === "failed" ? null : b.refresh.attemptedAt,
      })),
    ],
    now,
  );
  return {
    overview: {
      now: now.toISOString(),
      finished,
      football,
      basketball,
      sports: extraSports,
      opportunities,
      watchlist,
      counts: {
        finished: finished.length + extraCounts.finished,
        today: (football?.counts.today ?? 0) + (basketball?.counts.today ?? 0) + extraCounts.today,
        upcoming: (football?.counts.upcoming ?? 0) + (basketball?.counts.upcoming ?? 0) + extraCounts.upcoming,
      },
      stale: refresh.status !== "success",
      models: {
        football: FOOTBALL_MODEL_VERSION,
        basketball: BASKETBALL_MODEL_VERSION,
        mlb: sportsModelVersion("mlb", extraSports.find((b) => b.sport === "mlb")?.generatedAt ?? null),
        tennis: sportsModelVersion("tennis", extraSports.find((b) => b.sport === "tennis")?.generatedAt ?? null),
      },
      refresh,
    },
    footballBoard,
    basketballBoard,
    sportsBoards: extraSports,
  };
}
