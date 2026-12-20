import { describe, expect, it } from "vitest";
import { isStrongTip, strongTips } from "./tip-stats";

describe("strong tip filtering", () => {
  it("keeps only green (Strong) verdicts and drops medium/low/avoid tips", () => {
    const tips = [
      { verdict: "green", id: 1 },
      { verdict: "lean", id: 2 },
      { verdict: "neutral", id: 3 },
      { verdict: "trap", id: 4 },
      { verdict: "avoid", id: 5 },
      { verdict: "green", id: 6 },
    ];
    expect(strongTips(tips).map((t) => t.id)).toEqual([1, 6]);
  });

  it("treats missing verdict as not strong", () => {
    expect(isStrongTip({})).toBe(false);
    expect(isStrongTip({ verdict: null })).toBe(false);
    expect(isStrongTip({ verdict: "green" })).toBe(true);
  });
});
