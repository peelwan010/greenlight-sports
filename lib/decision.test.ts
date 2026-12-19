import { describe, it, expect } from "vitest";
import { evaluateOpportunity, rankOpportunities, type OpportunityInput } from "./decision";

const base: OpportunityInput = {
  id: "x",
  sport: "football",
  league: "EPL",
  kickoff: "2026-12-20T15:00:00Z",
  match: "A vs B",
  market: "Match result",
  selection: "A to win",
  rawProb: 0.55,
  calibratedProb: 0.5,
  quote: { best: 2.2, provider: "Book A" },
  reliability: { level: "validated", label: "history", n: 200, hitRate: 0.52 },
  dataQuality: 1,
};

describe("decision layer", () => {
  it("calls BET only when the best price beats fair probability beyond uncertainty", () => {
    const o = evaluateOpportunity(base);
    expect(o.decision).toBe("BET");
    expect(o.ev).toBeCloseTo(0.1, 6);
    expect(o.stakePct).toBeGreaterThan(0);
    expect(o.stakePct).toBeLessThanOrEqual(0.05);
  });

  it("returns NO BET when there is no real price", () => {
    const o = evaluateOpportunity({ ...base, quote: null });
    expect(o.decision).toBe("NO BET");
    expect(o.ev).toBeNull();
    expect(o.stakePct).toBe(0);
    expect(o.reasons.join(" ")).toMatch(/No real price/i);
  });

  it("returns NO BET when the price does not beat fair value", () => {
    const o = evaluateOpportunity({ ...base, quote: { best: 1.9 } });
    expect(o.decision).toBe("NO BET");
    expect(o.stakePct).toBe(0);
  });

  it("returns NO BET for untested markets and for unvalidated gap lift", () => {
    const untested = evaluateOpportunity({ ...base, reliability: { level: "untested", label: "none", n: null, hitRate: null } });
    expect(untested.decision).toBe("NO BET");
    const gap = evaluateOpportunity({ ...base, flags: ["gap-unvalidated"] });
    expect(gap.decision).toBe("NO BET");
  });

  it("returns NO BET when data quality is low", () => {
    const o = evaluateOpportunity({ ...base, dataQuality: 0.4 });
    expect(o.decision).toBe("NO BET");
  });

  it("returns LEAN for a small positive edge", () => {
    const o = evaluateOpportunity({ ...base, calibratedProb: 0.5, quote: { best: 2.08 } });
    expect(o.decision).toBe("LEAN");
    expect(o.stakePct).toBe(0);
  });

  it("ranks BET before LEAN before NO BET", () => {
    const bet = evaluateOpportunity(base);
    const no = evaluateOpportunity({ ...base, id: "no", quote: null });
    const lean = evaluateOpportunity({ ...base, id: "lean", calibratedProb: 0.5, quote: { best: 2.08 } });
    const ranked = rankOpportunities([no, lean, bet]);
    expect(ranked.map((o) => o.decision)).toEqual(["BET", "LEAN", "NO BET"]);
  });
});
