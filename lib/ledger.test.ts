import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyResults,
  basketballLedgerRows,
  evaluateRows,
  footballLedgerRows,
  footballLine,
  gradePrediction,
  isTrackedVerdict,
  settleLine,
  settleOverUnder,
  stakeReturn,
  summarizeLedger,
  summarizeMetrics,
  type MatchResult,
  type Prediction,
} from "./ledger";
import { listPredictions, pendingPredictions, recordPredictions, resetMemoryLedger, markSettled, type D1Like } from "./ledger-store";

const future = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();

function sel(key: string, prob: number, verdict: string, extra: Record<string, unknown> = {}) {
  return { key, group: key.split("_")[0], label: key, prob, hist: null, verdict, odds: null, american: null, implied: null, edge: null, ev: null, ...extra };
}

function footballBoard() {
  const markets = [
    sel("home", 0.62, "green", { odds: 1.9, implied: 0.526 }),
    sel("draw", 0.22, "neutral"),
    sel("over25", 0.58, "lean", { odds: 1.95, implied: 0.513 }),
    sel("cs_1_0", 0.04, "avoid"),
    sel("hcap_home_-0.5", 0.62, "trap"),
  ];
  const fx = {
    id: "evt1", league: "eng.1", kickoff: future, home: { name: "Arsenal" }, away: { name: "Chelsea" },
    markets, topPicks: [markets[0]], marketGap: markets[2], odds: { provider: "ESPN BET" },
  };
  return { fetchedAt: new Date().toISOString(), ratingsThrough: "2026-12-17", fixtures: [fx] } as any;
}

function basketballBoard() {
  const markets = [sel("ml_home", 0.67, "green"), sel("spread_home", 0.55, "lean"), sel("total_over", 0.5, "neutral")];
  const game = {
    id: "nba1", kickoff: future, league: "nba",
    home: { abbr: "LAL", name: "Lakers" }, away: { abbr: "BOS", name: "Celtics" },
    markets, topPicks: [markets[0]], marketGap: null, odds: { spreadHomeLine: -3.5, totalLine: 224.5, provider: "ESPN BET" },
  };
  const pick = (stat: string, side: "over" | "under", line: number, verdict: string, kind: string) => ({
    key: `${stat}:${line}:${side}:${kind}`, stat, statLabel: stat.toUpperCase(), line, side, prob: 0.68, verdict, kind,
  });
  const recommended = [pick("pts", "over", 24.5, "green", "recommended"), pick("tpm", "under", 3.5, "lean", "recommended")];
  const allProps = [...recommended, pick("pts", "over", 27.5, "green", "milestone"), pick("reb", "over", 9.5, "neutral", "alt")];
  const player = { id: "p1", name: "LeBron James", team: "LAL", gameId: "nba1", recommended, allProps };
  return { fetchedAt: new Date().toISOString(), ratingsThrough: "2026-12-17", games: [game], players: [player] } as any;
}

