import type {
  BasketballBoard,
  BballGame,
  BballPlayer,
  GapEdge,
  PropPick,
} from "./basketball";
import type { DayFixture, DayTip } from "./day-archive";
import type { Opportunity } from "./decision";
import { bestBasketballTopMarket, bestFootballTopMarket } from "./opportunities";
import type { OverviewDashboard } from "./dashboard-window";
import type { Fixture, FootballBoard, Selection } from "./football";

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function roundNumber<T>(value: T, digits = 4): T {
  return (typeof value === "number" && Number.isFinite(value) ? round(value, digits) : value) as T;
}

function roundHit<T extends { hits: number; n: number; rate: number } | null | undefined>(hit: T): T {
  if (!hit) return hit;
  return { ...hit, rate: round(hit.rate, 4) };
}

function slimSelection(selection: Selection): Selection {
  const { ev, ...keep } = selection;
  void ev;
  return {
    ...keep,
    prob: roundNumber(selection.prob, 4),
    calibratedProb: roundNumber(selection.calibratedProb, 4),
    implied: roundNumber(selection.implied, 4),
    bestNoVigProb: roundNumber(selection.bestNoVigProb, 4),
    edge: roundNumber(selection.edge, 4),
    hist: selection.hist
      ? {
          hit: selection.hist.hit,
          n: selection.hist.n,
          rate: roundNumber(selection.hist.rate, 4),
          consistency: roundNumber(selection.hist.consistency, 1),
          seasons: [],
        }
      : null,
  } as unknown as Selection;
}

function slimTeam(team: Fixture["home"]): Fixture["home"] {
  return {
    short: team.short,
    abbr: team.abbr,
    elo: roundNumber(team.elo, 1),
  } as unknown as Fixture["home"];
}

function slimProp(prop: PropPick): PropPick {
  return {
    key: prop.key,
    playerId: prop.playerId,
    playerName: prop.playerName,
    team: prop.team,
    opp: prop.opp,
    stat: prop.stat,
    side: prop.side,
    line: prop.line,
    statLabel: prop.statLabel,
    mu: prop.mu,
    sd: prop.sd,
    hitPrev: prop.hitPrev,
    gapNote: prop.gapNote,
    gapApplied: prop.gapApplied,
    kind: prop.kind,
    verdict: prop.verdict,
    gapLift: roundNumber(prop.gapLift, 3),
    hitSeason: roundHit(prop.hitSeason),
    hitLast10: roundHit(prop.hitLast10),
    consistency: roundNumber(prop.consistency, 1),
    hitWithout: roundHit(prop.hitWithout),
    prob: roundNumber(prop.prob, 4),
    calibratedProb: roundNumber(prop.calibratedProb, 4),
    noVigProb: roundNumber(prop.noVigProb ?? null, 4),
    marketVerified: prop.marketVerified,
    lineSource: prop.lineSource,
    isMainLine: prop.isMainLine === true,
    bookCount: prop.bookCount ?? 1,
    bookmaker: prop.bookmaker ?? null,
    bookmakers: prop.bookmakers ?? [],
    decimalOdds: roundNumber(prop.decimalOdds ?? null, 3),
    source: prop.source,
    actionable: prop.actionable,
    quoteTimestamp: prop.quoteTimestamp ?? null,
    eventId: prop.eventId ?? null,
    quoteRetrievedAt: prop.quoteRetrievedAt ?? null,
  } as PropPick;
}

/** Keep only the football fields the client boards render. */
export function slimFootballBoard(board: FootballBoard): FootballBoard {
  return {
    ...board,
    fixtures: board.fixtures.map((fixture) => {
      const { leagueName, venue, status, bucket, bucketLabel, marketGap, odds, ...keep } = fixture;
      void leagueName;
      void venue;
      void status;
      void bucket;
      void bucketLabel;
      void marketGap;
      void odds;
      return {
        ...keep,
        lambdaHome: roundNumber(fixture.lambdaHome, 3),
        lambdaAway: roundNumber(fixture.lambdaAway, 3),
        eloDiff: roundNumber(fixture.eloDiff, 1),
        headline: fixture.headline
          ? {
              home: roundNumber(fixture.headline.home, 4),
              draw: roundNumber(fixture.headline.draw, 4),
              away: roundNumber(fixture.headline.away, 4),
            }
          : fixture.headline,
        home: slimTeam(fixture.home),
        away: slimTeam(fixture.away),
        markets: fixture.markets.filter((selection) => selection.verdict !== "avoid").map(slimSelection),
        topPicks: fixture.topPicks.map(slimSelection),
        bestEdge: fixture.bestEdge ? slimSelection(fixture.bestEdge) : null,
        topMarket: bestFootballTopMarket(board, fixture),
        avoid: [],
      } as unknown as Fixture;
    }),
  };
}

