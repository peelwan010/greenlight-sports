import type { BasketballBoard, PropPick } from "./basketball";
import type { Fixture, FootballBoard, Selection } from "./football";

function slimSelection(selection: Selection): Selection {
  const {
    ev,
    calibratedProb,
    bestOdds,
    bestAmerican,
    bestProvider,
    bookCount,
    openingOdds,
    closingOdds,
    movementDelta,
    ...keep
  } = selection;
  void ev;
  void calibratedProb;
  void bestOdds;
  void bestAmerican;
  void bestProvider;
  void bookCount;
  void openingOdds;
  void closingOdds;
  void movementDelta;
  return {
    ...keep,
    hist: selection.hist
      ? {
          hit: selection.hist.hit,
          n: selection.hist.n,
          rate: selection.hist.rate,
          consistency: selection.hist.consistency,
          seasons: [],
        }
      : null,
  } as unknown as Selection;
}

function slimTeam(team: Fixture["home"]): Fixture["home"] {
  return { short: team.short, abbr: team.abbr, elo: team.elo } as unknown as Fixture["home"];
}

function slimProp(prop: PropPick): PropPick {
  return {
    key: prop.key,
    side: prop.side,
    line: prop.line,
    statLabel: prop.statLabel,
    verdict: prop.verdict,
    gapLift: prop.gapLift,
    hitSeason: prop.hitSeason,
    hitLast10: prop.hitLast10,
    consistency: prop.consistency,
    hitWithout: prop.hitWithout,
    prob: prop.prob,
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
        home: slimTeam(fixture.home),
        away: slimTeam(fixture.away),
        markets: fixture.markets.filter((selection) => selection.verdict !== "avoid").map(slimSelection),
        topPicks: fixture.topPicks.map(slimSelection),
        bestEdge: fixture.bestEdge ? slimSelection(fixture.bestEdge) : null,
        avoid: [],
      } as unknown as Fixture;
    }),
  };
}

/** Keep only the basketball players and lines the client boards render. */
export function slimBasketballBoard(board: BasketballBoard): BasketballBoard {
  const shown = new Set(
    board.topPicks.map((pick) => pick.playerId).filter((id): id is string => Boolean(id)),
  );
  return {
    ...board,
    games: board.games.map((game) => ({
      ...game,
      markets: [],
      odds: null,
      bestEdge: null,
      marketGap: null,
    })),
    players: board.players
      .filter((player) => shown.has(player.id))
      .map((player) => ({
        ...player,
        recommended: player.recommended.slice(0, 1).map(slimProp),
        allProps: player.allProps
          .filter((prop) => prop.verdict !== "avoid")
          .slice(0, 10)
          .map(slimProp),
      })),
  };
}