describe("ledger recording", () => {
  beforeEach(() => resetMemoryLedger());

  it("records only actionable football predictions (picks, gap, green/lean/trap)", async () => {
    const rows = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    expect(rows.map((r) => r.selectionKey).sort()).toEqual(["hcap_home_-0.5", "home", "over25"]);
    expect(footballLine("over25")).toBe(2.5);
    expect(footballLine("hcap_home_-0.5")).toBe(-0.5);
    expect(footballLine("home")).toBeNull();
    const home = rows.find((r) => r.selectionKey === "home")!;
    expect(home.oddsDecimal).toBe(1.9);
    expect(home.oddsProvider).toBe("ESPN BET");
    expect(home.modelVersion).toBe("football-poisson-elo-v1@2026-12-18");
    expect(home.ruleVersion).toBe("verdict-rules-v1");
  });

  it("records basketball team picks and recommended + green alt props with their lines", async () => {
    const rows = await basketballLedgerRows(basketballBoard(), "2026-12-18T00:00:00Z");
    const keys = rows.map((r) => r.selectionKey).sort();
    expect(keys).toEqual(["ml_home", "player:p1:pts:over:24.5", "player:p1:pts:over:27.5", "player:p1:tpm:under:3.5", "spread_home"]);
    const spread = rows.find((r) => r.selectionKey === "spread_home")!;
    expect(spread.line).toBe(-3.5);
    const prop = rows.find((r) => r.selectionKey === "player:p1:pts:over:24.5")!;
    expect(prop).toMatchObject({ playerId: "p1", stat: "pts", side: "over", line: 24.5, homeTeam: "Lakers", awayTeam: "Celtics" });
  });

  it("dedupes identical predictions and never inserts a match that already kicked off", async () => {
    const rows = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    const db: D1Like | null = null;
    expect(await recordPredictions(db, rows)).toBe(3);
    expect(await recordPredictions(db, rows)).toBe(0);
    const past = footballBoard();
    past.fixtures[0].kickoff = "2020-01-01T12:00:00Z";
    const pastRows = await footballLedgerRows(past, "2026-12-18T17:24:12Z");
    expect(await recordPredictions(db, pastRows)).toBe(0);
    const stored = await listPredictions(db);
    expect(stored).toHaveLength(3);
    expect(stored.every((p) => p.settledAt === null && p.outcome === null)).toBe(true);
  });

  it("treats a changed probability or price as a new prediction row", async () => {
    const first = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    const changed = footballBoard();
    changed.fixtures[0].markets[0] = sel("home", 0.64, "green", { odds: 1.9, implied: 0.526 });
    changed.fixtures[0].topPicks = [changed.fixtures[0].markets[0]];
    const second = await footballLedgerRows(changed, "2026-12-18T17:24:12Z");
    expect(second.find((r) => r.selectionKey === "home")!.fingerprint).not.toBe(first.find((r) => r.selectionKey === "home")!.fingerprint);
  });
});

describe("ledger grading", () => {
  const match = (sport: "football" | "basketball", homeScore: number, awayScore: number, extra: Partial<MatchResult> = {}): MatchResult =>
    ({ sport, matchId: "m1", homeScore, awayScore, ...extra });
  const row = (sport: "football" | "basketball", selectionKey: string, extra: Partial<Prediction> = {}) =>
    ({ sport, selectionKey, line: null, playerId: null, stat: null, side: null, ...extra }) as Pick<Prediction, "sport" | "selectionKey" | "line" | "playerId" | "stat" | "side">;

  it("grades football markets from the final score and half-time score", () => {
    expect(gradePrediction(row("football", "home"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "draw"), match("football", 2, 1))!.outcome).toBe(0);
    expect(gradePrediction(row("football", "away"), match("football", 0, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "over25"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "under25"), match("football", 1, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "btts"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "btts_no"), match("football", 2, 0))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "dc_12"), match("football", 1, 1))!.outcome).toBe(0);
    expect(gradePrediction(row("football", "dnb_home"), match("football", 0, 0))!.outcome).toBe(0.5);
    expect(gradePrediction(row("football", "hcap_home_-1.5"), match("football", 2, 1))!.outcome).toBe(0);
    expect(gradePrediction(row("football", "hcap_away_+0.5"), match("football", 1, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "home_over15"), match("football", 2, 0))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "home_cs"), match("football", 2, 0))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "home_win_to_nil"), match("football", 2, 0))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "odd"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "margin_home_1"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "cs_2_1"), match("football", 2, 1))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "ht_home"), match("football", 2, 1, { homeHtScore: 1, awayHtScore: 0 }))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "htft_H_A"), match("football", 1, 2, { homeHtScore: 1, awayHtScore: 0 }))!.outcome).toBe(1);
    expect(gradePrediction(row("football", "ht_home"), match("football", 2, 1))).toBeNull();
  });

  it("grades basketball team markets and player props", () => {
    expect(gradePrediction(row("basketball", "ml_home"), match("basketball", 110, 100))!.outcome).toBe(1);
    expect(gradePrediction(row("basketball", "spread_home", { line: -3.5 }), match("basketball", 110, 108))!.outcome).toBe(0);
    expect(gradePrediction(row("basketball", "spread_home", { line: -3 }), match("basketball", 110, 107))!.outcome).toBe(0.5);
    expect(gradePrediction(row("basketball", "total_over", { line: 220.5 }), match("basketball", 110, 111))!.outcome).toBe(1);
    const players = { p1: { pts: 26, reb: 8, ast: 6, tpm: 2 } };
    const m = match("basketball", 110, 100, { players });
    expect(gradePrediction(row("basketball", "player:p1:pts:over:24.5", { playerId: "p1", stat: "pts", side: "over", line: 24.5 }), m)!.outcome).toBe(1);
    expect(gradePrediction(row("basketball", "player:p1:pra:over:39.5", { playerId: "p1", stat: "pra", side: "over", line: 39.5 }), m)!.outcome).toBe(1);
    expect(gradePrediction(row("basketball", "player:p1:tpm:over:2.5", { playerId: "p1", stat: "tpm", side: "over", line: 2.5 }), m)!.outcome).toBe(0);
    expect(gradePrediction(row("basketball", "player:p1:reb:under:8", { playerId: "p1", stat: "reb", side: "under", line: 8 }), m)!.outcome).toBe(0.5);
    expect(gradePrediction(row("basketball", "player:p2:pts:over:10.5", { playerId: "p2", stat: "pts", side: "over", line: 10.5 }), m)).toBeNull();
  });

  it("settles once: a settled row is never re-graded or overwritten", async () => {
    const rows = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    await recordPredictions(null, rows);
    const before = await pendingPredictions(null, new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString());
    expect(before).toHaveLength(3);
    const results = new Map<string, MatchResult>([["football:evt1", match("football", 2, 1)]]);
    const updated = applyResults(before, results, "2026-12-21T00:00:00Z", "espn");
    expect(await markSettled(null, updated)).toBe(3);
    expect(await markSettled(null, updated)).toBe(0);
    const after = await listPredictions(null);
    const home = after.find((p) => p.selectionKey === "home")!;
    expect(home).toMatchObject({ outcome: 1, settledAt: "2026-12-21T00:00:00Z", settlementSource: "espn" });
    expect(after.find((p) => p.selectionKey === "over25")!.outcome).toBe(1);
    expect(after.find((p) => p.selectionKey === "hcap_home_-0.5")!.outcome).toBe(1);
    // A second settlement pass with a different score cannot touch settled rows.
    const again = await pendingPredictions(null, new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString());
    expect(again).toHaveLength(0);
    expect(applyResults(after, new Map([["football:evt1", match("football", 0, 5)]]), "later", "espn")).toHaveLength(0);
  });
});

