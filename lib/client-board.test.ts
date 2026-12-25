import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  slimBasketballBoard,
  slimDayFixture,
  slimFootballBoard,
  slimOverview,
} from "./client-board";
import { basketballSpreadProb } from "./basketball";
import { bestBasketballTopMarket, bestFootballTopMarket, sportsNoVigProb } from "./opportunities";
import { TopMarketPanel } from "../components/ui";
import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "./basketball";
import type { DayFixture } from "./day-archive";
import type { OverviewDashboard } from "./dashboard-window";
import type { Opportunity, TopMarket } from "./decision";
import type { Fixture, FootballBoard, Selection } from "./football";

function selection(i: number, verdict: Selection["verdict"]): Selection {
  return {
    key: `sel-${i}`,
    group: "main",
    label: `Selection ${i}`,
    prob: 0.6,
    hist: { hit: 30, n: 50, rate: 0.6, consistency: 60, seasons: [{ season: "2025-26", hits: 30, n: 50 }] } as Selection["hist"],
    verdict,
    odds: 1.9,
    american: "-111",
    implied: 0.526,
    edge: 0.074,
    ev: 0.07,
    calibratedProb: 0.61,
    bestOdds: 1.95,
    bestAmerican: "-105",
    bestProvider: "Book",
    bookCount: 3,
    openingOdds: 1.85,
    closingOdds: 1.9,
    movementDelta: 0.05,
  };
}

function prop(playerId: string, i: number, verdict: PropPick["verdict"]): PropPick {
  return {
    key: `${playerId}-prop-${i}`,
    playerId,
    playerName: `Player ${playerId}`,
    team: "TST",
    opp: "OPP",
    stat: "pts",
    statLabel: "Points",
    line: 20.5 + i,
    side: "over",
    prob: 0.66,
    calibratedProb: 0.64,
    uncertainty: 0.04,
    mu: 22,
    sd: 4,
    hitSeason: { hits: 40, n: 60, rate: 0.667 },
    hitLast10: { hits: 7, n: 10, rate: 0.7 },
    hitPrev: { hits: 35, n: 55, rate: 0.636 },
    consistency: 64,
    verdict,
    kind: "standard",
    gapNote: "A reasonably long explanation of the lineup and pace context for this prop line.",
  } as unknown as PropPick;
}

