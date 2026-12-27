import type { BasketballBoard, PropPick } from "./basketball";
import type { FootballBoard } from "./football";
import type { BasketballDashboard, DashboardCounts, DashboardTabIds, FootballDashboard, OverviewDashboard } from "./dashboard-window";
import type { SportsBoard } from "./sports/types";
import { classifyMatch, splitDashboardWindow } from "./tab-window";

export type BoardTab = "finished" | "today" | "upcoming";
export const BOARD_TABS: BoardTab[] = ["finished", "today", "upcoming"];

export function parseBoardTab(value: string | null): BoardTab {
  return value === "finished" || value === "upcoming" ? value : "today";
}

function tabGameIds(ids: DashboardTabIds, tab: Exclude<BoardTab, "finished">): Set<string> {
  return new Set(tab === "today" ? [...ids.live, ...ids.today] : ids.upcoming);
}

function emptyFootballBoard(board: FootballBoard): FootballBoard {
  return { ...board, fixtures: [] };
}

function sliceFootballDashboard(dash: FootballDashboard, tab: BoardTab): FootballDashboard {
  if (tab === "finished") return { ...dash, board: emptyFootballBoard(dash.board), finished: dash.finished };
  const ids = tabGameIds(dash.ids, tab);
  return {
    ...dash,
    finished: [],
    board: { ...dash.board, fixtures: dash.board.fixtures.filter((fixture) => ids.has(fixture.id)) },
  };
}

function emptyBasketballBoard(board: BasketballBoard): BasketballBoard {
  return {
    ...board,
    games: [],
    players: [],
    topPicks: [],
    lottery: [],
    gapEdges: [],
    topGaps: [],
    experimentalGaps: [],
    buyTargets: [],
    connections: [],
  };
}

function sliceBasketballBoard(board: BasketballBoard, tab: BoardTab, ids: DashboardTabIds): BasketballBoard {
  if (tab === "finished") return emptyBasketballBoard(board);
  const gameIds = tabGameIds(ids, tab);
  const players = board.players.filter((player) => gameIds.has(player.gameId));
  const playerIds = new Set(players.map((player) => player.id));
  const keepPick = (pick: PropPick) => Boolean(pick.playerId && playerIds.has(pick.playerId));
  const keepGap = (gap: { gameId?: string; playerId?: string }, experimental = false) =>
    experimental
      ? Boolean((gap.playerId && playerIds.has(gap.playerId)) || (gap.gameId && gameIds.has(gap.gameId)))
      : Boolean(gap.gameId && gameIds.has(gap.gameId));
  return {
    ...board,
    games: board.games.filter((game) => gameIds.has(game.id)),
    players,
    topPicks: board.topPicks.filter(keepPick),
    lottery: board.lottery.filter(keepPick),
    gapEdges: board.gapEdges.filter((edge) => gameIds.has(edge.gameId)),
    topGaps: board.topGaps.filter((gap) => keepGap(gap)),
    experimentalGaps: board.experimentalGaps.filter((gap) => keepGap(gap, true)),
    buyTargets: board.buyTargets.filter((target) => gameIds.has(target.gameId)),
    connections: board.connections.filter((connection) => gameIds.has(connection.gameId)),
  };
}

function sliceBasketballDashboard(dash: BasketballDashboard, tab: BoardTab): BasketballDashboard {
  return {
    ...dash,
    finished: tab === "finished" ? dash.finished : [],
    board: sliceBasketballBoard(dash.board, tab, dash.ids),
  };
}

function sliceSportsBoard(board: SportsBoard, tab: BoardTab, nowMs: number): SportsBoard {
  if (board.disabled) return board;
  const sport = board.sport === "tennis" ? "tennis" : "football";
  const games = board.games.filter((game) => {
    const bucket = classifyMatch(
      { statusState: game.status.state, kickoff: game.date, sport },
      nowMs,
    );
    if (tab === "finished") return bucket === "finished";
    if (tab === "today") return bucket === "live" || bucket === "today";
    return bucket === "upcoming";
  });
  const gameIds = new Set(games.map((game) => game.id));
  return { ...board, games, topPicks: board.topPicks.filter((pick) => gameIds.has(pick.gameId)) };
}

function inTab(kickoff: string, tab: BoardTab, nowMs: number): boolean {
  const bucket = classifyMatch({ statusState: "pre", kickoff, sport: "football" }, nowMs);
  if (tab === "finished") return bucket === "finished";
  if (tab === "today") return bucket === "live" || bucket === "today";
  return bucket === "upcoming";
}

export function dashboardSnapshotPath(
  sport: "football" | "basketball",
  tab: BoardTab,
): { input: string; fallbacks: string[] } {
  return {
    input: `/api/dashboard?sport=${sport}&tab=${tab}`,
    fallbacks: [`/api/dashboard?sport=${sport}`],
  };
}

export function visibleDashboardCounts(
  dashboard: FootballDashboard | BasketballDashboard,
  active: BoardTab,
  nowMs: number,
): DashboardCounts {
  const base = dashboard.counts;
  if (active === "finished") return { ...base, finished: dashboard.finished.length };
  if (dashboard.sport === "football") {
    const split = splitDashboardWindow(
      dashboard.board.fixtures.map((fx) => ({ ...fx, sport: "football" as const, completedAt: fx.completedAt ?? null })),
      nowMs,
    );
    return active === "today"
      ? { ...base, today: split.live.length + split.today.length }
      : { ...base, upcoming: split.upcoming.length };
  }
  const split = splitDashboardWindow(
    dashboard.board.games.map((game) => ({ ...game, sport: "basketball" as const, completedAt: game.completedAt ?? null })),
    nowMs,
  );
  return active === "today"
    ? { ...base, today: split.live.length + split.today.length }
    : { ...base, upcoming: split.upcoming.length };
}

export function sliceSportDashboardTab(dashboard: FootballDashboard, tab: BoardTab): FootballDashboard;
export function sliceSportDashboardTab(dashboard: BasketballDashboard, tab: BoardTab): BasketballDashboard;
export function sliceSportDashboardTab(
  dashboard: FootballDashboard | BasketballDashboard,
  tab: BoardTab,
): FootballDashboard | BasketballDashboard {
  return dashboard.sport === "football"
    ? sliceFootballDashboard(dashboard, tab)
    : sliceBasketballDashboard(dashboard, tab);
}

export function sliceOverviewTab(overview: OverviewDashboard, tab: BoardTab): OverviewDashboard {
  const nowMs = Number.isFinite(Date.parse(overview.now)) ? Date.parse(overview.now) : Date.now();
  const sports = (overview.sports ?? []).map((board) => sliceSportsBoard(board, tab, nowMs));
  if (tab === "finished") {
    return {
      ...overview,
      football: null,
      basketball: null,
      finished: overview.finished,
      opportunities: [],
      watchlist: [],
      sports,
    };
  }
  return {
    ...overview,
    finished: [],
    football: overview.football ? sliceFootballDashboard(overview.football, tab) : null,
    basketball: overview.basketball ? sliceBasketballDashboard(overview.basketball, tab) : null,
    opportunities: overview.opportunities.filter((item) => inTab(item.kickoff, tab, nowMs)),
    watchlist: overview.watchlist.filter((item) => inTab(item.kickoff, tab, nowMs)),
    sports,
  };
}
