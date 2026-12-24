import { beforeEach, describe, expect, it } from "vitest";
import { listOverviewPicks, overviewPickDrafts, recordOverviewPicks, resetMemoryOverviewPicks, summarizeOverviewPicks, type OverviewPick } from "./overview-picks";
import type { OverviewDashboard } from "./dashboard-window";

const overview = {
  models: { football: "football-poisson-elo-v1", basketball: "basketball-ratings-v2" },
  opportunities: [
    {
      id: "fb:m1:home",
      sport: "football",
      league: "eng.1",
      kickoff: "2026-12-22T15:00:00Z",
      match: "Arsenal vs Chelsea",
      player: null,
      market: "Match result",
      selection: "Arsenal to win",
      calibratedProb: 0.58,
      fairOdds: 1.72,
      odds: 2.1,
      implied: 0.476,
      edge: 0.104,
      ev: 0.218,
      decision: "STRONG",
    },
    {
      id: "fb:m2:away",
      sport: "football",
      league: "eng.1",
      kickoff: "2026-12-22T15:00:00Z",
      match: "Leeds vs Fulham",
      player: null,
      market: "Match result",
      selection: "Fulham to win",
      calibratedProb: 0.31,
      fairOdds: 3.2,
      odds: 2.5,
      implied: 0.4,
      edge: -0.09,
      ev: -0.225,
      decision: "NO BET",
    },
    {
      id: "fb:past:home",
      sport: "football",
      league: "eng.1",
      kickoff: "2026-12-20T15:00:00Z",
      match: "Old vs Game",
      player: null,
      market: "Match result",
      selection: "Old to win",
      calibratedProb: 0.6,
      fairOdds: 1.67,
      odds: 2.0,
      implied: 0.5,
      edge: 0.1,
      ev: 0.2,
      decision: "STRONG",
    },
  ],
} as unknown as OverviewDashboard;

const football = {
  fixtures: [
    { id: "m1", league: "eng.1", kickoff: "2026-12-22T15:00:00Z", home: { name: "Arsenal" }, away: { name: "Chelsea" }, markets: [{ key: "home", group: "Match result" }] },
    { id: "m2", league: "eng.1", kickoff: "2026-12-22T15:00:00Z", home: { name: "Leeds" }, away: { name: "Fulham" }, markets: [{ key: "away", group: "Match result" }] },
    { id: "past", league: "eng.1", kickoff: "2026-12-20T15:00:00Z", home: { name: "Old" }, away: { name: "Game" }, markets: [{ key: "home", group: "Match result" }] },
  ],
} as any;

describe("overview picks persistence", () => {
  beforeEach(() => resetMemoryOverviewPicks());

  it("persists only published future BET/LEAN picks and never overwrites them", async () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const drafts = overviewPickDrafts({ overview, football, basketball: null, now });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].selectionKey).toBe("home");
    expect(await recordOverviewPicks(null, drafts)).toBe(1);

    const changed = [{ ...drafts[0], modelProb: 0.99, decision: "LEAN" }];
    expect(await recordOverviewPicks(null, changed)).toBe(0);
    const stored = await listOverviewPicks(null);
    expect(stored).toHaveLength(1);
    expect(stored[0].modelProb).toBe(0.58);
  });

  it("publishes MLB and tennis picks from the overview with their sports boards", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const baseOpp = overview.opportunities[0];
    const sportsOverview = {
      ...overview,
      opportunities: [
        { ...baseOpp, id: "sp:g1:ml_home", sport: "mlb", league: "MLB", match: "Yankees vs Red Sox", market: "Moneyline", selection: "Yankees to win" },
        { ...baseOpp, id: "sp:t1:total_over", sport: "tennis", league: "Tennis · ATP", match: "Player A vs Player B", market: "Total", selection: "Over 21.5" },
      ],
    } as any;
    const sports = [
      {
        sport: "mlb", league: "MLB", generatedAt: "2026-12-21T11:00:00Z",
        games: [{
          id: "g1", league: "MLB", date: "2026-12-22T15:00:00Z", name: "Yankees vs Red Sox",
          home: { name: "Yankees" }, away: { name: "Red Sox" },
          picks: [{ id: "p1", kind: "moneyline", selection: "Yankees to win", line: null, odds: 1.9, modelProb: 0.6, marketProb: 0.52, marketBacked: true }],
        }],
      },
      {
        sport: "tennis", league: "Tennis · ATP", generatedAt: "2026-12-21T11:00:00Z",
        games: [{
          id: "t1", league: "Tennis · ATP", date: "2026-12-22T15:00:00Z", name: "Player A vs Player B",
          home: { name: "Player A" }, away: { name: "Player B" },
          picks: [{ id: "p2", kind: "total", selection: "Over 21.5", line: 21.5, odds: 1.9, modelProb: 0.55, marketProb: 0.5, marketBacked: true }],
        }],
      },
    ] as any;
    const drafts = overviewPickDrafts({ overview: sportsOverview, football: null, basketball: null, sports, now });
    expect(drafts).toHaveLength(2);
    const mlb = drafts.find((d) => d.sport === "mlb")!;
    expect(mlb.matchId).toBe("g1");
    expect(mlb.selectionKey).toBe("ml_home");
    const tennis = drafts.find((d) => d.sport === "tennis")!;
    expect(tennis.matchId).toBe("t1");
    expect(tennis.selectionKey).toBe("total_over");
    expect(tennis.line).toBe(21.5);
  });

  it("summarizes wins, losses, pushes and flat-stake ROI", () => {
    const base = { oddsDecimal: 2.0 } as OverviewPick;
    const summary = summarizeOverviewPicks([
      { ...base, pickId: "1", settledAt: "2026-12-21T00:00:00Z", outcome: 1 },
      { ...base, pickId: "2", settledAt: "2026-12-21T00:00:00Z", outcome: 0 },
      { ...base, pickId: "3", settledAt: "2026-12-21T00:00:00Z", outcome: 0.5 },
      { ...base, pickId: "4", settledAt: null, outcome: null },
    ] as OverviewPick[]);
    expect(summary.total).toBe(4);
    expect(summary.won).toBe(1);
    expect(summary.lost).toBe(1);
    expect(summary.pushed).toBe(1);
    expect(summary.pending).toBe(1);
    expect(summary.hitRate).toBe(0.5);
    expect(summary.staked).toBe(3);
    expect(summary.roi).toBeCloseTo(0, 6);
  });
});
