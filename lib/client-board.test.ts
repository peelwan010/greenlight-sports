import { describe, expect, it } from "vitest";
import {
  slimBasketballBoard,
  slimDayFixture,
  slimFootballBoard,
  slimOverview,
} from "./client-board";
import type { BasketballBoard, BballPlayer, PropPick } from "./basketball";
import type { DayFixture } from "./day-archive";
import type { OverviewDashboard } from "./dashboard-window";
import type { Opportunity } from "./decision";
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