describe("ledger evaluation", () => {
  it("computes hit rate, mean probability, Brier, log loss, ECE and ROI", () => {
    const rows = [
      { rawProb: 0.8, outcome: 1, oddsDecimal: 1.5, calibratedProb: null },
      { rawProb: 0.6, outcome: 0, oddsDecimal: 2.0, calibratedProb: null },
      { rawProb: 0.5, outcome: 0.5, oddsDecimal: null, calibratedProb: null },
    ];
    const s = evaluateRows(rows);
    expect(s.n).toBe(2);
    expect(s.hitRate).toBe(0.5);
    expect(s.meanProb).toBeCloseTo(0.7, 6);
    expect(s.brier).toBeCloseTo((0.04 + 0.36) / 2, 6);
    expect(s.stake).toBe(2);
    expect(s.roi).toBeCloseTo((1.5 + 0) / 2 - 1, 6);
    expect(s.ece).toBeGreaterThan(0);
  });

  it("summarizes totals, pending rows and per-sport verdict slices", () => {
    const base = { oddsDecimal: null, calibratedProb: null } as any;
    const rows = [
      { ...base, sport: "football", verdict: "green", rawProb: 0.6, outcome: 1, predictedAt: "2026-12-19T10:00:00Z" },
      { ...base, sport: "football", verdict: "green", rawProb: 0.6, outcome: null, predictedAt: "2026-12-19T11:00:00Z" },
      { ...base, sport: "basketball", verdict: "lean", rawProb: 0.55, outcome: 0, predictedAt: "2026-12-19T09:00:00Z" },
    ] as any;
    const s = summarizeLedger(rows);
    expect(s.total).toBe(3);
    expect(s.settled).toBe(2);
    expect(s.pending).toBe(1);
    expect(s.bySportVerdict["football:green"].hitRate).toBe(1);
    expect(s.bySportVerdict["football:green"].n).toBe(1);
    expect(s.bySportVerdict["football:green"].total).toBe(2);
    expect(s.bySportVerdict["basketball:lean"].hitRate).toBe(0);
    expect(s.firstPredictedAt).toBe("2026-12-19T09:00:00Z");
  });
});

