import { describe, it, expect } from "vitest";
import { evaluateOpportunity, rankOpportunities, type OpportunityInput } from "./decision";

const fresh = () => new Date().toISOString();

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
  quote: { best: 2.2, provider: "Book A", original: "+120", noVigProb: 0.458, timestamp: fresh() },
  reliability: { level: "validated", label: "history", n: 200, hitRate: 0.52 },
  dataQuality: 1,
};

describe("decision layer", () => {
  it("calls STRONG only when the edge survives uncertainty and the market check", () => {
    const o = evaluateOpportunity({ ...base, calibratedProb: 0.56, quote: { ...base.quote!, noVigProb: 0.47 } });
    expect(o.decision).toBe("STRONG");
    expect(o.ev).toBeCloseTo(0.232, 6);
    expect(o.stakePct).toBeGreaterThan(0);
    expect(o.stakePct).toBeLessThanOrEqual(0.05);
  });

  it("calls POTENTIAL for a validated edge that is smaller after uncertainty", () => {
    const o = evaluateOpportunity(base);
    expect(o.decision).toBe("POTENTIAL");
    expect(o.ev).toBeCloseTo(0.1, 6);
    expect(o.stakePct).toBe(0);
  });

  it("scales expected value by the chance of a push while keeping win probabilities conditional", () => {
    const o = evaluateOpportunity({
      ...base,
      sport: "tennis",
      calibratedProb: 0.6,
      quote: { ...base.quote!, best: 2.0, noVigProb: 0.5 },
      pushProb: 0.1,
    });
    expect(o.ev).toBeCloseTo(0.18, 6);
    expect(o.edge).toBeCloseTo(0.1, 6);
    expect(o.reasons.some((r) => r.includes("10.0% chance at this line"))).toBe(true);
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

  it("returns WATCHLIST for a small positive edge", () => {
    const o = evaluateOpportunity({ ...base, calibratedProb: 0.5, quote: { ...base.quote!, best: 2.12 } });
    expect(o.decision).toBe("WATCHLIST");
    expect(o.stakePct).toBe(0);
  });

  it("rejects stale prices, out-of-range odds and implausible market gaps", () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const stale = evaluateOpportunity({ ...base, calibratedProb: 0.56, quote: { ...base.quote!, timestamp: old } });
    expect(stale.decision).toBe("NO BET");
    expect(stale.risks.join(" ")).toMatch(/too old/i);

    const longshot = evaluateOpportunity({ ...base, quote: { ...base.quote!, best: 351, noVigProb: 0.003 } });
    expect(longshot.decision).toBe("NO BET");
    expect(longshot.risks.join(" ")).toMatch(/odds look wrong/i);

    const mismatch = evaluateOpportunity({ ...base, calibratedProb: 0.75, quote: { ...base.quote!, best: 2.5, noVigProb: 0.2 } });
    expect(mismatch.decision).toBe("NO BET");
    expect(mismatch.risks.join(" ")).toMatch(/mapping error/i);
  });

  it("ranks STRONG before POTENTIAL before WATCHLIST before NO BET", () => {
    const strong = evaluateOpportunity({ ...base, id: "strong", calibratedProb: 0.56, quote: { ...base.quote!, noVigProb: 0.47 } });
    const potential = evaluateOpportunity({ ...base, id: "potential" });
    const watch = evaluateOpportunity({ ...base, id: "watch", quote: { ...base.quote!, best: 2.12 } });
    const no = evaluateOpportunity({ ...base, id: "no", quote: null });
    const ranked = rankOpportunities([no, watch, potential, strong]);
    expect(ranked.map((o) => o.decision)).toEqual(["STRONG", "POTENTIAL", "WATCHLIST", "NO BET"]);
  });
});
