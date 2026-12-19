import { describe, expect, it } from "vitest";
import { inPlayBasketball, inPlayFootball } from "./live";

describe("inPlayFootball", () => {
  it("sums to one and favours the stronger side pre-match", () => {
    const pre = inPlayFootball({ lh: 1.6, la: 1.0, homeScore: 0, awayScore: 0, minute: 0 });
    expect(pre.home + pre.draw + pre.away).toBeCloseTo(1, 6);
    expect(pre.home).toBeGreaterThan(pre.away);
  });

  it("raises home win probability after a goal and more as time runs out", () => {
    const level = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 0, awayScore: 0, minute: 60 });
    const leading = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 1, awayScore: 0, minute: 60 });
    const lateLeading = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 1, awayScore: 0, minute: 85 });
    expect(leading.home).toBeGreaterThan(level.home);
    expect(lateLeading.home).toBeGreaterThan(leading.home);
    expect(lateLeading.draw).toBeLessThan(leading.draw);
  });

  it("drops the home side after a red card and reacts to the trailing scoreline", () => {
    const base = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 0, awayScore: 0, minute: 30 });
    const red = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 0, awayScore: 0, minute: 30, redHome: 1 });
    const chasing = inPlayFootball({ lh: 1.4, la: 1.2, homeScore: 0, awayScore: 1, minute: 30 });
    expect(red.home).toBeLessThan(base.home);
    expect(chasing.away).toBeGreaterThan(base.away);
  });
});

describe("inPlayBasketball", () => {
  it("moves win probability with the lead and the clock", () => {
    const args = { predMargin: 4, predTotal: 224, sigmaMargin: 11, homeScore: 0, awayScore: 0 };
    const pre = inPlayBasketball({ ...args, elapsedFraction: 0 });
    const earlyLead = inPlayBasketball({ ...args, homeScore: 20, awayScore: 10, elapsedFraction: 0.2 });
    const lateLead = inPlayBasketball({ ...args, homeScore: 100, awayScore: 90, elapsedFraction: 0.9 });
    expect(pre.home + pre.away).toBeCloseTo(1, 6);
    expect(earlyLead.home).toBeGreaterThan(pre.home);
    expect(lateLead.home).toBeGreaterThan(earlyLead.home);
    expect(lateLead.projectedTotal).toBeLessThan(earlyLead.projectedTotal + 200);
  });

  it("never returns impossible probabilities or a projected score below the current score", () => {
    const blowout = inPlayBasketball({ predMargin: 0, predTotal: 220, sigmaMargin: 11, homeScore: 90, awayScore: 50, elapsedFraction: 0.8 });
    expect(blowout.home).toBeGreaterThan(0.9);
    expect(blowout.home).toBeLessThanOrEqual(0.995);
    expect(blowout.projectedHome).toBeGreaterThanOrEqual(90);
    expect(blowout.projectedAway).toBeGreaterThanOrEqual(50);
  });
});