describe("settlement parser", () => {
  it("settles due rows from ESPN results through the store", async () => {
    vi.resetModules();
    const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
    const pastIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    const ymd = `${pastIso.slice(0, 10).replace(/-/g, "")}`;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes(`soccer/eng.1/scoreboard?dates=${ymd}`)) {
        return {
          ok: true,
          json: async () => ({
            events: [{
              id: "evt1",
              status: { type: { state: "post" } },
              competitions: [{
                competitors: [
                  { homeAway: "home", score: "2", linescores: [{ value: 1 }] },
                  { homeAway: "away", score: "1", linescores: [{ value: 0 }] },
                ],
              }],
            }],
          }),
        } as any;
      }
      return { ok: true, json: async () => ({ events: [] }) } as any;
    });
    resetMemoryLedger();
    const rows = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    // Place the match before now so it is due for settlement.
    const pendingRows = rows.map((r) => ({ ...r, matchDate: pastIso, predictionId: `pred_${r.fingerprint.slice(0, 8)}` })) as any[];
    for (const r of pendingRows) {
      const dx = {
        ...r, settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
      };
      // memory store skips already-started matches, so seed through a tiny direct path:
      (globalThis as any).__greenlightLedgerMemory.rows.set(dx.fingerprint, dx);
    }
    const { settleDuePredictions } = await import("./ledger-settle");
    const report = await settleDuePredictions(null);
    expect(report.settled).toBe(3);
    const stored = await listPredictions(null);
    expect(stored.find((p) => p.selectionKey === "home")!.outcome).toBe(1);
    expect(stored.find((p) => p.selectionKey === "home")!.settlementDetail).toBe("2-1");
    expect(stored.find((p) => p.selectionKey === "over25")!.outcome).toBe(1);
    expect(stored.find((p) => p.selectionKey === "hcap_home_-0.5")!.outcome).toBe(1);
    vi.unstubAllGlobals();
    void futureIso;
  });

  it("captures football closing odds for the closing total line, not only 2.5", async () => {
    vi.resetModules();
    const pastIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    const ymd = pastIso.slice(0, 10).replace(/-/g, "");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes(`soccer/eng.1/scoreboard?dates=${ymd}`)) {
        return {
          ok: true,
          json: async () => ({
            events: [{
              id: "evt1",
              status: { type: { state: "post" } },
              competitions: [{
                competitors: [
                  { homeAway: "home", score: "2" },
                  { homeAway: "away", score: "2" },
                ],
                odds: [{
                  provider: { name: "ESPN BET" },
                  total: {
                    over: { close: { line: "o3.5", odds: "-110" } },
                    under: { close: { line: "o3.5", odds: "-110" } },
                  },
                }],
              }],
            }],
          }),
        } as any;
      }
      return { ok: true, json: async () => ({ events: [] }) } as any;
    });
    resetMemoryLedger();
    const board = footballBoard();
    board.fixtures[0].markets.push(sel("over35", 0.55, "lean", { odds: 2.1, implied: 0.476 }));
    const rows = await footballLedgerRows(board, "2026-12-18T17:24:12Z");
    const pendingRows = rows.map((r) => ({ ...r, matchDate: pastIso, predictionId: `pred_${r.fingerprint.slice(0, 8)}` })) as any[];
    for (const r of pendingRows) {
      const dx = {
        ...r, settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
      };
      (globalThis as any).__greenlightLedgerMemory.rows.set(dx.fingerprint, dx);
    }
    const { settleDuePredictions } = await import("./ledger-settle");
    const report = await settleDuePredictions(null);
    expect(report.settled).toBe(4);
    const stored = await listPredictions(null);
    const over35 = stored.find((p) => p.selectionKey === "over35")!;
    const expected = 1 + 100 / 110;
    expect(over35.outcome).toBe(1);
    expect(over35.closingOddsDecimal).toBeCloseTo(expected, 9);
    expect(over35.closingOddsImplied).toBeCloseTo(1 / expected, 9);
    expect(stored.find((p) => p.selectionKey === "over25")!.closingOddsDecimal).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("fractional outcomes and quarter lines", () => {
  const match = (extra: Partial<MatchResult> = {}): MatchResult => ({
    sport: "football", matchId: "m1", homeScore: 1, awayScore: 1, ...extra,
  });

  it("settles half and whole lines to win, push or loss", () => {
    expect(settleLine(1, -0.5)).toBe(1);
    expect(settleLine(0, -0.5)).toBe(0);
    expect(settleLine(0, 0)).toBe(0.5);
    expect(settleLine(-1, 1)).toBe(0.5);
    expect(settleOverUnder(2, 2.5, "over")).toBe(0);
    expect(settleOverUnder(2, 2.5, "under")).toBe(1);
    expect(settleOverUnder(2, 2, "over")).toBe(0.5);
  });

  it("settles quarter lines to half wins and half losses", () => {
    // home -0.75: half at -0.5 (won by 1) and half at -1 (pushed) = half win.
    expect(settleLine(1, -0.75)).toBe(0.75);
    expect(settleLine(2, -0.75)).toBe(1);
    expect(settleLine(0, -0.75)).toBe(0);
    // home -0.25 on a draw: half at 0 (push) and half at -0.5 (lost) = half loss.
    expect(settleLine(0, -0.25)).toBe(0.25);
    // home +0.25 on a draw: half at 0 (push) and half at +0.5 (won) = half win.
    expect(settleLine(0, 0.25)).toBe(0.75);
    // over 2.25 with 2 goals: half at 2 (push) and half at 2.5 (lost) = half loss.
    expect(settleOverUnder(2, 2.25, "over")).toBe(0.25);
    // over 2.75 with 3 goals: half at 2.5 (won) and half at 3 (push) = half win.
    expect(settleOverUnder(3, 2.75, "over")).toBe(0.75);
  });

  it("grades quarter handicaps and totals through gradePrediction", () => {
    const hcap = gradePrediction({ sport: "football", selectionKey: "hcap_home_-0.75", line: -0.75, playerId: null, stat: null, side: null }, match({ homeScore: 1, awayScore: 0 }));
    expect(hcap?.outcome).toBe(0.75);
    expect(hcap?.detail).toContain("home -0.75");
    const total = gradePrediction({ sport: "basketball", selectionKey: "total_over", line: 2.25, playerId: null, stat: null, side: null }, { sport: "basketball", matchId: "b1", homeScore: 1, awayScore: 1 });
    expect(total?.outcome).toBe(0.25);
    const prop = gradePrediction(
      { sport: "basketball", selectionKey: "pts:24.75:over:alt", line: 24.75, playerId: "p1", stat: "pts", side: "over" },
      { sport: "basketball", matchId: "b1", homeScore: 100, awayScore: 99, players: { p1: { pts: 25, reb: 0, ast: 0, tpm: 0 } } },
    );
    expect(prop?.outcome).toBe(0.75);
  });

  it("reports pushes and scores half wins / half losses in the metrics", () => {
    const rows = [
      { rawProb: 0.5, outcome: 1, oddsDecimal: 2.0, calibratedProb: null },
      { rawProb: 0.5, outcome: 0.75, oddsDecimal: 2.0, calibratedProb: null },
      { rawProb: 0.5, outcome: 0.25, oddsDecimal: 2.0, calibratedProb: null },
      { rawProb: 0.5, outcome: 0, oddsDecimal: 2.0, calibratedProb: null },
      { rawProb: 0.5, outcome: 0.5, oddsDecimal: 2.0, calibratedProb: null },
    ];
    const s = evaluateRows(rows);
    expect(s.pushes).toBe(1);
    expect(s.n).toBe(4);
    expect(s.halfWins).toBe(1);
    expect(s.halfLosses).toBe(1);
    expect(s.hits).toBeCloseTo(2.0, 9);
    expect(s.hitRate).toBeCloseTo(0.5, 9);
    // Returns at odds 2.0: win 2, half win 1.5, half loss 0.5, loss 0 -> 4 / 4 = break even.
    expect(s.stake).toBe(4);
    expect(s.returned).toBeCloseTo(4, 9);
    expect(s.roi).toBeCloseTo(0, 9);
    expect(stakeReturn(0.75, 3)).toBeCloseTo(2, 9);
    expect(stakeReturn(0.25, 3)).toBeCloseTo(0.5, 9);
  });

  it("counts a push in the ledger summary instead of leaving it unaccounted", () => {
    const base = { oddsDecimal: null, calibratedProb: null } as any;
    const rows = [
      { ...base, sport: "football", verdict: "green", rawProb: 0.5, outcome: 0.5, predictedAt: "2026-12-19T10:00:00Z" },
      { ...base, sport: "football", verdict: "green", rawProb: 0.6, outcome: 0.75, predictedAt: "2026-12-19T10:00:00Z" },
      { ...base, sport: "football", verdict: "green", rawProb: 0.6, outcome: null, predictedAt: "2026-12-19T10:00:00Z" },
    ] as any;
    const s = summarizeLedger(rows);
    expect(s.total).toBe(3);
    expect(s.settled).toBe(1);
    expect(s.pushes).toBe(1);
    expect(s.pending).toBe(1);
    expect(s.settled + s.pushes + s.pending).toBe(s.total);
    expect(s.metrics.overall.halfWins).toBe(1);
  });
});

