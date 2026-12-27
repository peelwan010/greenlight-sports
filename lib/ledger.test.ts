import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyResults,
  basketballLedgerRows,
  evaluateRows,
  footballLedgerRows,
  footballLine,
  gradePrediction,
  reliabilityFromRows,
  isTrackedVerdict,
  sportsBoardLedgerRows,
  settleLine,
  settleOverUnder,
  stakeReturn,
  summarizeLedger,
  summarizeMetrics,
  type MatchResult,
  type Prediction,
} from "./ledger";
import { listPredictions, pendingPredictions, recordPredictions, resetMemoryLedger, markSettled, type D1Like } from "./ledger-store";
import { anyEspnStale, espnJson, istDateString, resetEspnResilience, utcDateString } from "./espn";
import {
  archiveFootballBoard,
  dayDates,
  footballArchiveRows,
  footballFixtureTips,
  getArchivedDayBoard,
  istDayOf,
  queryArchivedRowsByRange,
  rowToFixture,
  shiftDay,
  sportsDayOf,
} from "./day-archive";
import { classifyMatch, splitDashboardWindow } from "./tab-window";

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
    sel("hcap_home_-0.5", 0.62, "trap", { odds: 1.9, implied: 0.526, marketVerified: true }),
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
  const pick = (stat: string, side: "over" | "under", line: number, verdict: string, kind: string, extra: Record<string, unknown> = {}) => ({
    key: `${stat}:${line}:${side}:${kind}`, stat, statLabel: stat.toUpperCase(), line, side, prob: 0.68, verdict, kind, ...extra,
  });
  const quote = { marketVerified: true, lineSource: "bookmaker", decimalOdds: 1.91, bookmaker: "DraftKings", noVigProb: 0.55 };
  const recommended = [
    pick("pts", "over", 24.5, "green", "recommended", { ...quote, isMainLine: true }),
    pick("tpm", "under", 3.5, "lean", "recommended", { ...quote, decimalOdds: 2.05, bookmaker: "FanDuel", noVigProb: 0.52, isMainLine: true }),
    pick("reb", "over", 9.5, "neutral", "recommended", { ...quote, decimalOdds: 1.87, bookmaker: "DraftKings", noVigProb: 0.51, isMainLine: true }),
  ];
  const allProps = [...recommended, pick("pts", "over", 27.5, "green", "milestone", { ...quote, isMainLine: false }), pick("ast", "over", 7.5, "green", "alt", { ...quote, isMainLine: false })];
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

  it("records one verified main real line per player/stat including skips, never alternate lines", async () => {
    const rows = await basketballLedgerRows(basketballBoard(), "2026-12-18T00:00:00Z");
    const keys = rows.map((r) => r.selectionKey).sort();
    expect(keys).toEqual([
      "ml_home", "player:p1:pts:over:24.5", "player:p1:reb:over:9.5", "player:p1:tpm:under:3.5", "spread_home",
    ]);
    const spread = rows.find((r) => r.selectionKey === "spread_home")!;
    expect(spread.line).toBe(-3.5);
    const prop = rows.find((r) => r.selectionKey === "player:p1:pts:over:24.5")!;
    expect(prop).toMatchObject({
      playerId: "p1", stat: "pts", side: "over", line: 24.5, homeTeam: "Lakers", awayTeam: "Celtics",
      oddsDecimal: 1.91, oddsProvider: "DraftKings", marketNoVigProb: 0.55,
      rawProb: 0.68, verdict: "green",
    });
    const skipped = rows.find((r) => r.selectionKey === "player:p1:reb:over:9.5")!;
    expect(skipped).toMatchObject({ verdict: "neutral", rawProb: 0.68, oddsDecimal: 1.87 });
    expect(keys.some((key) => key.endsWith(":27.5") || key.endsWith(":7.5"))).toBe(false);
  });

  it("never records model-only player-prop thresholds as picks", async () => {
    const board = basketballBoard();
    for (const pick of [...board.players[0].recommended, ...board.players[0].allProps]) {
      delete pick.marketVerified;
      delete pick.lineSource;
      delete pick.decimalOdds;
      delete pick.bookmaker;
    }
    const rows = await basketballLedgerRows(board, "2026-12-18T00:00:00Z");
    expect(rows.map((r) => r.selectionKey).sort()).toEqual(["ml_home", "spread_home"]);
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

  it("treats odds moves and sub-10-point probability moves as the same prediction row, and verdict or 10-point moves as new", async () => {
    const first = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    const firstHome = first.find((r) => r.selectionKey === "home")!;
    const tiny = footballBoard();
    tiny.fixtures[0].markets[0] = sel("home", 0.64, "green", { odds: 2.1, implied: 0.476 });
    tiny.fixtures[0].topPicks = [tiny.fixtures[0].markets[0]];
    const second = await footballLedgerRows(tiny, "2026-12-18T17:27:12Z");
    expect(second.find((r) => r.selectionKey === "home")!.fingerprint).toBe(firstHome.fingerprint);
    const moderate = footballBoard();
    moderate.fixtures[0].markets[0] = sel("home", 0.66, "green", { odds: 1.9, implied: 0.526 });
    moderate.fixtures[0].topPicks = [moderate.fixtures[0].markets[0]];
    const moderateRows = await footballLedgerRows(moderate, "2026-12-18T17:29:12Z");
    expect(moderateRows.find((r) => r.selectionKey === "home")!.fingerprint).toBe(firstHome.fingerprint);
    const material = footballBoard();
    material.fixtures[0].markets[0] = sel("home", 0.73, "green", { odds: 1.9, implied: 0.526 });
    material.fixtures[0].topPicks = [material.fixtures[0].markets[0]];
    const third = await footballLedgerRows(material, "2026-12-18T17:30:12Z");
    expect(third.find((r) => r.selectionKey === "home")!.fingerprint).not.toBe(firstHome.fingerprint);
    const verdict = footballBoard();
    verdict.fixtures[0].markets[0] = sel("home", 0.62, "lean", { odds: 1.9, implied: 0.526 });
    verdict.fixtures[0].topPicks = [verdict.fixtures[0].markets[0]];
    const fourth = await footballLedgerRows(verdict, "2026-12-18T17:33:12Z");
    expect(fourth.find((r) => r.selectionKey === "home")!.fingerprint).not.toBe(firstHome.fingerprint);
  });

  it("rebuilding twice with tiny changes writes nothing, caps revisions, and still records a material change", async () => {
    const db = fakePredictionDb();
    const firstRows = await footballLedgerRows(footballBoard(), "2026-12-18T17:24:12Z");
    expect(await recordPredictions(db, firstRows)).toBe(3);
    expect(db.inserts).toBe(3);
    expect(db.rowsWritten).toBe(18);

    // A 1.5-point move plus an odds move: the latest stored row blocks it before any INSERT batch is sent.
    const tiny = footballBoard();
    tiny.fixtures[0].markets[0] = sel("home", 0.605, "green", { odds: 2.15, implied: 0.465 });
    tiny.fixtures[0].topPicks = [tiny.fixtures[0].markets[0]];
    const tinyRows = await footballLedgerRows(tiny, "2026-12-18T17:27:12Z");
    expect(await recordPredictions(db, tinyRows)).toBe(0);

    // Replaying the same tiny board again also writes nothing.
    const tinyRowsAgain = await footballLedgerRows(tiny, "2026-12-18T17:30:12Z");
    expect(await recordPredictions(db, tinyRowsAgain)).toBe(0);
    expect(db.inserts).toBe(3);
    expect(db.batches).toBe(1);

    // A 4-point move is below the 10-point threshold, so it writes nothing either.
    const moderate = footballBoard();
    moderate.fixtures[0].markets[0] = sel("home", 0.66, "green", { odds: 1.9, implied: 0.526 });
    moderate.fixtures[0].topPicks = [moderate.fixtures[0].markets[0]];
    expect(await recordPredictions(db, await footballLedgerRows(moderate, "2026-12-18T17:32:12Z"))).toBe(0);

    // Material change (11 points) inserts one revision.
    const material = footballBoard();
    material.fixtures[0].markets[0] = sel("home", 0.73, "green", { odds: 1.9, implied: 0.526 });
    material.fixtures[0].topPicks = [material.fixtures[0].markets[0]];
    expect(await recordPredictions(db, await footballLedgerRows(material, "2026-12-18T17:33:12Z"))).toBe(1);
    expect(db.inserts).toBe(4);
    // Daily cap: original + 2 revisions per selection per day.
    const big = footballBoard();
    big.fixtures[0].markets[0] = sel("home", 0.84, "green", { odds: 1.8, implied: 0.556 });
    big.fixtures[0].topPicks = [big.fixtures[0].markets[0]];
    expect(await recordPredictions(db, await footballLedgerRows(big, "2026-12-18T17:36:12Z"))).toBe(1);
    const bigger = footballBoard();
    bigger.fixtures[0].markets[0] = sel("home", 0.95, "green", { odds: 1.7, implied: 0.588 });
    bigger.fixtures[0].topPicks = [bigger.fixtures[0].markets[0]];
    expect(await recordPredictions(db, await footballLedgerRows(bigger, "2026-12-18T17:39:12Z"))).toBe(0);
    expect(db.inserts).toBe(5);
  });

  function fakePredictionDb() {
    type Stored = Record<string, any>;
    const stored: Stored[] = [];
    const state = {
      inserts: 0,
      batches: 0,
      rowsWritten: 0,
      quota: { used: 0 },
    };
    const toStored = (args: any[]): Stored => ({
      prediction_id: args[0], fingerprint: args[1], predicted_at: args[2], sport: args[3], league: args[4],
      match_id: args[5], match_date: args[6], home_team: args[7], away_team: args[8], market_group: args[9],
      selection_key: args[10], selection_label: args[11], line: args[12] ?? null, player_id: args[13] ?? null,
      stat: args[14] ?? null, side: args[15] ?? null, verdict: args[16], raw_prob: args[17],
      model_version: args[19], rule_version: args[20],
    });
    const stmt = (sql: string, args: any[] = []) => ({
      _sql: sql,
      _args: args,
      bind(...next: any[]) { return stmt(sql, next); },
      async first() {
        if (/SELECT COALESCE\(MAX\(live_used\)/.test(sql)) return { peak: 0 };
        return null;
      },
      async all() {
        if (/INSERT INTO provider_quota/.test(sql)) {
          state.quota.used += Number(args[2] ?? 0);
          return { results: [{ used: state.quota.used, regular_used: 0, live_used: 0 }], success: true, meta: { changes: 1, rows_written: 1 } };
        }
        if (/SELECT fingerprint FROM predictions/.test(sql)) {
          const wanted = new Set(args);
          return { results: stored.filter((r) => wanted.has(r.fingerprint)).map((r) => ({ fingerprint: r.fingerprint })), success: true, meta: { changes: 0 } };
        }
        if (/SELECT sport, match_id, selection_key/.test(sql)) {
          const start = String(args[0]);
          const end = String(args[1]);
          const ids = new Set(args.slice(2).map(String));
          return {
            results: stored.filter((r) => r.predicted_at >= start && r.predicted_at < end && ids.has(String(r.match_id))),
            success: true,
            meta: { changes: 0 },
          };
        }
        return { results: [], success: true, meta: { changes: 0 } };
      },
      async run() {
        if (/UPDATE provider_quota/.test(sql)) {
          state.quota.used = Math.max(0, state.quota.used + Number(args[0] ?? 0));
          return { success: true, meta: { changes: 1, rows_written: 1 } };
        }
        return { success: true, meta: { changes: 0, rows_written: 0 } };
      },
    });
    return {
      get inserts() { return state.inserts; },
      get batches() { return state.batches; },
      get rowsWritten() { return state.rowsWritten; },
      prepare(sql: string) { return stmt(sql); },
      async batch(stmts: ReturnType<typeof stmt>[]) {
        state.batches += 1;
        const out = [];
        for (const s of stmts) {
          if (/INSERT OR IGNORE INTO predictions/.test(s._sql)) {
            const fp = s._args[1];
            if (stored.some((r) => r.fingerprint === fp)) {
              out.push({ success: true, meta: { changes: 0, rows_written: 0 } });
              continue;
            }
            stored.push(toStored(s._args));
            state.inserts += 1;
            state.rowsWritten += 6;
            out.push({ success: true, meta: { changes: 1, rows_written: 6 } });
            continue;
          }
          out.push({ success: true, meta: { changes: 0, rows_written: 0 } });
        }
        return out;
      },
    } as unknown as D1Like & { inserts: number; batches: number; rowsWritten: number };
  }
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
    // Frozen board players use NBA.com ids while ESPN box scores use ESPN ids: fall back to the name in the label.
    const byName = match("basketball", 110, 100, { players: { "name:nikola jokic": { pts: 26, reb: 8, ast: 6, tpm: 2 } } });
    expect(
      gradePrediction(
        row("basketball", "player:nba-203999:pts:over:24.5", {
          playerId: "nba-203999",
          stat: "pts",
          side: "over",
          line: 24.5,
          selectionLabel: "Nikola Jokić over 24.5 Points",
        }),
        byName,
      )!.outcome,
    ).toBe(1);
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

  it("voids dead props after grace so the oldest-first queue keeps moving", async () => {
    vi.resetModules();
    const pastIso = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
    const ymd = pastIso.slice(0, 10).replace(/-/g, "");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes(`basketball/nba/scoreboard?dates=${ymd}`)) {
        return {
          ok: true,
          json: async () => ({
            events: Array.from({ length: 26 }, (_, i) => ({
              id: `game${i + 1}`,
              status: { type: { state: "post" } },
              competitions: [{
                competitors: [
                  { homeAway: "home", score: "110" },
                  { homeAway: "away", score: "100" },
                ],
              }],
            })),
          }),
          text: async () => "",
        } as any;
      }
      return { ok: true, json: async () => ({}), text: async () => "" } as any;
    });
    resetMemoryLedger();
    const nowIso = new Date().toISOString();
    for (let i = 1; i <= 26; i++) {
      const matchId = `game${i}`;
      const base = {
        predictedAt: pastIso, sport: "basketball" as const, league: "nba", matchId,
        matchDate: pastIso, homeTeam: "Lakers", awayTeam: "Celtics", marketGroup: "team",
        verdict: "green", rawProb: 0.6, calibratedProb: 0.6, modelVersion: "v1", ruleVersion: "r1",
        ratingsThrough: null, dataGeneratedAt: null, boardFetchedAt: null,
        oddsDecimal: 1.9, oddsImplied: 0.526, oddsAmerican: null, oddsProvider: "ESPN BET",
        settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
      };
      const team = {
        ...base, fingerprint: `fp_team_${i}`, predictionId: `pred_team_${i}`,
        selectionKey: "ml_home", selectionLabel: "Lakers", line: null, playerId: null, stat: null, side: null,
      };
      const prop = {
        ...base, fingerprint: `fp_prop_${i}`, predictionId: `pred_prop_${i}`, marketGroup: "prop",
        selectionKey: "player:missing:pts:over:24.5", selectionLabel: "Ghost Player over 24.5 PTS",
        line: 24.5, playerId: "missing", stat: "pts", side: "over",
      };
      (globalThis as any).__greenlightLedgerMemory.rows.set(team.fingerprint, team);
      (globalThis as any).__greenlightLedgerMemory.rows.set(prop.fingerprint, prop);
      void nowIso;
    }
    const { settleDuePredictions } = await import("./ledger-settle");
    const first = await settleDuePredictions(null);
    expect(first.settled).toBe(26);
    expect(first.voided).toBe(26);
    expect(first.remaining).toBe(0);
    const second = await settleDuePredictions(null);
    expect(second.settled).toBe(0);
    expect(second.voided).toBe(0);
    expect(second.remaining).toBe(0);
    const stored = await listPredictions(null);
    const voided = stored.filter((p) => p.settlementSource === "void");
    expect(voided).toHaveLength(26);
    expect(voided.every((p) => p.outcome === null && p.settledAt !== null)).toBe(true);
    expect(voided[0].settlementDetail).toBe("void: player not in final box score");
    vi.unstubAllGlobals();
  });

  it("voids dead props once a finished game is a few hours old instead of waiting half a day", async () => {
    vi.resetModules();
    const now = new Date("2026-12-24T11:00:00.000Z");
    const matchDate = new Date(now.getTime() - 7 * 3600 * 1000).toISOString();
    const ymd = matchDate.slice(0, 10).replace(/-/g, "");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes(`basketball/nba/scoreboard?dates=${ymd}`)) {
        return {
          ok: true,
          json: async () => ({
            events: [{
              id: "recent1",
              status: { type: { state: "post" } },
              competitions: [{
                competitors: [
                  { homeAway: "home", score: "110" },
                  { homeAway: "away", score: "100" },
                ],
              }],
            }],
          }),
          text: async () => "",
        } as any;
      }
      return { ok: true, json: async () => ({}), text: async () => "" } as any;
    });
    resetMemoryLedger();
    const base = {
      predictedAt: matchDate, sport: "basketball" as const, league: "nba", matchId: "recent1",
      matchDate, homeTeam: "Lakers", awayTeam: "Celtics", marketGroup: "team",
      verdict: "green", rawProb: 0.6, calibratedProb: 0.6, modelVersion: "v1", ruleVersion: "r1",
      ratingsThrough: null, dataGeneratedAt: null, boardFetchedAt: null,
      oddsDecimal: 1.9, oddsImplied: 0.526, oddsAmerican: null, oddsProvider: "ESPN BET",
      settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
    };
    const team = {
      ...base, fingerprint: "fp_recent_team", predictionId: "pred_recent_team",
      selectionKey: "ml_home", selectionLabel: "Lakers", line: null, playerId: null, stat: null, side: null,
    };
    const prop = {
      ...base, fingerprint: "fp_recent_prop", predictionId: "pred_recent_prop", marketGroup: "prop",
      selectionKey: "player:missing:pts:over:24.5", selectionLabel: "Ghost Player over 24.5 PTS",
      line: 24.5, playerId: "missing", stat: "pts", side: "over",
    };
    (globalThis as any).__greenlightLedgerMemory.rows.set(team.fingerprint, team);
    (globalThis as any).__greenlightLedgerMemory.rows.set(prop.fingerprint, prop);
    const { settleDuePredictions } = await import("./ledger-settle");
    const report = await settleDuePredictions(null, now);
    expect(report.settled).toBe(1);
    expect(report.voided).toBe(1);
    expect(report.remaining).toBe(0);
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

