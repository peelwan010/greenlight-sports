import { describe, it, expect } from "vitest";
import { computeGapProfile, gapNote, logStat } from "./basketball-gap";
import type { TeamIntel, AvailabilityStatus } from "./intel";

function row(date: string, min: number, pts: number, reb = 5, ast = 4, tpm = 2) {
  return [date, "OPP", min, pts, reb, ast, tpm];
}

function teamIntel(status: AvailabilityStatus | null): TeamIntel {
  const injuries = status
    ? [{ id: "a", name: "Star Player", pos: "F", status, note: null }]
    : [];
  return {
    team: "BOS", teamId: "1", injuries, out: status === "out" ? injuries : [], doubtful: status === "doubtful" ? injuries : [],
    questionable: status === "questionable" ? injuries : [], probable: status === "probable" ? injuries : [],
    lineupStatus: "not_announced", lineup: [], restDays: 1, matchesLast14: 2, congestion: "normal", restLabel: "1 day",
  };
}

const star = {
  id: "a", name: "Star Player", team: "BOS", min: 34, ppg: 28,
  logs26: Array.from({ length: 7 }, (_, i) => row(`2026-01-${String(i + 1).padStart(2, "0")}`, 34, 28)),
};
const starter = {
  id: "b", name: "Next Man Up", team: "BOS", min: 30, ppg: 17,
  logs26: Array.from({ length: 10 }, (_, i) => row(
    `2026-01-${String(i + 1).padStart(2, "0")}`,
    i < 7 ? 31 : 36,
    i < 7 ? 18 : 28,
    i < 7 ? 5 : 7,
    i < 7 ? 3 : 5,
    i < 7 ? 2 : 4,
  )),
};
const bench = { id: "c", name: "Deep Bench", team: "BOS", min: 8, ppg: 4, logs26: [] };
const roster = [star, starter, bench];

describe("basketball usage-gap engine", () => {
  it("reads PRA as points + rebounds + assists", () => {
    expect(logStat(row("2026-01-01", 30, 20, 6, 4), "pra")).toBe(30);
    expect(logStat(row("2026-01-01", 30, 20, 6, 4), "tpm")).toBe(2);
  });

  it("returns a neutral profile when nobody is missing", () => {
    const gap = computeGapProfile(starter, roster, teamIntel(null));
    expect(gap.factors).toEqual({ pts: 1, reb: 1, ast: 1, tpm: 1, pra: 1 });
    expect(gap.withoutLogs).toHaveLength(0);
  });

  it("measures the real with-him vs without-him scoring split", () => {
    const gap = computeGapProfile(starter, roster, teamIntel("out"));
    expect(gap.factors.pts).toBeGreaterThan(1.2);
    expect(gap.factors.reb).toBeGreaterThan(1);
    expect(gap.factors.ast).toBeGreaterThan(1);
    expect(gap.withoutLogs).toHaveLength(3);
    const pts = gap.contributions.find((c) => c.stat === "pts");
    expect(pts?.nWithout).toBe(3);
    expect(pts?.withoutMean).toBeCloseTo(28);
    expect(pts?.withMean).toBeCloseTo(18);
    expect(pts?.empiricalDelta).toBeGreaterThan(0.1);
  });

  it("keeps an out player's own profile neutral and ignores low-minute bench players", () => {
    expect(computeGapProfile(star, roster, teamIntel("out")).factors.pts).toBe(1);
    expect(computeGapProfile(bench, roster, teamIntel("out")).missing).toHaveLength(0);
  });

  it("weights questionable absences below confirmed outs", () => {
    const out = computeGapProfile(starter, roster, teamIntel("out"));
    const questionable = computeGapProfile(starter, roster, teamIntel("questionable"));
    const probable = computeGapProfile(starter, roster, teamIntel("probable"));
    expect(questionable.factors.pts).toBeGreaterThan(1);
    expect(questionable.factors.pts).toBeLessThan(out.factors.pts);
    expect(probable.factors.pts).toBe(1);
  });

  it("writes a plain-language reason with the actual sample and lift", () => {
    const gap = computeGapProfile(starter, roster, teamIntel("out"));
    const note = gapNote(gap, "pts", "Next Man Up");
    expect(note).toContain("Star Player is out");
    expect(note).toContain("Next Man Up averaged 28.0 points");
    expect(note).toContain("Star Player missed");
    expect(note).toContain("vs 18.0 with Star Player");
    expect(note).toContain("raised");
  });
});
