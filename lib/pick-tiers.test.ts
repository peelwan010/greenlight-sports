import { describe, expect, it } from "vitest";
import {
  PICK_PRICE_MAX_AGE_MS,
  hasFreshRealPrice,
  isFreshPrice,
  pickEdge,
  requireFreshPriceForGreen,
  sortByEdgeDesc,
  tierForEdge,
} from "./pick-tiers";

describe("pick tiers and fresh price", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");

  it("ranks greens by edge in best/mid/weak tiers", () => {
    expect(tierForEdge(0.08)).toBe("BEST");
    expect(tierForEdge(0.06)).toBe("BEST");
    expect(tierForEdge(0.05)).toBe("MID");
    expect(tierForEdge(0.03)).toBe("MID");
    expect(tierForEdge(0.02)).toBe("WEAK");
    expect(tierForEdge(-0.05)).toBe("WEAK");
    expect(tierForEdge(null)).toBe("WEAK");
  });

  it("sorts picks by edge, not by raw chance", () => {
    const picks = [
      { id: "high-chance-low-edge", prob: 0.9, edge: 0.01 },
      { id: "lower-chance-high-edge", prob: 0.62, edge: 0.09 },
      { id: "mid", prob: 0.7, edge: 0.04 },
    ];
    expect(sortByEdgeDesc(picks, (p) => p.edge).map((p) => p.id)).toEqual([
      "lower-chance-high-edge",
      "mid",
      "high-chance-low-edge",
    ]);
  });

  it("computes edge only against the no-vig market probability", () => {
    expect(pickEdge(0.6, 2, 0.52)).toBeCloseTo(0.08);
    expect(pickEdge(0.6, 2)).toBeNull();
    expect(pickEdge(0.6, 2, null)).toBeNull();
    expect(pickEdge(0.6, null, 0.52)).toBeNull();
  });

  it("accepts only a real, verified and fresh price", () => {
    const fresh = new Date(now - 5 * 60_000).toISOString();
    const stale = new Date(now - PICK_PRICE_MAX_AGE_MS - 1).toISOString();
    expect(isFreshPrice(2.1, fresh, now)).toBe(true);
    expect(isFreshPrice(2.1, stale, now)).toBe(false);
    expect(isFreshPrice(2.1, fresh, now + PICK_PRICE_MAX_AGE_MS)).toBe(false);
    expect(isFreshPrice(null, fresh, now)).toBe(false);
    expect(isFreshPrice(1, fresh, now)).toBe(false);
    expect(isFreshPrice(2.1, null, now)).toBe(false);
    expect(hasFreshRealPrice({ odds: 2.1, verified: false, quotedAt: fresh, nowMs: now })).toBe(false);
    expect(hasFreshRealPrice({ odds: 2.1, verified: true, quotedAt: fresh, nowMs: now })).toBe(true);
  });

  it("downgrades green without a fresh verified price to lean", () => {
    const fresh = new Date(now - 5 * 60_000).toISOString();
    expect(requireFreshPriceForGreen("green", { odds: 2.1, verified: true, quotedAt: fresh, nowMs: now })).toBe("green");
    expect(requireFreshPriceForGreen("green", { odds: 2.1, verified: false, quotedAt: fresh, nowMs: now })).toBe("lean");
    expect(requireFreshPriceForGreen("green", { odds: 2.1, verified: true, quotedAt: null, nowMs: now })).toBe("lean");
    expect(requireFreshPriceForGreen("green", { odds: null, verified: true, quotedAt: fresh, nowMs: now })).toBe("lean");
    expect(requireFreshPriceForGreen("lean", { odds: 2.1, verified: true, quotedAt: fresh, nowMs: now })).toBe("lean");
  });
});
