import { describe, expect, it } from "vitest";
import { buildBuyTarget, marketPairNoVig, rankValueGaps, type ValueGap } from "./value-gaps";

describe("buy targets", () => {
  it("places targets away from the projection, never on a 50/50 line", () => {
    const t = buildBuyTarget({ stat: "pts", statLabel: "Points", mu: 28, sd: 4, uncertainty: 2, minProb: 0.58, minOdds: 1.9, minLineGap: 0.5 });
    expect(t.skip).toBe(false);
    expect(t.over).not.toBeNull();
    expect(t.under).not.toBeNull();
    expect(t.over!.line).toBeLessThanOrEqual(28 - 2 - 0.5);
    expect(t.under!.line).toBeGreaterThanOrEqual(28 + 2 + 0.5);
    expect(t.over!.minOdds).toBeGreaterThanOrEqual(1.9);
    expect(t.under!.minOdds).toBeGreaterThanOrEqual(1.9);
    expect(t.text).toMatch(/^Watch: Over [\d.]+ if offered at [\d.]+ or better; Under [\d.]+ if offered at [\d.]+ or better\.$/);
  });

  it("skips when no valid line clears the gap threshold", () => {
    const t = buildBuyTarget({ mu: 0.2, sd: 0.05, uncertainty: 0.05, minProb: 0.58, minOdds: 1.9, minLineGap: 0.5 });
    expect(t.skip).toBe(true);
    expect(t.over).toBeNull();
    expect(t.under).toBeNull();
    expect(t.text).toMatch(/SKIP/);
  });

  it("pushes lines further out when uncertainty is wide", () => {
    const t = buildBuyTarget({ mu: 20, sd: 25, uncertainty: 25, minProb: 0.58, minOdds: 1.9, minLineGap: 0.5 });
    expect(t.skip).toBe(false);
    for (const side of [t.over, t.under]) {
      if (!side) continue;
      expect(Math.abs(side.line - 20)).toBeGreaterThanOrEqual(25 + 0.5 - 1);
      expect(side.conservativePct).toBeGreaterThanOrEqual(0.58 - 1e-9);
    }
  });

  it("normalises over/under market pairs to no-vig probabilities", () => {
    const fair = marketPairNoVig(1.91, 1.91);
    expect(fair).not.toBeNull();
    expect(fair!.over + fair!.under).toBeCloseTo(1, 6);
    expect(fair!.over).toBeCloseTo(0.5, 3);
    expect(marketPairNoVig(null, 1.91)).toBeNull();
  });
});

describe("gap ranking", () => {
  it("ranks the biggest positive edge first", () => {
    const mk = (id: string, edge: number): ValueGap => ({
      id, sport: "basketball", kind: "player", label: id, match: "A vs B",
      stat: "pts", statLabel: "Points", line: 20.5, side: "over", odds: 1.9,
      bookmaker: "Book", bookCount: 1, modelPct: 0.6, marketPct: 0.52, edge, ev: 0.14,
      quoteAgeSec: 30, quoteAt: null, live: false, experimental: false,
    });
    const ranked = rankValueGaps([mk("small", 0.02), mk("big", 0.12), mk("mid", 0.05)]);
    expect(ranked.map((g) => g.id)).toEqual(["big", "mid", "small"]);
  });
});