function slimGapEdge(edge: GapEdge): GapEdge {
  return {
    ...edge,
    prob: roundNumber(edge.prob, 4),
    baselineProb: roundNumber(edge.baselineProb, 4),
    gapLift: roundNumber(edge.gapLift, 3),
    mu: roundNumber(edge.mu, 2),
    baselineMu: roundNumber(edge.baselineMu, 2),
    hitWithout: roundHit(edge.hitWithout),
  };
}

function slimGame(game: BballGame): BballGame {
  return {
    ...game,
    predHome: roundNumber(game.predHome, 3),
    predAway: roundNumber(game.predAway, 3),
    predTotal: roundNumber(game.predTotal, 3),
    predMargin: roundNumber(game.predMargin, 3),
    homeWin: roundNumber(game.homeWin, 4),
    markets: [],
    odds: null,
    bestEdge: null,
    marketGap: null,
    cardDetail: {
      markets: game.markets.filter((selection) => selection.verdict !== "avoid").map(slimSelection),
      odds: game.odds ? {
        ...game.odds,
        home: roundNumber(game.odds.home, 3),
        draw: roundNumber(game.odds.draw, 3),
        away: roundNumber(game.odds.away, 3),
        totalLine: roundNumber(game.odds.totalLine, 2),
        overOdds: roundNumber(game.odds.overOdds, 3),
        underOdds: roundNumber(game.odds.underOdds, 3),
        spreadHomeLine: roundNumber(game.odds.spreadHomeLine, 2),
        spreadHomeOdds: roundNumber(game.odds.spreadHomeOdds, 3),
        spreadAwayOdds: roundNumber(game.odds.spreadAwayOdds, 3),
      } : null,
      bestEdge: game.bestEdge ? slimSelection(game.bestEdge) : null,
      marketGap: game.marketGap,
    },
    topPicks: game.topPicks.map(slimSelection),
  };
}

function propStrength(prop: PropPick): number {
  const rank = prop.verdict === "green" ? 3 : prop.verdict === "lean" ? 2 : prop.verdict === "neutral" ? 1 : 0;
  const prob = prop.calibratedProb ?? prop.prob ?? 0;
  const market = prop.noVigProb ?? (prop.decimalOdds && prop.decimalOdds > 1 ? 1 / prop.decimalOdds : null);
  const edge = market != null ? prob - market : 0;
  return rank * 1000 + edge * 100 + prob;
}

function hasPricedProp(player: BballPlayer): boolean {
  return player.allProps.some(
    (prop) =>
      prop.verdict !== "avoid" &&
      prop.marketVerified === true &&
      prop.decimalOdds != null &&
      prop.decimalOdds > 1,
  );
}

function playerStrength(player: BballPlayer): number {
  return player.allProps.reduce((best, prop) => Math.max(best, propStrength(prop)), -Infinity);
}

function slimPlayer(player: BballPlayer, maxProps = 10): BballPlayer {
  return {
    ...player,
    min: roundNumber(player.min, 1),
    minutesLast5: roundNumber(player.minutesLast5, 1),
    minutesTrend: roundNumber(player.minutesTrend, 2),
    ppg: roundNumber(player.ppg, 2),
    rpg: roundNumber(player.rpg, 2),
    apg: roundNumber(player.apg, 2),
    recommended: player.recommended.slice(0, 1).map(slimProp),
    allProps: [...player.allProps]
      .filter((prop) => prop.verdict !== "avoid")
      .sort((a, b) => propStrength(b) - propStrength(a))
      .slice(0, maxProps)
      .map(slimProp),
  };
}

const MAX_GAME_PLAYERS = 10;
const MAX_GAME_PROPS_PER_PLAYER = 4;

