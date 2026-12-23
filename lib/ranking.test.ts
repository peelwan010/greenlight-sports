import { describe, it, expect } from "vitest";
import { rankTopPicks } from "./opportunities";
import type { Opportunity } from "./decision";

function pick(partial: Partial<Opportunity>): Opportunity {
  return {
    id: partial.id ?? Math.random().toString(36), sport: partial.sport ?? "football", league: "L", kickoff: "2026-12-24T15:00:00Z",
    match: partial.match ?? "A vs B", player: null, market: "Total", selection: "Over 2.5", rawProb: 0.55, calibratedProb: 0.55, fairProb: 0.55,
    fairOdds: 1.8, odds: 2.0, american: "+100", provider: "P", originalOdds: null, quoteTimestamp: null, implied: 0.5, marketProb: 0.5,
    ev: 0.1, edge: 0.05, conservativeProb: 0.52, conservativeEv: 0.04, uncertainty: 0.03,
    movement: { delta: null, direction: "flat" }, reliability: { level: "established", n: 120, hitRate: 0.55, reason: "" },
    dataQuality: 0.9, score: 0.05, decision: "POTENTIAL", kellyFraction: 0, stakePct: 0, reasons: [], risks: [], flags: [],
    ...partial,
  } as Opportunity;
}

describe("rankTopPicks", () => {
  it("puts STRONG decisions before POTENTIAL and excludes WATCHLIST", () => {
    const list = [
      pick({ id: "p1", decision: "POTENTIAL", ev: 0.2, conservativeEv: 0.15 }),
      pick({ id: "s1", decision: "STRONG", ev: 0.08, conservativeEv: 0.05 }),
      pick({ id: "w1", decision: "WATCHLIST", ev: 0.3, conservativeEv: 0.2 }),
    ];
    const ranked = rankTopPicks(list, 5);
    expect(ranked.map((o) => o.id)).not.toContain("w1");
    expect(ranked[0].id).toBe("s1");
  });
  it("caps picks per match and prefers cautious edge with evidence", () => {
    const list = [
      pick({ id: "a1", match: "A vs B" }), pick({ id: "a2", match: "A vs B" }), pick({ id: "a3", match: "A vs B" }),
      pick({ id: "b1", match: "B vs C" }),
      pick({ id: "c1", match: "C vs D", sport: "basketball", conservativeEv: 0.01 }),
    ];
    const ranked = rankTopPicks(list, 4);
    expect(ranked.filter((o) => o.match === "A vs B").length).toBeLessThanOrEqual(2);
    expect(ranked.findIndex((o) => o.id === "a1")).toBeLessThan(ranked.findIndex((o) => o.id === "c1"));
  });
});