describe("ESPN resilience layer", () => {
  const ok = (data: any) => ({ ok: true, status: 200, json: async () => data }) as Response;

  beforeEach(() => {
    resetEspnResilience();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lets concurrent requests fetch independently, reuses the fresh result, and falls back to last-good on failure", async () => {
    const url = "https://site.api.espn.com/apis/site/v2/sports/test-football/scoreboard?case=fresh";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ events: [{ id: "1" }] }))
      .mockResolvedValueOnce(ok({ events: [{ id: "1" }] }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00Z"));
    try {
      // No shared in-flight promise: each concurrent request runs its own fetch so a
      // Workers request never awaits I/O started by another request.
      const [a, b] = await Promise.all([espnJson(url), espnJson(url)]);
      expect(a).toEqual({ events: [{ id: "1" }] });
      expect(b).toEqual({ events: [{ id: "1" }] });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const cached = await espnJson(url);
      expect(cached).toEqual({ events: [{ id: "1" }] });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      fetchMock.mockRejectedValue(new Error("upstream down"));
      const forced = await espnJson(url, true);
      expect(forced).toEqual({ events: [{ id: "1" }] });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(anyEspnStale()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the circuit after repeated failures and after a 429, without calling fetch again while open", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T11:00:00Z"));
    try {
      const base = "https://site.api.espn.com/apis/site/v2/sports/test-basketball/scoreboard";
      const fetchMock = vi.fn().mockRejectedValue(new Error("down"));
      vi.stubGlobal("fetch", fetchMock);
      for (let i = 0; i < 3; i++) {
        await espnJson(`${base}?n=${i}`, true);
      }
      expect(fetchMock).toHaveBeenCalledTimes(6); // one retry per call, then breaker opens
      await espnJson(`${base}?n=4`, true);
      expect(fetchMock).toHaveBeenCalledTimes(6);

      resetEspnResilience();
      const limited = vi.fn().mockResolvedValue({ ok: false, status: 429, headers: new Headers({ "retry-after": "120" }) } as Response);
      vi.stubGlobal("fetch", limited);
      const url = "https://site.api.espn.com/apis/site/v2/sports/test-hockey/scoreboard";
      await espnJson(url, true);
      await espnJson(url, true);
      expect(limited).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Rolling 3-day prediction archive", () => {
  const boardWith = (verdict: "green" | "lean", kickoff: string) => ({
    fetchedAt: "2026-12-18T09:00:00Z",
    fixtures: [{
      id: "m-1",
      league: "eng.1",
      leagueShort: "Premier League",
      kickoff,
      statusState: "pre",
      home: { name: "Arsenal" },
      away: { name: "Chelsea" },
      topPicks: [{ key: "home" }],
      marketGap: null,
      markets: [
        { key: "home", group: "Match result", label: "Arsenal to win", prob: 0.58, verdict, odds: 2.1, american: "+110", bestOdds: 2.1 },
        { key: "away", group: "Match result", label: "Chelsea to win", prob: 0.2, verdict: "avoid", odds: 3.8, american: "+280", bestOdds: 3.8 },
        { key: "over25", group: "Totals", label: "Over 2.5 goals", prob: 0.52, verdict: "neutral", odds: 1.95, american: "-105", bestOdds: 1.95 },
      ],
    }],
  }) as any;

  it("uses IST calendar days and a 15:00 IST sports-day cutoff for the rolling window", () => {
    // 18:29 UTC is 23:59 IST on the 19th; 18:30 UTC is 00:00 IST on the 20th.
    expect(istDayOf("2026-12-19T18:29:00Z")).toBe("2026-12-19");
    expect(istDayOf("2026-12-19T18:30:00Z")).toBe("2026-12-20");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    // Sports day rolls over at 15:00 IST = 09:30 UTC, keeping NBA morning games with the previous day.
    expect(sportsDayOf("2026-12-20T09:29:00Z")).toBe("2026-12-19"); // 14:59 IST
    expect(sportsDayOf("2026-12-20T09:30:00Z")).toBe("2026-12-20"); // 15:00 IST
    expect(sportsDayOf("2026-12-19T23:00:00Z")).toBe("2026-12-19"); // NBA 04:30 IST on the 20th -> 19th
    expect(sportsDayOf("2026-12-19T20:00:00Z")).toBe("2026-12-19"); // football 01:30 IST on the 20th -> 19th
    expect(dayDates(new Date("2026-12-20T12:00:00Z"))).toEqual({
      yesterday: "2026-12-19",
      today: "2026-12-20",
      tomorrow: "2026-12-21",
    });
    expect(dayDates(new Date("2026-12-20T09:29:00Z"))).toEqual({
      yesterday: "2026-12-18",
      today: "2026-12-19",
      tomorrow: "2026-12-20",
    });
  });

  it("keeps every non-avoid tip and never overwrites earlier predictions or results when the date changes", async () => {
    const kickoff = "2026-12-19T15:00:00Z"; // 20:30 IST, 19 Dec
    const first = boardWith("green", kickoff);
    expect(footballFixtureTips(first.fixtures[0]).map((t) => t.key)).toEqual(["home", "over25"]);
    await archiveFootballBoard(first, null);
    // A later fetch for the same match must not replace the captured call.
    await archiveFootballBoard(boardWith("lean", kickoff), null);

    // 17:30 IST on the 20th: the sports day has rolled over to the 20th.
    const afterCutoff = new Date("2026-12-20T12:00:00Z");
    const archived = await getArchivedDayBoard("yesterday", { db: null, now: afterCutoff });
    expect(archived.dayIst).toBe("2026-12-19");
    expect(archived.fixtures).toHaveLength(1);
    expect(archived.fixtures[0].tips.map((t) => t.verdict)).toEqual(["green", "neutral"]);
    expect(archived.fixtures[0].statusState).toBe("pre");

    // After the date rolls to the 20th, the 20th's own today tab starts empty.
    const rolledToday = await getArchivedDayBoard("today", { db: null, now: afterCutoff });
    expect(rolledToday.fixtures).toHaveLength(0);
    // The 19th's row still comes back frozen as yesterday on the 20th.
    const afterRoll = await getArchivedDayBoard("yesterday", { db: null, now: afterCutoff });
    expect(afterRoll.fixtures[0].tips.map((t) => t.key)).toEqual(["home", "over25"]);
  });

  it("grades archived tips against the final score, including half outcomes", () => {
    const row = {
      sport: "football" as const,
      match_id: "m-2",
      day_ist: "2026-12-19",
      league: "eng.1",
      league_short: "Premier League",
      kickoff: "2026-12-19T15:00:00Z",
      home_team: "Arsenal",
      away_team: "Chelsea",
      status_state: "post",
      home_score: 3,
      away_score: 1,
      home_ht_score: 1,
      away_ht_score: 0,
      tips_json: JSON.stringify([
        { key: "home", group: "Match result", label: "Arsenal to win", verdict: "green", prob: 0.58, odds: 2.1, line: null },
        { key: "over25", group: "Totals", label: "Over 2.5 goals", verdict: "neutral", prob: 0.52, odds: 1.95, line: null },
        { key: "home", group: "Handicap", label: "Arsenal -0.5", verdict: "lean", prob: 0.55, odds: 1.9, line: -0.5 },
      ]),
      players_json: null,
      tips_captured_at: "2026-12-18T09:00:00Z",
      updated_at: "2026-12-19T18:00:00Z",
    };
    const fx = rowToFixture(row);
    expect(fx.tips.map((t) => t.outcome)).toEqual([1, 1, 1]);
    expect(fx.tips.map((t) => t.outcomeLabel)).toEqual(["win", "win", "win"]);
  });
});

describe("Rolling IST dashboard windows", () => {
  const now = new Date("2026-12-20T12:00:00Z"); // 17:30 IST
  const nowMs = now.getTime();
  const iso = (ms: number) => new Date(ms).toISOString();

  it("formats ESPN scoreboard dates on the IST calendar day, not the UTC day", () => {
    // 18:29 UTC is 23:59 IST on 19 Dec; 18:30 UTC is 00:00 IST on 20 Dec.
    expect(istDateString(0, new Date("2026-12-19T18:29:00Z"))).toBe("20261219");
    expect(istDateString(0, new Date("2026-12-19T18:30:00Z"))).toBe("20261220");
    expect(istDateString(-1, new Date("2026-12-19T18:30:00Z"))).toBe("20261219");
    expect(istDateString(1, new Date("2026-12-19T18:29:00Z"))).toBe("20261220");
    expect(utcDateString(0, new Date("2026-12-19T18:30:00Z"))).toBe("20261219");
  });

  it("applies exact Finished, Today/Live and Upcoming boundaries", () => {
    const match = (over: Record<string, unknown>) => ({
      id: "m", sport: "football" as const, statusState: "pre", kickoff: iso(nowMs), ...over,
    });
    // Finished: completed within the previous 24h, inclusive of exactly 24h.
    expect(classifyMatch(match({ statusState: "post", kickoff: iso(nowMs - 26 * 3600_000) }), now)).toBe("finished");
    expect(classifyMatch(match({ statusState: "post", kickoff: iso(nowMs - 26 * 3600_000 - 1) }), now)).toBe("history");
    expect(
      classifyMatch(match({ statusState: "post", kickoff: iso(nowMs - 30 * 3600_000), completedAt: iso(nowMs - 24 * 3600_000) }), now),
    ).toBe("finished");
    expect(
      classifyMatch(match({ statusState: "post", kickoff: iso(nowMs - 30 * 3600_000), completedAt: iso(nowMs - 24 * 3600_000 - 1) }), now),
    ).toBe("history");
    // Live: state in, or started inside the playing-time grace window.
    expect(classifyMatch(match({ statusState: "in", kickoff: iso(nowMs - 3600_000) }), now)).toBe("live");
    expect(classifyMatch(match({ statusState: "pre", kickoff: iso(nowMs) }), now)).toBe("live");
    expect(classifyMatch(match({ statusState: "pre", kickoff: iso(nowMs - 3.5 * 3600_000) }), now)).toBe("stale");
    // Today/Live upcoming: kickoff within the next 12 hours, inclusive at 12h.
    expect(classifyMatch(match({ kickoff: iso(nowMs + 12 * 3600_000) }), now)).toBe("today");
    expect(classifyMatch(match({ kickoff: iso(nowMs + 12 * 3600_000 + 1) }), now)).toBe("upcoming");
    // Upcoming: more than 12h and up to exactly 24h.
    expect(classifyMatch(match({ kickoff: iso(nowMs + 24 * 3600_000) }), now)).toBe("upcoming");
    expect(classifyMatch(match({ kickoff: iso(nowMs + 24 * 3600_000 + 1) }), now)).toBe("future");
  });

  it("uses identical time windows for football and basketball", () => {
    const post = (sport: "football" | "basketball", kickoffMs: number) => ({
      id: "m", sport, statusState: "post", kickoff: iso(kickoffMs),
    });
    // Football lasts ~2h, basketball ~2.5h when no explicit completion time is stored.
    expect(classifyMatch(post("basketball", nowMs - 26.5 * 3600_000), now)).toBe("finished");
    expect(classifyMatch(post("football", nowMs - 26.5 * 3600_000), now)).toBe("history");
    // Kickoff window is identical for both sports.
    for (const sport of ["football", "basketball"] as const) {
      expect(classifyMatch({ sport, statusState: "pre", kickoff: iso(nowMs + 11.9 * 3600_000) }, now)).toBe("today");
      expect(classifyMatch({ sport, statusState: "pre", kickoff: iso(nowMs + 13 * 3600_000) }, now)).toBe("upcoming");
      expect(classifyMatch({ sport, statusState: "post", kickoff: iso(nowMs - 20 * 3600_000) }, now)).toBe("finished");
    }
  });

  it("splits into three tabs with live first and no duplicate matches", () => {
    const items = [
      { id: "later", sport: "football" as const, statusState: "pre", kickoff: iso(nowMs + 18 * 3600_000) },
      { id: "soon-b", sport: "football" as const, statusState: "pre", kickoff: iso(nowMs + 5 * 3600_000) },
      { id: "soon-a", sport: "football" as const, statusState: "pre", kickoff: iso(nowMs + 1 * 3600_000) },
      { id: "live-1", sport: "football" as const, statusState: "in", kickoff: iso(nowMs - 30 * 60_000) },
      { id: "dup", sport: "football" as const, statusState: "pre", kickoff: iso(nowMs + 2 * 3600_000) },
      { id: "dup", sport: "football" as const, statusState: "post", kickoff: iso(nowMs - 3 * 3600_000), completedAt: iso(nowMs - 3600_000) },
      { id: "done", sport: "football" as const, statusState: "post", kickoff: iso(nowMs - 5 * 3600_000), completedAt: iso(nowMs - 3 * 3600_000) },
    ];
    const split = splitDashboardWindow(items, now);
    expect(split.finished.map((m) => m.id).sort()).toEqual(["done", "dup"]);
    expect(split.live.map((m) => m.id)).toEqual(["live-1"]);
    expect(split.today.map((m) => m.id)).toEqual(["soon-a", "soon-b"]);
    expect(split.upcoming.map((m) => m.id)).toEqual(["later"]);
    const placed = [...split.finished, ...split.live, ...split.today, ...split.upcoming].map((m) => m.id);
    expect(new Set(placed).size).toBe(placed.length);
    expect(split.counts).toEqual({ finished: 2, today: 3, upcoming: 1 });
  });

  it("moves a live match to Finished at full time, preserving the original prediction and older history", async () => {
    const kickoff = "2026-12-20T10:00:00Z";
    const baseFixture = (statusState: string, homeScore: number | null, awayScore: number | null) => ({
      id: "win-live-finish",
      league: "eng.1",
      leagueShort: "Premier League",
      kickoff,
      statusState,
      homeScore,
      awayScore,
      home: { name: "Arsenal" },
      away: { name: "Chelsea" },
      topPicks: [{ key: "home" }, { key: "over25" }],
      marketGap: null,
      markets: [
        { key: "home", group: "Match result", label: "Arsenal to win", prob: 0.58, verdict: "green", odds: 2.1, american: "+110", bestOdds: 2.1 },
        { key: "away", group: "Match result", label: "Chelsea to win", prob: 0.2, verdict: "avoid", odds: 3.8, american: "+280", bestOdds: 3.8 },
        { key: "over25", group: "Totals", label: "Over 2.5 goals", prob: 0.52, verdict: "lean", odds: 1.95, american: "-105", bestOdds: 1.95 },
      ],
    });
    await archiveFootballBoard({
      fetchedAt: "2026-12-20T11:00:00Z",
      fixtures: [baseFixture("in", 1, 0)],
    } as any, null);

    const liveNow = new Date("2026-12-20T11:30:00Z");
    const liveRows = await queryArchivedRowsByRange("2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z", { sport: "football", db: null });
    const liveRow = liveRows.rows.find((r) => r.match_id === "win-live-finish")!;
    expect(liveRow.status_state).toBe("in");
    const liveSplit = splitDashboardWindow(
      liveRows.rows.map((r) => ({ ...rowToFixture(r), sport: "football" as const })),
      liveNow,
    );
    expect(liveSplit.live.map((f) => f.id)).toContain("win-live-finish");
    expect(liveSplit.finished.map((f) => f.id)).not.toContain("win-live-finish");

    // Same match reaches full time; a later board fetch changes the call, but the archive must keep the original.
    const postFixture = baseFixture("post", 2, 1);
    postFixture.markets[0].prob = 0.44;
    postFixture.markets[0].verdict = "trap";
    await archiveFootballBoard({
      fetchedAt: "2026-12-20T12:05:00Z",
      fixtures: [postFixture],
    } as any, null);

    const postRows = await queryArchivedRowsByRange("2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z", { sport: "football", db: null });
    const postRow = postRows.rows.find((r) => r.match_id === "win-live-finish")!;
    expect(postRow.status_state).toBe("post");
    expect(postRow.home_score).toBe(2);
    expect(postRow.away_score).toBe(1);
    expect(postRow.completed_at).toBe("2026-12-20T12:00:00.000Z");
    const tips = JSON.parse(postRow.tips_json);
    expect(tips.map((t: any) => t.verdict)).toEqual(["green", "lean"]);
    expect(tips[0].prob).toBe(0.58);

    const finishedNow = new Date("2026-12-20T12:05:00Z");
    const finishedSplit = splitDashboardWindow(
      postRows.rows.map((r) => ({ ...rowToFixture(r), sport: "football" as const })),
      finishedNow,
    );
    const finishedFixture = finishedSplit.finished.find((f) => f.id === "win-live-finish")!;
    expect(finishedFixture.tips.map((t) => t.outcomeLabel)).toEqual(["win", "win"]);
    expect(finishedSplit.live.map((f) => f.id)).not.toContain("win-live-finish");
    expect(finishedSplit.today.map((f) => f.id)).not.toContain("win-live-finish");
    expect(finishedSplit.upcoming.map((f) => f.id)).not.toContain("win-live-finish");

    // Exactly 24h after completion it is still Finished; one millisecond later it leaves the tab.
    const at24h = splitDashboardWindow(
      postRows.rows.map((r) => ({ ...rowToFixture(r), sport: "football" as const })),
      new Date("2026-12-21T12:00:00Z"),
    );
    expect(at24h.finished.map((f) => f.id)).toContain("win-live-finish");
    const past24h = splitDashboardWindow(
      postRows.rows.map((r) => ({ ...rowToFixture(r), sport: "football" as const })),
      new Date("2026-12-21T12:00:00.001Z"),
    );
    expect(past24h.finished.map((f) => f.id)).not.toContain("win-live-finish");

    // History stays in the permanent archive after it leaves Finished.
    const historical = await queryArchivedRowsByRange("2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z", { sport: "football", db: null });
    const kept = historical.rows.find((r) => r.match_id === "win-live-finish")!;
    expect(JSON.parse(kept.tips_json).map((t: any) => t.verdict)).toEqual(["green", "lean"]);
    expect(kept.home_score).toBe(2);
  });

  it("exports football archive rows with scores and completion time for finished matches", () => {
    const rows = footballArchiveRows({
      fetchedAt: "2026-12-20T12:05:00Z",
      fixtures: [{
        id: "row-1", league: "eng.1", leagueShort: "Premier League", kickoff: "2026-12-20T10:00:00Z",
        statusState: "post", homeScore: 1, awayScore: 1, home: { name: "A" }, away: { name: "B" },
        topPicks: [], marketGap: null, markets: [],
      }],
    } as any);
    expect(rows[0].home_score).toBe(1);
    expect(rows[0].away_score).toBe(1);
    expect(rows[0].completed_at).toBe("2026-12-20T12:00:00.000Z");
  });

  it("tracks and grades MLB and tennis board picks with the shared ledger", async () => {
    const market = {
      provider: "DraftKings",
      bookCount: 2,
      moneyline: { home: -120, away: 105, draw: null },
      spread: { homeLine: 1.5, home: null, awayLine: -1.5, away: null },
      total: { line: 21.5, over: -110, under: -110 },
      noVig: { home: 0.52, away: 0.48, draw: null, over: 0.5, under: 0.5 },
      noVigSpread: { home: 0.5, away: 0.5, draw: null },
    };
    const game = {
      id: "g1",
      date: future,
      league: "MLB",
      name: "Yankees vs Red Sox",
      status: { state: "pre", detail: "Scheduled", completed: false },
      home: { id: "1", name: "Yankees", shortName: "NYY", abbreviation: "NYY" },
      away: { id: "2", name: "Red Sox", shortName: "BOS", abbreviation: "BOS" },
      market,
      picks: [
        { id: "p1", kind: "moneyline", selection: "Yankees to win", line: null, odds: 1.83, modelProb: 0.6, marketProb: 0.52, marketBacked: true },
        { id: "p2", kind: "total", selection: "Over 21.5", line: 21.5, odds: 1.91, modelProb: 0.55, marketProb: 0.5, marketBacked: true },
      ],
    };
    const mlb = { sport: "mlb", league: "MLB", label: "MLB", generatedAt: "2026-12-21T12:00:00Z", disabled: false, topPicks: [], games: [game] } as any;
    const rows = await sportsBoardLedgerRows(mlb, mlb.generatedAt);
    expect(rows.map((r) => r.selectionKey).sort()).toEqual(["ml_home", "total_over"]);
    expect(rows.every((r) => r.sport === "mlb" && r.modelVersion.startsWith("mlb-poisson-elo-v1@"))).toBe(true);
    const mlRow = rows.find((r) => r.selectionKey === "ml_home")!;
    expect(gradePrediction(mlRow, { sport: "mlb", matchId: "g1", homeScore: 5, awayScore: 3 })?.outcome).toBe(1);
    const totalRow = rows.find((r) => r.selectionKey === "total_over")!;
    expect(gradePrediction(totalRow, { sport: "mlb", matchId: "g1", homeScore: 5, awayScore: 3 })?.outcome).toBe(0);

    const tennis = {
      ...mlb,
      sport: "tennis",
      league: "Tennis · ATP",
      games: [{
        ...game,
        id: "t1",
        league: "Tennis · ATP",
        home: { ...game.home, name: "Player A", shortName: "A" },
        away: { ...game.away, name: "Player B", shortName: "B" },
        picks: [
          { id: "tp1", kind: "moneyline", selection: "Player A to win", line: null, odds: 1.8, modelProb: 0.58, marketProb: 0.52, marketBacked: true },
          { id: "tp2", kind: "total", selection: "Over 21.5", line: 21.5, odds: 1.9, modelProb: 0.54, marketProb: 0.5, marketBacked: true },
        ],
      }],
    } as any;
    const trows = await sportsBoardLedgerRows(tennis, tennis.generatedAt);
    expect(trows.map((r) => r.selectionKey).sort()).toEqual(["ml_home", "total_over"]);
    expect(trows.every((r) => r.sport === "tennis" && r.modelVersion.startsWith("tennis-markov-elo-v1@"))).toBe(true);
    const tMl = trows.find((r) => r.selectionKey === "ml_home")!;
    expect(gradePrediction(tMl, { sport: "tennis", matchId: "t1", homeScore: 2, awayScore: 1, totalGames: 24 })?.outcome).toBe(1);
    const tTot = trows.find((r) => r.selectionKey === "total_over")!;
    expect(gradePrediction(tTot, { sport: "tennis", matchId: "t1", homeScore: 2, awayScore: 1, totalGames: 24 })?.outcome).toBe(1);

    const settled = (outcome: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...mlRow, predictionId: `p${i}`, settledAt: "2026-12-21T18:00:00Z", outcome } as Prediction));
    expect(reliabilityFromRows([], "mlb")).toEqual({ level: "untested", label: "settled MLB board picks", n: null, hitRate: null });
    expect(reliabilityFromRows(settled(1, 49), "mlb").level).toBe("untested");
    expect(reliabilityFromRows(settled(1, 50), "mlb").level).toBe("weak");
    expect(reliabilityFromRows(settled(1, 100), "mlb").level).toBe("validated");
  });

  it("caps settlement rows per run by whole matches, oldest first", async () => {
    const { collectPendingWithinCap } = await import("./ledger-settle");
    const keys = [
      { sport: "basketball", league: "NBA", matchId: "m1" },
      { sport: "basketball", league: "NBA", matchId: "m2" },
      { sport: "basketball", league: "NBA", matchId: "m3" },
    ];
    const rows = keys.flatMap((k) =>
      Array.from({ length: 6 }, (_, i) => ({ sport: k.sport, league: k.league, matchId: k.matchId, predictionId: `${k.matchId}-${i}` }) as Prediction),
    );
    const calls: string[][] = [];
    const fetchKeys = async (chunk: typeof keys) => {
      calls.push(chunk.map((k) => k.matchId));
      return rows.filter((r) => chunk.some((k) => k.matchId === r.matchId));
    };
    const capped = await collectPendingWithinCap(keys, fetchKeys, 10, 2);
    expect(capped.map((r) => r.matchId)).toEqual(["m1", "m1", "m1", "m1", "m1", "m1"]);
    expect(calls).toEqual([["m1", "m2"]]);

    const exact = await collectPendingWithinCap(keys, fetchKeys, 12, 2);
    expect(exact).toHaveLength(12);
    expect(new Set(exact.map((r) => r.matchId))).toEqual(new Set(["m1", "m2"]));

    const singleHuge = await collectPendingWithinCap(keys.slice(0, 1), fetchKeys, 4, 2);
    expect(singleHuge).toHaveLength(6);
  });
});