describe("client board payload budgets", () => {
  it("strips avoid picks, unused history seasons and duplicate avoid lists from football", () => {
    const fixtures = Array.from({ length: 30 }, (_, fi) => {
      const markets = Array.from({ length: 80 }, (_, i) => selection(i, i % 2 === 0 ? "neutral" : "avoid"));
      return {
        id: `fx-${fi}`,
        leagueName: "Test League",
        venue: "Test Park",
        markets,
        avoid: markets.filter((m) => m.verdict === "avoid"),
        topPicks: markets.slice(0, 2),
        bestEdge: null,
        home: {
          short: "HOM",
          abbr: "HOM",
          elo: 1500,
          form: Array.from({ length: 10 }, () => ({ opp: "OPP", result: "W", gf: 2, ga: 1, home: true, date: "2026-01-01" })),
        },
        away: {
          short: "AWY",
          abbr: "AWY",
          elo: 1480,
          form: Array.from({ length: 10 }, () => ({ opp: "OPP", result: "L", gf: 1, ga: 2, home: false, date: "2026-01-01" })),
        },
      } as unknown as Fixture;
    });
    const board = { fixtures } as FootballBoard;
    const raw = JSON.stringify(board).length;
    const slim = slimFootballBoard(board);
    expect(slim.fixtures.every((fx) => fx.markets.every((m) => m.verdict !== "avoid"))).toBe(true);
    expect(slim.fixtures.every((fx) => fx.avoid.length === 0)).toBe(true);
    expect(slim.fixtures.every((fx) => fx.markets.every((m) => m.hist?.seasons.length === 0))).toBe(true);
    expect(slim.fixtures[0].topPicks).toHaveLength(2);
    expect(slim.fixtures.every((fx) => "topMarket" in fx)).toBe(true);
    expect(slim.fixtures.every((fx) => fx.topMarket === null)).toBe(true);
    expect(JSON.stringify(slim).length).toBeLessThan(raw * 0.7);
  });

  it("ships only the basketball players and lines the page renders, within budget", () => {
    const players: BballPlayer[] = [];
    for (let i = 0; i < 287; i++) {
      const id = `p${i}`;
      const props = Array.from({ length: 41 }, (_, n) => prop(id, n, n % 6 === 0 ? "avoid" : "green"));
      players.push({
        id,
        name: `Player ${i}`,
        team: "TST",
        teamName: "Test",
        opp: "OPP",
        oppName: "Opponent",
        pos: "G",
        min: 30,
        minutesLast5: 31,
        minutesTrend: 1,
        availability: null,
        teammatesOut: [],
        gameId: "g1",
        ppg: 20,
        rpg: 5,
        apg: 4,
        recommended: props.slice(0, 5),
        allProps: props,
        dots: [],
        risks: [],
      } as BballPlayer);
    }
    const topPicks = players.slice(0, 10).flatMap((p) => p.recommended.slice(0, 2));
    const games = Array.from({ length: 20 }, (_, i) => ({
      id: `g${i}`,
      markets: Array.from({ length: 20 }, (_, n) => selection(n, "neutral")),
      odds: { provider: "Book" },
      bestEdge: selection(0, "green"),
      marketGap: selection(1, "neutral"),
      topPicks: topPicks.slice(0, 4),
    }));
    const board = {
      games,
      players,
      topPicks,
      lottery: [],
      gapEdges: [],
      connections: [],
    } as unknown as BasketballBoard;

    const raw = JSON.stringify(board).length;
    const slim = slimBasketballBoard(board);

    expect(raw).toBeGreaterThan(1_000_000);
    expect(slim.players.map((p) => p.id)).toEqual(players.slice(0, 10).map((p) => p.id));
    expect(slim.players.every((p) => p.recommended.length <= 1)).toBe(true);
    expect(slim.players.every((p) => p.allProps.length <= 10)).toBe(true);
    expect(slim.players.every((p) => p.allProps.every((x) => x.verdict !== "avoid"))).toBe(true);
    expect(slim.games.every((g) => g.markets.length === 0 && g.odds === null && g.bestEdge === null && g.marketGap === null)).toBe(true);
    expect(slim.topPicks).toBe(topPicks);
    expect(JSON.stringify(slim).length).toBeLessThan(400 * 1024);
  });

  it("rounds long probabilities and trims finished tips to rendered fields", () => {
    const fixture = {
      sport: "football",
      id: "fx-1",
      dayIst: "2026-12-21",
      league: "Premier League",
      leagueShort: "EPL",
      kickoff: "2026-12-21T15:00:00Z",
      homeTeam: "Home",
      awayTeam: "Away",
      statusState: "post",
      homeScore: 2,
      awayScore: 1,
      homeHtScore: 1,
      awayHtScore: 0,
      completedAt: "2026-12-21T17:00:00Z",
      archivedAt: "2026-12-21T17:05:00Z",
      tips: [
        {
          key: "home",
          group: "Match result",
          label: "Home win",
          verdict: "green",
          prob: 0.6479862056431547,
          odds: 1.912345,
          line: null,
          playerId: "p1",
          stat: "pts",
          side: "over",
          outcome: 1,
          outcomeLabel: "win",
          detail: "2-1",
          actualValue: 1,
        },
      ],
    } as DayFixture;
    const slim = slimDayFixture(fixture);
    const tip = slim.tips[0];
    expect(tip.prob).toBe(0.648);
    expect(tip.odds).toBeNull();
    expect(tip.line).toBeNull();
    expect("playerId" in tip).toBe(false);
    expect(tip.label).toBe("Home win");
    expect(tip.outcome).toBe(1);
    expect(tip.detail).toBe("2-1");
  });

  it("slims the overview without repeating finished games inside each sport", () => {
    const finished = [
      {
        sport: "football",
        id: "f1",
        dayIst: "2026-12-21",
        league: "L",
        leagueShort: "L",
        kickoff: "2026-12-21T15:00:00Z",
        homeTeam: "A",
        awayTeam: "B",
        statusState: "post",
        homeScore: 1,
        awayScore: 0,
        homeHtScore: 0,
        awayHtScore: 0,
        completedAt: "2026-12-21T17:00:00Z",
        archivedAt: "2026-12-21T17:05:00Z",
        tips: [
          {
            key: "home",
            group: "Match result",
            label: "Home win",
            verdict: "green",
            prob: 0.7123456789012345,
            odds: 1.8,
            line: null,
            outcome: 1,
            outcomeLabel: "win",
            detail: "1-0",
            actualValue: 1,
          },
        ],
      },
    ] as DayFixture[];
    const opportunity = {
      id: "o1",
      sport: "football",
      league: "L",
      kickoff: "2026-12-21T15:00:00Z",
      match: "A vs B",
      player: null,
      market: "Match result",
      selection: "Home win",
      fairProb: 0.6123456789012345,
      fairOdds: 1.63333333333,
      odds: 1.9,
      provider: "Book",
      reliability: { level: "high", label: "High", n: 120, hitRate: 0.678912345 },
      decision: "bet",
      reasons: ["one", "two", "three", "four"],
      risks: ["risk one", "risk two", "risk three", "risk four"],
      injuryStatus: null,
      gapLift: 0.123456,
      rawProb: 0.55,
      calibratedProb: 0.58,
      implied: 0.52,
      ev: 0.12,
      uncertainty: 0.03,
      movement: null,
      dataQuality: "high",
      score: 88,
      kellyFraction: 0.1,
      stakePct: 2,
      flags: ["a"],
    } as unknown as Opportunity;
    const overview = {
      now: "2026-12-21T18:00:00Z",
      finished,
      football: { sport: "football", now: "2026-12-21T18:00:00Z", finished, board: { fixtures: [] }, counts: { finished: 1, today: 0, upcoming: 0 }, ids: { live: [], today: [], upcoming: [] } },
      basketball: null,
      opportunities: [opportunity],
      counts: { finished: 1, today: 0, upcoming: 0 },
      stale: false,
      models: { football: "v", basketball: "v" },
    } as unknown as OverviewDashboard;
    const raw = JSON.stringify(overview).length;
    const slim = slimOverview(overview);
    expect(slim.finished).toHaveLength(1);
    expect(slim.finished[0].tips[0].prob).toBe(0.7123);
    expect(slim.football?.finished).toEqual([]);
    expect(slim.opportunities[0].fairProb).toBe(0.6123);
    expect(slim.opportunities[0].fairOdds).toBe(1.63);
    expect(slim.opportunities[0].reasons).toHaveLength(3);
    expect(slim.opportunities[0].risks).toHaveLength(3);
    expect("rawProb" in slim.opportunities[0]).toBe(false);
    expect(JSON.stringify(slim).length).toBeLessThan(raw);
  });
});