/** Keep only the basketball players and lines the client boards render. */
export function slimBasketballBoard(board: BasketballBoard): BasketballBoard {
  const topPickIds = new Set(
    board.topPicks.map((pick) => pick.playerId).filter((id): id is string => Boolean(id)),
  );
  const byGame = new Map<string, BballPlayer[]>();
  for (const player of board.players) {
    if (!player.gameId) continue;
    const list = byGame.get(player.gameId) ?? [];
    list.push(player);
    byGame.set(player.gameId, list);
  }
  const extra = new Set<string>();
  for (const list of byGame.values()) {
    const taken = list.filter((player) => topPickIds.has(player.id)).length;
    if (taken >= MAX_GAME_PLAYERS) continue;
    const picks = list
      .filter((player) => !topPickIds.has(player.id) && hasPricedProp(player))
      .sort((a, b) => playerStrength(b) - playerStrength(a))
      .slice(0, MAX_GAME_PLAYERS - taken);
    for (const player of picks) extra.add(player.id);
  }
  return {
    ...board,
    games: board.games.map((game) => ({ ...slimGame(game), topMarket: bestBasketballTopMarket(board, game) })),
    players: board.players
      .filter((player) => topPickIds.has(player.id) || extra.has(player.id))
      .map((player) => slimPlayer(player, topPickIds.has(player.id) ? 10 : MAX_GAME_PROPS_PER_PLAYER)),
    gapEdges: board.gapEdges?.map(slimGapEdge),
  };
}

/** Keep the fields every finished-games view renders; drop odds and lineup metadata. */
export function slimDayTip(tip: DayTip): DayTip {
  return {
    key: tip.key,
    group: tip.group,
    label: tip.label,
    verdict: tip.verdict,
    prob: roundNumber(tip.prob, 4),
    odds: null,
    line: null,
    outcome: tip.outcome,
    outcomeLabel: tip.outcomeLabel,
    detail: tip.detail,
    actualValue: tip.actualValue,
  };
}

export function slimDayFixture(fixture: DayFixture): DayFixture {
  return {
    sport: fixture.sport,
    id: fixture.id,
    dayIst: fixture.dayIst,
    league: fixture.league,
    leagueShort: fixture.leagueShort,
    kickoff: fixture.kickoff,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    statusState: fixture.statusState,
    homeScore: fixture.homeScore,
    awayScore: fixture.awayScore,
    homeHtScore: fixture.homeHtScore,
    awayHtScore: fixture.awayHtScore,
    completedAt: fixture.completedAt,
    tips: fixture.tips.map(slimDayTip),
    archivedAt: fixture.archivedAt,
  };
}

function slimOpportunity(opportunity: Opportunity): Opportunity {
  return {
    id: opportunity.id,
    sport: opportunity.sport,
    league: opportunity.league,
    kickoff: opportunity.kickoff,
    match: opportunity.match,
    player: opportunity.player,
    market: opportunity.market,
    selection: opportunity.selection,
    fairProb: roundNumber(opportunity.fairProb, 4),
    fairOdds: roundNumber(opportunity.fairOdds, 2),
    odds: opportunity.odds,
    marketProb: roundNumber(opportunity.marketProb, 4),
    edge: roundNumber(opportunity.edge, 5),
    quoteTimestamp: opportunity.quoteTimestamp,
    provider: opportunity.provider,
    reliability: {
      level: opportunity.reliability.level,
      label: opportunity.reliability.label,
      n: opportunity.reliability.n,
      hitRate: roundNumber(opportunity.reliability.hitRate, 4),
    },
    decision: opportunity.decision,
    reasons: opportunity.reasons.slice(0, 3),
    risks: opportunity.risks.slice(0, 3),
    injuryStatus: opportunity.injuryStatus,
    gapLift: roundNumber(opportunity.gapLift, 3),
  } as unknown as Opportunity;
}

/**
 * Overview response payload: the combined finished list lives at the top level,
 * so the per-sport boards do not repeat it, and opportunities ship rendered fields only.
 */
export function slimOverview(overview: OverviewDashboard): OverviewDashboard {
  return {
    ...overview,
    finished: overview.finished.map(slimDayFixture),
    football: overview.football ? { ...overview.football, finished: [] } : null,
    basketball: overview.basketball ? { ...overview.basketball, finished: [] } : null,
    opportunities: overview.opportunities.map(slimOpportunity),
    watchlist: (overview.watchlist ?? []).map((w) => ({
      ...w,
      modelProb: roundNumber(w.modelProb, 4),
      fairOdds: roundNumber(w.fairOdds ?? 0, 2) || null,
    })),
  };
}
