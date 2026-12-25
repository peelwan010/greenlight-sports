import { describe, expect, it } from "vitest";
import { americanToDecimal } from "./format";
import { parseEspnOdds } from "./espn";

function competition(odds: unknown[]) {
  return { odds };
}

const closeOnlyBook = {
  provider: { name: "DraftKings" },
  details: "DraftKings",
  overUnder: 213.5,
  moneyline: {
    home: { open: { odds: "+150" }, close: { odds: "+170" } },
    away: { open: { odds: "-175" }, close: { odds: "-200" } },
  },
  total: {
    over: { open: { line: "213.5", odds: "-110" }, close: { line: "213.5", odds: "-115" } },
    under: { open: { line: "213.5", odds: "-110" }, close: { line: "213.5", odds: "-105" } },
  },
  pointSpread: {
    home: { open: { line: "+5.5", odds: "-110" }, close: { line: "+5.5", odds: "-108" } },
    away: { open: { line: "-5.5", odds: "-110" }, close: { line: "-5.5", odds: "-112" } },
  },
};

const legacyCurrentBook = {
  provider: { name: "DraftKings" },
  overUnder: 220.5,
  moneyline: {
    home: { current: { odds: "-130" } },
    away: { current: { odds: "+110" } },
  },
  total: {
    over: { current: { line: "220.5", odds: "-105" } },
    under: { current: { line: "220.5", odds: "-115" } },
  },
  pointSpread: {
    home: { current: { line: "-2.5", odds: "-110" } },
    away: { current: { line: "+2.5", odds: "-110" } },
  },
};

describe("parseEspnOdds", () => {
  it("reads prices when ESPN only returns open and close snapshots", () => {
    const p = parseEspnOdds(competition([closeOnlyBook]));
    expect(p).not.toBeNull();
    expect(p!.home).toBe(americanToDecimal("+170"));
    expect(p!.away).toBe(americanToDecimal("-200"));
    expect(p!.totalLine).toBe(213.5);
    expect(p!.overOdds).toBe(americanToDecimal("-115"));
    expect(p!.underOdds).toBe(americanToDecimal("-105"));
    expect(p!.spreadHomeLine).toBe(5.5);
    expect(p!.spreadAwayLine).toBe(-5.5);
    expect(p!.spreadHomeOdds).toBe(americanToDecimal("-108"));
    expect(p!.spreadAwayOdds).toBe(americanToDecimal("-112"));
    expect(p!.bookCount).toBe(1);
    expect(p!.best?.home?.odds).toBe(americanToDecimal("+170"));
    expect(p!.closing?.home).toBe(americanToDecimal("+170"));
    expect(p!.opening?.home).toBe(americanToDecimal("+150"));
  });

  it("still prefers a live current block over closing snapshots", () => {
    const book = {
      ...legacyCurrentBook,
      moneyline: {
        home: { current: { odds: "-130" }, close: { odds: "-150" } },
        away: { current: { odds: "+110" }, close: { odds: "+130" } },
      },
    };
    const p = parseEspnOdds(competition([book]));
    expect(p!.home).toBe(americanToDecimal("-130"));
    expect(p!.away).toBe(americanToDecimal("+110"));
    expect(p!.totalLine).toBe(220.5);
    expect(p!.overOdds).toBe(americanToDecimal("-105"));
    expect(p!.spreadHomeLine).toBe(-2.5);
    expect(p!.bookCount).toBe(1);
  });

  it("returns null when the competition has no odds block", () => {
    expect(parseEspnOdds(competition([]))).toBeNull();
  });

  it("keeps best spread prices from every book on the same spread line", () => {
    const bookA = {
      provider: { name: "Book A" },
      pointSpread: {
        home: { current: { line: "-2.5", odds: "-110" } },
        away: { current: { line: "+2.5", odds: "-110" } },
      },
    };
    const bookB = {
      provider: { name: "Book B" },
      pointSpread: {
        home: { current: { line: "-2.5", odds: "-105" } },
        away: { current: { line: "+2.5", odds: "-115" } },
      },
    };
    const p = parseEspnOdds(competition([bookA, bookB]));
    expect(p!.best?.spreadHomeOdds?.odds).toBe(americanToDecimal("-105"));
    expect(p!.best?.spreadHomeOdds?.provider).toBe("Book B");
    expect(p!.best?.spreadAwayOdds?.odds).toBe(americanToDecimal("-110"));
    expect(p!.best?.spreadAwayOdds?.provider).toBe("Book A");
  });
});