describe("top market panel recommendation labels", () => {
  const now = new Date("2026-12-25T12:00:00Z");

  function footballTopMarket(): TopMarket {
    const valuePick = {
      key: "home",
      group: "Match result",
      label: "Arsenal win",
      prob: 0.47,
      calibratedProb: 0.48,
      hist: { hit: 45, n: 100, rate: 0.45, consistency: 55, seasons: [{ season: "2025/26", hits: 45, n: 100, rate: 0.45 }] },
      verdict: "neutral",
      odds: 2.3,
      american: null,
      implied: 0.4348,
      edge: 0.045,
      ev: 0.104,
      bestOdds: 2.3,
      bestAmerican: null,
      bestProvider: "Book A",
      bestNoVigProb: 0.44,
      bookCount: 3,
      openingOdds: 2.3,
      closingOdds: null,
      movementDelta: 0,
      marketVerified: true,
    } as unknown as Selection;
    const likeliest = {
      key: "over25",
      group: "Total goals",
      label: "Over 2.5 goals",
      prob: 0.62,
      calibratedProb: 0.62,
      hist: { hit: 120, n: 200, rate: 0.6, consistency: 60, seasons: [{ season: "2025/26", hits: 120, n: 200, rate: 0.6 }] },
      verdict: "neutral",
      odds: 1.55,
      american: null,
      implied: 0.645,
      edge: -0.025,
      ev: -0.039,
      bestOdds: 1.55,
      bestAmerican: null,
      bestProvider: "Book A",
      bestNoVigProb: 0.6,
      bookCount: 3,
      openingOdds: 1.55,
      closingOdds: null,
      movementDelta: 0,
      marketVerified: true,
    } as unknown as Selection;
    const fixture = {
      id: "fx-top-1",
      league: "eng.1",
      kickoff: "2026-12-26T15:00:00Z",
      statusState: "pre",
      status: "STATUS_SCHEDULED",
      home: { name: "Arsenal", short: "ARS", abbr: "ARS", missing: false },
      away: { name: "Chelsea", short: "CHE", abbr: "CHE", missing: false },
      markets: [valuePick, likeliest],
      predictionSupported: true,
    } as unknown as Fixture;
    const board = { fetchedAt: now.toISOString() } as unknown as FootballBoard;
    const market = bestFootballTopMarket(board, fixture, now);
    expect(market).not.toBeNull();
    return market!;
  }

  function basketballTopMarket(): TopMarket {
    const valuePick = {
      key: "home",
      group: "Moneyline",
      label: "Lakers",
      prob: 0.46,
      calibratedProb: 0.46,
      hist: { hit: 400, n: 830, rate: 0.6578, consistency: 55, seasons: [{ season: "2025-26", hits: 400, n: 830, rate: 0.48 }] },
      verdict: "neutral",
      odds: 2.2,
      american: null,
      implied: 0.4545,
      edge: 0.0055,
      ev: 0.012,
      bestOdds: 2.2,
      bestAmerican: null,
      bestProvider: "Book B",
      bestNoVigProb: 0.45,
      bookCount: 3,
      openingOdds: 2.2,
      closingOdds: null,
      movementDelta: 0,
      marketVerified: true,
    } as unknown as Selection;
    const likeliest = {
      key: "over",
      group: "Total",
      label: "Over 220.5",
      prob: 0.61,
      calibratedProb: 0.61,
      hist: { hit: 400, n: 830, rate: 0.48, consistency: 55, seasons: [{ season: "2025-26", hits: 400, n: 830, rate: 0.48 }] },
      verdict: "neutral",
      odds: 1.55,
      american: null,
      implied: 0.645,
      edge: -0.035,
      ev: -0.0545,
      bestOdds: 1.55,
      bestAmerican: null,
      bestProvider: "Book B",
      bestNoVigProb: 0.6,
      bookCount: 3,
      openingOdds: 1.55,
      closingOdds: null,
      movementDelta: 0,
      marketVerified: true,
    } as unknown as Selection;
    const game = {
      id: "bb-top-1",
      kickoff: "2026-12-26T01:00:00Z",
      statusState: "pre",
      status: "STATUS_SCHEDULED",
      home: { short: "LAL" },
      away: { short: "BOS" },
      markets: [valuePick, likeliest],
    } as unknown as BballGame;
    const board = { fetchedAt: now.toISOString() } as unknown as BasketballBoard;
    const market = bestBasketballTopMarket(board, game, now);
    expect(market).not.toBeNull();
    return market!;
  }

  it("keeps a football value pick on the watchlist when the likeliest result differs", () => {
    const market = footballTopMarket();
    expect(market.status).toBe("WATCHLIST");
    expect(market.decision).toBeNull();
    expect(market.selection).toBe("Arsenal win");
    expect(market.mostLikely).toMatchObject({ group: "Total goals", selection: "Over 2.5 goals", modelProb: 0.62 });
    expect(market.watchlist).toMatchObject({ group: "Match result", selection: "Arsenal win", odds: 2.3, modelProb: 0.48 });
    expect(market.watchlist!.impliedProb).toBeCloseTo(1 / 2.3, 4);
    expect(market.watchlist!.conservativeProb).toBeGreaterThan(0);
    expect(market.watchlist!.conservativeProb).toBeLessThan(market.watchlist!.modelProb);
    expect(market.historySelection).toBe("Arsenal win");

    const html = renderToStaticMarkup(createElement(TopMarketPanel, { market }));
    expect(html).toContain("No recommended bet");
    expect(html).toContain("Most likely result: Over 2.5 goals (62%)");
    expect(html).toContain("Possible value, not recommended: Arsenal win (Match result) · odds 2.30");
    expect(html).toContain("bookmaker implied 43.5%");
    expect(html).toContain("our estimate 48.0%");
    expect(html).toContain(`cautious estimate ${(market.watchlist!.conservativeProb * 100).toFixed(1)}%`);
    expect(html).toContain("Past hit rate for &quot;Arsenal win&quot; picks (not this match): 45% across 100 tracked picks · 2025/26: 45% (45/100)");
    expect(html).not.toContain("chance</span>");
  });

  it("keeps a basketball value pick on the watchlist when the likeliest result differs", () => {
    const market = basketballTopMarket();
    expect(market.status).toBe("WATCHLIST");
    expect(market.decision).toBeNull();
    expect(market.selection).toBe("Lakers");
    expect(market.mostLikely).toMatchObject({ group: "Total", selection: "Over 220.5", modelProb: 0.61 });
    expect(market.watchlist).toMatchObject({ group: "Moneyline", selection: "Lakers", odds: 2.2, modelProb: 0.46 });
    expect(market.watchlist!.impliedProb).toBeCloseTo(1 / 2.2, 4);
    expect(market.watchlist!.conservativeProb).toBeLessThan(market.watchlist!.modelProb);
    expect(market.historySelection).toBe("Lakers");

    const html = renderToStaticMarkup(createElement(TopMarketPanel, { market }));
    expect(html).toContain("No recommended bet");
    expect(html).toContain("Most likely result: Over 220.5 (61%)");
    expect(html).toContain("Possible value, not recommended: Lakers (Moneyline) · odds 2.20");
    expect(html).toContain("bookmaker implied 45.5%");
    expect(html).toContain("our estimate 46.0%");
    expect(html).toContain(`cautious estimate ${(market.watchlist!.conservativeProb * 100).toFixed(1)}%`);
    expect(html).toContain("Past hit rate for &quot;Lakers&quot; picks (not this match): 48% across 830 tracked picks · 2025-26: 48% (400/830)");
    expect(html).not.toContain("chance</span>");
  });

  it("still headlines picks only for BEST_BET and POTENTIAL statuses", () => {
    for (const [status, decision] of [["BEST_BET", "STRONG"], ["POTENTIAL", "POTENTIAL"]] as const) {
      const market: TopMarket = {
        group: "Match result",
        selection: "Arsenal win",
        modelProb: 0.55,
        decision,
        status,
        statusLabel: status === "BEST_BET" ? "Best bet" : "Potential opportunity",
        reason: "Fresh verified price and a positive cautious edge.",
        odds: 2.1,
        provider: "Book A",
        quoteTimestamp: now.toISOString(),
        mostLikely: { group: "Match result", selection: "Arsenal win", modelProb: 0.55 },
        watchlist: null,
        historySelection: "Arsenal win",
        seasons: [{ season: "2025/26", hits: 55, n: 100, rate: 0.55 }],
      };
      const html = renderToStaticMarkup(createElement(TopMarketPanel, { market }));
      expect(html).toContain(">Arsenal win</span>");
      expect(html).toContain("55% chance");
      expect(html).not.toContain("No recommended bet");
      expect(html).toContain("Past hit rate for &quot;Arsenal win&quot; picks (not this match)");
    }
  });
});

describe("spread probability consistency", () => {
  it("prices the signed home spread line on the correct side", () => {
    const homeUnderdog = basketballSpreadProb(-1.291, 4.5, 13.845);
    expect(homeUnderdog).toBeCloseTo(0.5887, 2);
    expect(1 - homeUnderdog).toBeCloseTo(0.4113, 2);
    const homeFavorite = basketballSpreadProb(9.029, -6.5, 13.845);
    expect(homeFavorite).toBeGreaterThan(0.5);
    expect(homeFavorite).toBeLessThan(0.7334);
  });

  it("does not fall back to moneyline probabilities for spread markets", () => {
    const market = {
      noVig: { home: 0.6, draw: null, away: 0.4, over: 0.5, under: 0.5 },
    } as never;
    expect(sportsNoVigProb(market, "spread_home")).toBeNull();
    expect(sportsNoVigProb(market, "spread_away")).toBeNull();
    expect(sportsNoVigProb({ ...(market as object), noVigSpread: { home: 0.52, away: 0.48 } } as never, "spread_home")).toBe(0.52);
  });
});
