import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { MIN_CLOSING_SAMPLE, buildAccuracyReport } from "./accuracy-report";
import { loadAccuracyReport } from "./accuracy-data";
import { aggregateLedger, summarizeLedgerFromGroups } from "./ledger-aggregate";
import { summarizeLedger, type Prediction } from "./ledger";
import type { D1Like } from "./ledger-store";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => any };

const AGGREGATE_SCHEMA = `CREATE TABLE predictions (
  sport TEXT NOT NULL,
  verdict TEXT NOT NULL,
  market_group TEXT NOT NULL,
  model_version TEXT NOT NULL,
  predicted_at TEXT NOT NULL,
  outcome REAL,
  odds_decimal REAL,
  raw_prob REAL NOT NULL,
  calibrated_prob REAL,
  closing_odds_decimal REAL,
  closing_odds_implied REAL,
  market_no_vig_prob REAL,
  closing_market_no_vig_prob REAL,
  settled_at TEXT
)`;

function sqliteD1(rows: Prediction[]): D1Like {
  const db = new DatabaseSync(":memory:");
  db.exec(AGGREGATE_SCHEMA);
  const insert = db.prepare(
    `INSERT INTO predictions
      (sport, verdict, market_group, model_version, predicted_at, outcome, odds_decimal, raw_prob, calibrated_prob, closing_odds_decimal, closing_odds_implied, settled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of rows) {
    insert.run(
      r.sport,
      r.verdict,
      r.marketGroup,
      r.modelVersion,
      r.predictedAt,
      r.outcome,
      r.oddsDecimal,
      r.rawProb,
      r.calibratedProb,
      r.closingOddsDecimal,
      r.closingOddsImplied,
      r.settledAt,
    );
  }
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let bound: any[] = [];
      const statement = {
        bind: (...args: any[]) => { bound = args; return statement; },
        all: async () => ({ results: stmt.all(...bound) }),
        first: async () => stmt.get(...bound) ?? null,
        run: async () => ({ success: true }),
      };
      return statement;
    },
  } as unknown as D1Like;
}

function expectClose(actual: any, expected: any, path = "report") {
  if (typeof expected === "number") {
    expect(actual, path).toBeCloseTo(expected, 9);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect(actual.length, path).toBe(expected.length);
    expected.forEach((v, i) => expectClose(actual[i], v, `${path}[${i}]`));
    return;
  }
  if (expected && typeof expected === "object") {
    expect(actual && typeof actual === "object", path).toBe(true);
    expect(Object.keys(actual).sort(), path).toEqual(Object.keys(expected).sort());
    for (const k of Object.keys(expected)) expectClose(actual[k], expected[k], `${path}.${k}`);
    return;
  }
  expect(actual, path).toEqual(expected);
}

function ledgerFixture(count: number): Prediction[] {
  const outcomes = [1, 0.75, 0.5, 0.25, 0];
  const rows: Prediction[] = [];
  for (let i = 0; i < count; i++) {
    const outcome = i % 11 === 0 ? null : outcomes[i % 5];
    const odds = i % 13 === 0 ? null : 1.5 + (i % 20) * 0.05;
    rows.push(
      row({
        sport: i % 7 === 0 ? "basketball" : "football",
        verdict: ["green", "lean", "trap", "watch"][i % 4],
        marketGroup: ["1X2", "OU", "BTTS"][i % 3],
        modelVersion: `v${i % 5}`,
        predictedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
        outcome: outcome as Prediction["outcome"],
        rawProb: 0.35 + (i % 40) * 0.012,
        calibratedProb: i % 9 === 0 ? 0.4 + (i % 30) * 0.01 : null,
        oddsDecimal: odds,
        oddsImplied: odds ? 1 / odds : null,
        closingOddsImplied: i % 6 === 0 ? 0.45 + (i % 10) * 0.01 : null,
        closingOddsDecimal: i % 6 === 3 ? 1 / (0.45 + (i % 10) * 0.01) : null,
        settledAt: outcome === null ? null : "2026-12-20T17:00:00Z",
      }),
    );
  }
  return rows;
}

function row(over: Partial<Prediction>): Prediction {
  return {
    predictionId: Math.random().toString(36).slice(2),
    fingerprint: Math.random().toString(36).slice(2),
    predictedAt: "2026-12-20T10:00:00Z",
    sport: "football",
    league: "epl",
    matchId: "m1",
    matchDate: "2026-12-20T15:00:00Z",
    homeTeam: "A",
    awayTeam: "B",
    marketGroup: "1X2",
    selectionKey: "home",
    selectionLabel: "A to win",
    line: null,
    playerId: null,
    stat: null,
    side: null,
    verdict: "green",
    rawProb: 0.6,
    calibratedProb: null,
    modelVersion: "v1",
    ruleVersion: "r1",
    ratingsThrough: null,
    dataGeneratedAt: null,
    boardFetchedAt: null,
    oddsDecimal: 2.0,
    oddsImplied: 0.5,
    oddsAmerican: "+100",
    oddsProvider: "test",
    closingOddsDecimal: null,
    closingOddsImplied: null,
    settledAt: "2026-12-20T17:00:00Z",
    outcome: 1,
    actualValue: null,
    settlementDetail: null,
    settlementSource: "test",
    ...over,
  };
}

describe("accuracy report", () => {
  it("computes accuracy, calibration bins and CLV per sport", () => {
    const rows = [
      row({ sport: "football", outcome: 1, rawProb: 0.6, oddsDecimal: 2.0, closingOddsDecimal: 1.8, closingOddsImplied: 1 / 1.8 }),
      row({ sport: "football", outcome: 0, rawProb: 0.6, oddsDecimal: 2.0, closingOddsDecimal: 2.2, closingOddsImplied: 1 / 2.2 }),
      row({ sport: "basketball", outcome: 1, rawProb: 0.7, oddsDecimal: 1.6, closingOddsImplied: 0.65, calibratedProb: 0.65 }),
      row({ sport: "basketball", outcome: null, rawProb: 0.7, oddsDecimal: 1.6, settledAt: null }),
    ];
    const report = buildAccuracyReport(rows, new Date("2026-12-25T00:00:00Z"));
    expect(report.total).toBe(4);
    expect(Object.keys(report.bySport)).toEqual(["football", "basketball"]);

    const football = report.bySport.football;
    expect(football.accuracy.decided).toBe(2);
    expect(football.accuracy.hitRate).toBeCloseTo(0.5);
    expect(football.calibration.meanProb).toBeCloseTo(0.6);
    expect(football.calibration.bins.length).toBeGreaterThan(0);
    expect(football.closingLineValue.n).toBe(2);
    const expectedClv = ((1 / 1.8 - 0.5) + (1 / 2.2 - 0.5)) / 2;
    expect(football.closingLineValue.meanClv).toBeCloseTo(expectedClv);
    expect(football.closingLineValue.beatCloseRate).toBeCloseTo(0.5);

    const basketball = report.bySport.basketball;
    expect(basketball.total).toBe(2);
    expect(basketball.pending).toBe(1);
    expect(basketball.accuracy.hitRate).toBeCloseTo(1);
    expect(basketball.calibration.calibrated?.hitRate).toBeCloseTo(1);
    expect(basketball.closingLineValue.n).toBe(1);
    expect(basketball.closingLineValue.meanClv).toBeGreaterThan(0);
    expect(basketball.closingLineValue.status).toBe("insufficient_data");
    expect(basketball.closingLineValue.note).toBe("only 1 settled pick with closing odds (need 30)");
  });

  it("reports accuracy for recommended picks only and lists traps and neutral rows separately", () => {
    const rows = [
      row({ sport: "football", verdict: "green", outcome: 1 }),
      row({ sport: "football", verdict: "lean", outcome: 1 }),
      row({ sport: "football", verdict: "trap", outcome: 0 }),
      row({ sport: "football", verdict: "trap", outcome: 0 }),
      row({ sport: "football", verdict: "neutral", outcome: 0 }),
    ];
    const football = buildAccuracyReport(rows).bySport.football;
    expect(football.total).toBe(5);
    expect(football.accuracy.decided).toBe(2);
    expect(football.accuracy.hitRate).toBeCloseTo(1);
    expect(football.byVerdict.trap.n).toBe(2);
    expect(football.byVerdict.trap.hitRate).toBeCloseTo(0);
    expect(football.byVerdict.neutral.n).toBe(1);
  });

  it("marks closing-line value insufficient at zero and below the minimum sample, ok at the boundary", () => {
    const sample = (count: number) =>
      Array.from({ length: count }, () =>
        row({ outcome: 1, rawProb: 0.6, oddsDecimal: 2, closingOddsDecimal: 1.8, closingOddsImplied: 1 / 1.8 }),
      );

    const none = buildAccuracyReport([row({ outcome: null, settledAt: null })]).bySport.football.closingLineValue;
    expect(none.status).toBe("insufficient_data");
    expect(none.n).toBe(0);
    expect(none.note).toBe("no closing odds recorded (free feeds do not provide closing lines)");

    const below = buildAccuracyReport(sample(MIN_CLOSING_SAMPLE - 1)).bySport.football.closingLineValue;
    expect(below.status).toBe("insufficient_data");
    expect(below.note).toContain(`need ${MIN_CLOSING_SAMPLE}`);

    const atBoundary = buildAccuracyReport(sample(MIN_CLOSING_SAMPLE)).bySport.football.closingLineValue;
    expect(atBoundary.status).toBe("ok");
    expect(atBoundary.note).toBeNull();
    expect(atBoundary.beatCloseRate).toBe(1);
  });

  it("excludes basketball spread picks from the inverted-sign period from accuracy, calibration and summaries", async () => {
    const rows = [
      row({ sport: "basketball", marketGroup: "Spread", selectionKey: "spread_home", predictedAt: "2026-12-20T12:00:00Z", outcome: 1 }),
      row({ sport: "basketball", marketGroup: "Spread", selectionKey: "spread_home", predictedAt: "2026-12-25T18:30:00Z", outcome: 0 }),
      row({ sport: "basketball", marketGroup: "Moneyline", selectionKey: "ml_home", predictedAt: "2026-12-20T12:00:00Z", outcome: 1 }),
    ];
    const now = new Date("2026-12-26T00:00:00Z");

    const report = buildAccuracyReport(rows, now);
    expect(report.total).toBe(2);
    expect(report.bySport.basketball.total).toBe(2);
    expect(report.bySport.basketball.accuracy.hitRate).toBeCloseTo(0.5);

    const db = sqliteD1(rows);
    const loaded = await loadAccuracyReport(db, now);
    expect(loaded.total).toBe(2);
    expectClose(loaded, { storage: "d1", ...report });

    const groups = await aggregateLedger(db, ["sport", "verdict", "market_group", "model_version"]);
    const fromGroups = summarizeLedgerFromGroups(groups);
    const memory = summarizeLedger(rows);
    expect(fromGroups.total).toBe(2);
    expect(memory.total).toBe(2);
    expect(fromGroups.settled).toBe(2);
    expect(fromGroups.metrics.overall.total).toBe(2);
    expect(memory.metrics.overall.total).toBe(2);
    expectClose(fromGroups, memory);
  });

  it("uses full-ledger SQL aggregates beyond the old 5,000-row sample with exact parity", async () => {
    const rows = ledgerFixture(5050);
    const db = sqliteD1(rows);
    const now = new Date("2026-12-25T00:00:00Z");

    const loaded = await loadAccuracyReport(db, now);
    expect(loaded.storage).toBe("d1");
    expect(loaded.total).toBe(5050);
    expectClose(loaded, { storage: "d1", ...buildAccuracyReport(rows, now) });

    const groups = await aggregateLedger(db, ["sport", "verdict", "market_group", "model_version"]);
    expectClose(summarizeLedgerFromGroups(groups), summarizeLedger(rows));
  });
});
