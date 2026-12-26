import { describe, expect, it } from "vitest";
import { buildMarketBenchmark } from "./accuracy-report";
import { attachPlayerClosingPrices } from "./ledger-settle";

describe("player closing-line attachment", () => {
  it("attaches real closing odds and closing no-vig probability", async () => {
    const row = {
      sport: "basketball",
      playerId: "p1",
      stat: "pts",
      side: "over",
      line: 24.5,
      matchDate: "2026-12-25T17:00:00Z",
      selectionLabel: "LeBron James over 24.5 Points",
      closingOddsDecimal: null,
      closingOddsImplied: null,
      closingMarketNoVigProb: null,
    } as any;
    const db = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            results: [{
              event_date: "2026-12-25", player_id: "p1", player_name: "LeBron James",
              stat: "pts", line: 24.5, over_odds: 2.1, under_odds: 1.8,
            }],
          }),
        }),
      }),
    } as any;
    await attachPlayerClosingPrices(db, [row]);
    expect(row.closingOddsDecimal).toBe(2.1);
    expect(row.closingOddsImplied).toBeCloseTo(1 / 2.1, 8);
    expect(row.closingMarketNoVigProb).toBeCloseTo((1 / 2.1) / (1 / 2.1 + 1 / 1.8), 8);
  });

  it("leaves a row unpriced when no real closing line matches", async () => {
    const row = {
      sport: "basketball", playerId: "p1", stat: "pts", side: "over", line: 24.5,
      matchDate: "2026-12-25T17:00:00Z", selectionLabel: "LeBron James over 24.5 Points",
      closingOddsDecimal: null, closingOddsImplied: null, closingMarketNoVigProb: null,
    } as any;
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } as any;
    await attachPlayerClosingPrices(db, [row]);
    expect(row.closingOddsDecimal).toBeNull();
    expect(row.closingMarketNoVigProb).toBeNull();
  });
});

describe("no-vig market benchmark", () => {
  it("reports a clear model win only with enough settled rows", () => {
    const rows = Array.from({ length: 35 }, () => ({
      predictionId: "p", sport: "basketball", marketGroup: "Player props / Points",
      settledAt: "2026-12-25T20:00:00Z", outcome: 1, rawProb: 0.62, marketNoVigProb: 0.55,
      closingMarketNoVigProb: null,
    })) as any[];
    const [bench] = buildMarketBenchmark(rows);
    expect(bench.n).toBe(35);
    expect(bench.verdict).toBe("model");
    expect(bench.brierDelta!).toBeLessThan(0);
  });

  it("refuses to call a winner from a tiny sample", () => {
    const rows = Array.from({ length: 3 }, () => ({
      predictionId: "p", sport: "football", marketGroup: "total",
      settledAt: "2026-12-25T20:00:00Z", outcome: 1, rawProb: 0.7, marketNoVigProb: 0.5,
      closingMarketNoVigProb: null,
    })) as any[];
    const [bench] = buildMarketBenchmark(rows);
    expect(bench.verdict).toBe("insufficient_data");
    expect(bench.note).toContain("need 30");
  });
});
