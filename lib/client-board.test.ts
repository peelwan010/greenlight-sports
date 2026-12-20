import { describe, expect, it } from "vitest";
import { slimBasketballBoard, slimFootballBoard } from "./client-board";
import type { BasketballBoard, BballPlayer, PropPick } from "./basketball";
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
});
