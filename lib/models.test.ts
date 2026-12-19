import { describe, it, expect } from "vitest";
import { clamp, sigmoid, poissonPmf, bisect, mean, stdev } from "./math";
import { footballVerdict, type HistStat } from "./football";
import { eloBucket } from "./football";
import { americanToDecimal, impliedFromAmerican, decimalToAmerican, pct } from "./format";

const hist = (n: number, rate: number, consistency: number): HistStat => ({
  hit: Math.round(n * rate),
  n,
  rate,
  consistency,
  seasons: [{ season: "2025", n, hits: Math.round(n * rate), rate }],
});

describe("math", () => {
  it("clamps within bounds", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-2, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });

  it("sigmoid is a proper probability, 0.5 at 0", () => {
    expect(sigmoid(0)).toBeCloseTo(0.5, 12);
    expect(sigmoid(3)).toBeCloseTo(0.9525741268224334, 10);
    expect(sigmoid(6)).toBeGreaterThan(0.99);
    expect(sigmoid(-3)).toBeLessThan(0.05);
  });

  it("poisson pmf covers goal counts 0-8 (score matrix cap) and is exact at known points", () => {
    let total = 0;
    for (let k = 0; k <= 8; k++) total += poissonPmf(k, 0.8);
    expect(total).toBeGreaterThan(0.9999); // negligible tail for low-scoring goal rates
    expect(poissonPmf(0, 2.7)).toBeCloseTo(Math.exp(-2.7), 10);
    expect(poissonPmf(3, 1.5)).toBeCloseTo(0.1255108606, 6);
    expect(poissonPmf(9, 2.7)).toBe(0); // capped beyond goal range by design
    expect(poissonPmf(-1, 2.7)).toBe(0);
  });

  it("bisect solves monotone equations", () => {
    const x = bisect((y) => y * y, 0, 10, 4);
    expect(x).toBeCloseTo(2, 4);
  });

  it("mean and stdev match known values", () => {
    expect(mean([2, 4, 6])).toBe(4);
    expect(stdev([2, 4, 6])).toBeCloseTo(2, 10);
  });
});

describe("eloBucket", () => {
  it("buckets by magnitude with correct side", () => {
    expect(eloBucket(30)).toBe("even");
    expect(eloBucket(-30)).toBe("even");
    expect(eloBucket(100)).toBe("home_50_150");
    expect(eloBucket(-200)).toBe("away_150_300");
    expect(eloBucket(350)).toBe("home_300p");
  });
});

describe("footballVerdict", () => {
  it("avoids near-impossible probabilities", () => {
    expect(footballVerdict(0.08, null)).toBe("avoid");
  });
  it("gives green only when history confirms and model is not far above it", () => {
    expect(footballVerdict(0.7, hist(100, 0.68, 80))).toBe("green");
    expect(footballVerdict(0.7, hist(20, 0.9, 90))).not.toBe("green"); // too few samples
  });
  it("flags a trap when the model far outruns history", () => {
    expect(footballVerdict(0.9, hist(100, 0.6, 90))).toBe("trap");
  });
  it("leans on model probability alone without history", () => {
    expect(footballVerdict(0.7, null)).toBe("lean");
    expect(footballVerdict(0.5, null)).toBe("neutral");
  });
});

describe("odds formatting", () => {
  it("converts american to decimal both directions", () => {
    expect(americanToDecimal("+150")).toBeCloseTo(2.5);
    expect(americanToDecimal(-200)).toBeCloseTo(1.5);
    expect(americanToDecimal("0")).toBeNull();
    expect(americanToDecimal("")).toBeNull();
    expect(americanToDecimal(null)).toBeNull();
  });
  it("implied probability is the reciprocal of decimal", () => {
    expect(impliedFromAmerican("+150")).toBeCloseTo(1 / 2.5, 12);
  });
  it("decimal to american round-trips", () => {
    expect(decimalToAmerican(2.5)).toBe("+150");
    expect(decimalToAmerican(1.5)).toBe("-200");
    expect(decimalToAmerican(1)).toBe("—");
  });
  it("pct handles null and formats", () => {
    expect(pct(null)).toBe("—");
    expect(pct(0.982, 1)).toBe("98.2%");
  });
});