describe("metrics foundation", () => {
  it("slices metrics by sport, market, confidence and model version, and computes CLV where closing odds exist", () => {
    const base = { calibratedProb: null, oddsDecimal: null, closingOddsDecimal: null, closingOddsImplied: null } as any;
    const rows = [
      { ...base, sport: "football", marketGroup: "result", verdict: "green", modelVersion: "football-poisson-elo-v1@2026-12-18", rawProb: 0.6, outcome: 1, oddsDecimal: 2.0, closingOddsImplied: 0.55 },
      { ...base, sport: "football", marketGroup: "result", verdict: "green", modelVersion: "football-poisson-elo-v1@2026-12-18", rawProb: 0.4, outcome: 0, oddsDecimal: 3.0, closingOddsImplied: 0.3 },
      { ...base, sport: "football", marketGroup: "totals", verdict: "lean", modelVersion: "football-poisson-elo-v1@2026-12-19", rawProb: 0.55, outcome: 1 },
      { ...base, sport: "basketball", marketGroup: "prop", verdict: "lean", modelVersion: "basketball-ratings-v2@2026-12-18", rawProb: 0.68, outcome: 0 },
      { ...base, sport: "basketball", marketGroup: "prop", verdict: "lean", modelVersion: "basketball-ratings-v2@2026-12-18", rawProb: 0.68, outcome: null },
    ] as any;
    const m = summarizeMetrics(rows);
    expect(m.bySport.football.n).toBe(3);
    expect(m.bySport.football.total).toBe(3);
    expect(m.bySport.basketball.n).toBe(1);
    expect(m.bySport.basketball.pending).toBe(1);
    expect(m.byMarket.result.n).toBe(2);
    expect(m.byMarket.prop.n).toBe(1);
    expect(m.byConfidence.green.n).toBe(2);
    expect(m.byConfidence.lean.n).toBe(2);
    expect(m.byModelVersion["football-poisson-elo-v1@2026-12-18"].n).toBe(2);
    expect(m.byModelVersion["football-poisson-elo-v1@2026-12-19"].n).toBe(1);
    expect(m.bySportMarket["football:result"].brier).toBeCloseTo((0.16 + 0.16) / 2, 9);
    // Football only: ROI exists where odds exist, props have no odds so ROI is null.
    expect(m.byMarket.result.roi).not.toBeNull();
    expect(m.byMarket.totals.roi).toBeNull();
    expect(m.byMarket.prop.meanClv).toBeNull();
    // CLV on the result rows: (0.55 - 1/2) and (0.30 - 1/3) -> mean 0.00833...
    expect(m.byMarket.result.closingN).toBe(2);
    expect(m.byMarket.result.meanClv).toBeCloseTo((0.05 + (0.3 - 1 / 3)) / 2, 9);
    // Calibration bins: predicted vs observed probability for the 40-50% and 60-70% buckets.
    expect(m.overall.calibration.length).toBeGreaterThan(0);
    const bin60 = m.overall.calibration.find((b) => b.bin === "60-70%");
    expect(bin60?.n).toBe(2);
    expect(bin60?.observed).toBeCloseTo(0.5, 9);
  });

  it("uses one tracked-verdict policy for both sports", () => {
    expect(isTrackedVerdict("green")).toBe(true);
    expect(isTrackedVerdict("lean")).toBe(true);
    expect(isTrackedVerdict("trap")).toBe(true);
    expect(isTrackedVerdict("neutral")).toBe(false);
    expect(isTrackedVerdict("avoid")).toBe(false);
  });
});
