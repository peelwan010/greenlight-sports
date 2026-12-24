import { describe, it, expect, vi, afterEach } from "vitest";
import {
  normalizeAvailability, availabilityWeight, parseAvailability, parseRosterInjuries,
  lineupFromRosters, restFromDates, makeTeamIntel, summarizeAvailability,
  buildBasketballIntel, buildSoccerIntel, soccerLastDates, type AvailabilityPlayer,
} from "./intel";
import { espnJson, resetEspnResilience } from "./espn";
import { summariseRefresh } from "./refresh";
import { availabilityImpact, nbaSchedulePoints, regressTeamFactor } from "./basketball";
import { footballAvailabilityImpact, restPenalty } from "./football";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("availability parsing", () => {
  it("maps ESPN status strings to the right severity", () => {
    expect(normalizeAvailability("Out")).toBe("out");
    expect(normalizeAvailability("Injured Reserve")).toBe("out");
    expect(normalizeAvailability("Suspended")).toBe("out");
    expect(normalizeAvailability("Doubtful")).toBe("doubtful");
    expect(normalizeAvailability("Questionable")).toBe("questionable");
    expect(normalizeAvailability("Day-To-Day")).toBe("questionable");
    expect(normalizeAvailability("Game-Time Decision")).toBe("questionable");
    expect(normalizeAvailability("Probable")).toBe("probable");
    expect(normalizeAvailability("Active")).toBe("available");
    expect(normalizeAvailability("")).toBe("questionable");
  });

  it("weights statuses by likelihood of missing time", () => {
    expect(availabilityWeight("out")).toBe(1);
    expect(availabilityWeight("doubtful")).toBe(0.75);
    expect(availabilityWeight("questionable")).toBe(0.5);
    expect(availabilityWeight("probable")).toBe(0.15);
    expect(availabilityWeight("available")).toBe(0);
  });

  it("dedupes by id keeping the worst status and sorts out first", () => {
    const players = parseAvailability([
      { athlete: { id: "1", displayName: "Ben Player", position: { abbreviation: "F" } }, status: "Probable" },
      { athlete: { id: "1", displayName: "Ben Player", position: { abbreviation: "F" } }, status: "Out" },
      { athlete: { id: "2", displayName: "Alex Starter", position: { abbreviation: "M" } }, status: "Questionable" },
      { athlete: { id: "3", displayName: "Fit Guy", position: { abbreviation: "D" } }, status: "Active" },
      "Doubtful",
    ]);
    expect(players.map((p) => p.name)).toEqual(["Ben Player", "Alex Starter"]);
    expect(players.map((p) => p.status)).toEqual(["out", "questionable"]);
    expect(players[0].pos).toBe("F");
  });

  it("reads roster injury arrays", () => {
    const players = parseRosterInjuries({
      athletes: [
        { id: "9", displayName: "Sam Striker", position: { abbreviation: "F" }, injuries: [{ status: "Out", details: { type: "Knee" } }] },
        { id: "10", displayName: "Calm Keeper", position: { abbreviation: "G" }, injuries: [] },
      ],
    });
    expect(players).toHaveLength(1);
    expect(players[0]).toMatchObject({ id: "9", name: "Sam Striker", pos: "F", status: "out", note: "Knee" });
  });
});

describe("lineups and rest", () => {
  const roster = (teamId: string, starters: number) => ({
    team: { id: teamId, abbreviation: "AAA" },
    roster: Array.from({ length: starters }, (_, i) => ({
      athlete: { displayName: `Player ${i}`, position: { abbreviation: "M" } },
      starter: i < starters,
    })),
  });

  it("requires 11 starters for a confirmed soccer lineup", () => {
    const ten = lineupFromRosters([roster("1", 10)], "1");
    expect(ten.status).toBe("not_announced");
    expect(ten.lineup).toEqual([]);
    const eleven = lineupFromRosters([roster("1", 11)], "1");
    expect(eleven.status).toBe("confirmed");
    expect(eleven.lineup).toHaveLength(11);
  });

  it("matches the roster block by team id, then abbreviation", () => {
    const byId = lineupFromRosters([roster("2", 11)], "2");
    expect(byId.status).toBe("confirmed");
    const byAbbr = lineupFromRosters([roster("999", 11)], "other", "AAA");
    expect(byAbbr.status).toBe("confirmed");
    expect(lineupFromRosters([], "1").status).toBe("not_announced");
  });

  it("computes rest days, congestion and ignores future dates", () => {
    const kickoff = "2026-12-18T15:00:00.000Z";
    const busy = restFromDates("AAA", [
      "2026-12-17T15:00:00.000Z",
      "2026-12-14T15:00:00.000Z",
      "2026-12-10T15:00:00.000Z",
      "2026-12-03T15:00:00.000Z",
      "2026-12-25T15:00:00.000Z",
    ], kickoff);
    expect(busy.restDays).toBe(1);
    expect(busy.matchesLast14).toBe(3);
    expect(busy.congestion).toBe("busy");
    expect(busy.restLabel).toContain("back-to-back");

    const none = restFromDates("AAA", [], kickoff);
    expect(none).toMatchObject({ restDays: null, matchesLast14: 0, congestion: "unknown" });
    expect(none.restLabel).toBe("No recent match date published");
  });

  it("classifies back-to-back, short turnaround and very busy runs", () => {
    const kickoff = "2026-12-18T15:00:00.000Z";
    expect(restFromDates("A", ["2026-12-18T09:00:00.000Z"], kickoff).restDays).toBe(0);
    expect(restFromDates("A", ["2026-12-16T15:00:00.000Z"], kickoff).restDays).toBe(2);
    expect(restFromDates("A", ["2026-12-15T15:00:00.000Z"], kickoff).restDays).toBe(3);
    const veryBusy = restFromDates("A", [
      "2026-12-17T15:00:00.000Z", "2026-12-15T15:00:00.000Z",
      "2026-12-12T15:00:00.000Z", "2026-12-08T15:00:00.000Z",
    ], kickoff);
    expect(veryBusy.matchesLast14).toBe(4);
    expect(veryBusy.congestion).toBe("very_busy");
  });
});

describe("intel builders", () => {
  it("builds basketball intel from summary injury blocks per team", () => {
    const intel = buildBasketballIntel({
      summary: {
        injuries: [
          { team: { abbreviation: "BOS" }, injuries: [{ athlete: { id: "1", displayName: "Jayson Star", position: { abbreviation: "F" } }, status: "Out" }] },
          { team: { abbreviation: "NYK" }, injuries: [{ athlete: { id: "2", displayName: "Bench Guard", position: { abbreviation: "G" } }, status: "Questionable" }] },
        ],
      },
      home: { abbr: "BOS", teamId: "2" },
      away: { abbr: "NYK", teamId: "18" },
      kickoff: "2026-12-18T15:00:00.000Z",
      homeDates: ["2026-12-17T15:00:00.000Z"],
      awayDates: [],
    });
    expect(intel.home.out.map((p) => p.name)).toEqual(["Jayson Star"]);
    expect(intel.away.questionable.map((p) => p.name)).toEqual(["Bench Guard"]);
    expect(intel.home.restDays).toBe(1);
    expect(intel.away.restDays).toBeNull();
  });

  it("prefers ESPN last-five dates over fallback and falls back when empty", () => {
    const summary = {
      lastFiveGames: [
        { team: { id: "10", abbreviation: "HOM" }, events: [{ gameDate: "2026-12-16T20:00:00.000Z" }] },
      ],
    };
    expect(soccerLastDates(summary, "10", "HOM", ["2026-01-01"])).toEqual(["2026-12-16T20:00:00.000Z"]);
    expect(soccerLastDates({ lastFiveGames: [] }, "10", "HOM", ["2026-01-01"])).toEqual(["2026-01-01"]);
  });

  it("builds soccer intel from lineups, injuries and schedule", () => {
    const intel = buildSoccerIntel({
      summary: {
        rosters: [
          {
            team: { id: "10", abbreviation: "HOM" },
            roster: Array.from({ length: 11 }, (_, i) => ({ athlete: { displayName: `H${i}`, position: { abbreviation: "M" } }, starter: true })),
          },
        ],
        lastFiveGames: [{ team: { id: "10" }, events: [{ gameDate: "2026-12-15T20:00:00.000Z" }] }],
      },
      home: { abbr: "HOM", teamId: "10" },
      away: { abbr: "AWY", teamId: "20" },
      kickoff: "2026-12-18T15:00:00.000Z",
      homeDates: [],
      awayDates: [],
      homeInjuries: [],
      awayInjuries: [],
    });
    expect(intel.home.lineupStatus).toBe("confirmed");
    expect(intel.home.lineup).toHaveLength(11);
    expect(intel.home.restDays).toBe(2);
    expect(intel.away.lineupStatus).toBe("not_announced");
    expect(intel.away.restDays).toBeNull();
  });
});

describe("availability and rest adjustments", () => {
  const inj = (id: string, name: string, status: AvailabilityPlayer["status"], pos = "F"): AvailabilityPlayer => ({
    id, name, pos, status, note: null,
  });

  it("removes an injured football forward's output and scales by status", () => {
    const out = footballAvailabilityImpact(makeTeamIntel({ team: "HOM", injuries: [inj("1", "Striker", "out", "F")] }));
    expect(out.attackDrop).toBeCloseTo(0.025, 5);
    const q = footballAvailabilityImpact(makeTeamIntel({ team: "HOM", injuries: [inj("1", "Striker", "questionable", "ST")] }));
    expect(q.attackDrop).toBeCloseTo(0.0125, 5);
    const keeper = footballAvailabilityImpact(makeTeamIntel({ team: "HOM", injuries: [inj("2", "Keeper", "out", "GK")] }));
    expect(keeper.defenseDrop).toBeCloseTo(0.03, 5);
  });

  it("caps football rest penalty at 5 points and rewards rest", () => {
    expect(restPenalty(makeTeamIntel({ team: "HOM" }))).toBe(0);
    const congestion = restFromDates("HOM", [
      "2026-12-17T15:00:00.000Z", "2026-12-15T15:00:00.000Z",
      "2026-12-12T15:00:00.000Z", "2026-12-08T15:00:00.000Z",
    ], "2026-12-18T15:00:00.000Z");
    const tired = makeTeamIntel({ team: "HOM", rest: congestion });
    expect(restPenalty(tired)).toBeCloseTo(0.04, 5);
    const fresh = makeTeamIntel({ team: "HOM", rest: restFromDates("HOM", ["2026-12-12T15:00:00.000Z"], "2026-12-18T15:00:00.000Z") });
    expect(restPenalty(fresh)).toBe(0);
  });

  it("shrinks small-sample NBA efficiency factors toward league average", () => {
    expect(regressTeamFactor(1.2, 0)).toBe(1);
    expect(regressTeamFactor(1.2, 60)).toBeGreaterThan(regressTeamFactor(1.2, 5));
    expect(regressTeamFactor(1.2, 60)).toBeLessThan(1.2);
  });

  it("models NBA back-to-back fatigue, rest freshness and Denver altitude", () => {
    const b2b = makeTeamIntel({ team: "BOS", rest: { restDays: 0, matchesLast14: 3, congestion: "normal", restLabel: "back-to-back" } });
    const rested = makeTeamIntel({ team: "BOS", rest: { restDays: 3, matchesLast14: 3, congestion: "normal", restLabel: "rested" } });
    expect(nbaSchedulePoints(b2b, "BOS", "BOS")).toBeLessThan(nbaSchedulePoints(rested, "BOS", "BOS"));
    const denverHome = makeTeamIntel({ team: "DEN", rest: { restDays: 2, matchesLast14: 3, congestion: "normal", restLabel: "normal" } });
    const visitor = makeTeamIntel({ team: "BOS", rest: { restDays: 2, matchesLast14: 3, congestion: "normal", restLabel: "normal" } });
    expect(nbaSchedulePoints(denverHome, "DEN", "DEN")).toBeGreaterThan(nbaSchedulePoints(visitor, "DEN", "BOS"));
  });

  it("cuts basketball team points for an out star and caps the loss", () => {
    const roster = Array.from({ length: 8 }, (_, i) => ({
      id: String(i), name: `Player ${i}`, min: 34 - i * 2, ppg: 26 - i * 2,
    }));
    const intel = makeTeamIntel({ team: "BOS", injuries: [inj("0", "Player 0", "out", "F")] });
    const impact = availabilityImpact(intel, roster);
    expect(impact.replacement).toBe(13);
    expect(impact.missingPoints).toBe(13);
    expect(impact.missingMinutes).toBe(34);
  });

  it("applies a small penalty for an unknown player flagged out", () => {
    const roster = Array.from({ length: 8 }, (_, i) => ({
      id: String(i), name: `Player ${i}`, min: 30 - i * 2, ppg: 20 - i * 2,
    }));
    const impact = availabilityImpact(makeTeamIntel({ team: "BOS", injuries: [inj("99", "Unknown Bench", "out")] }), roster);
    expect(impact.missingPoints).toBe(0.8);
    expect(impact.missingMinutes).toBe(0);
  });

  it("summarises team news in plain language", () => {
    expect(summarizeAvailability(makeTeamIntel({ team: "HOM" }))).toBe("no players flagged out or doubtful");
    const team = makeTeamIntel({ team: "HOM", injuries: [inj("1", "A", "out"), inj("2", "B", "doubtful"), inj("3", "C", "probable")] });
    expect(summarizeAvailability(team)).toBe("1 out (A); 1 doubtful (B); 1 probable");
  });
});

describe("espnJson retry and last-good fallback", () => {
  const jsonRes = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("retries once after a failed response and returns the second result", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonRes({ error: "down" }, 503))
      .mockResolvedValueOnce(jsonRes({ events: [1] }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(espnJson("https://example.test/retry-ok")).resolves.toEqual({ events: [1] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns null when both attempts fail and nothing was cached", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(espnJson("https://example.test/never-worked")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves the last good response when a later refresh fails", async () => {
    const url = "https://example.test/last-good";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonRes({ events: ["cached"] }))
      .mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(espnJson(url)).resolves.toEqual({ events: ["cached"] });
    await expect(espnJson(url, true)).resolves.toEqual({ events: ["cached"] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports a failed refresh without advancing the last successful timestamp", async () => {
    resetEspnResilience();
    vi.useFakeTimers();
    const firstAt = new Date("2026-12-22T10:00:00.000Z");
    vi.setSystemTime(firstAt);
    const url = "https://example.test/refresh-timestamp";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonRes({ events: "ok" })));
    await espnJson(url);
    const firstInfo = summariseRefresh([url], firstAt);
    expect(firstInfo).toEqual({
      status: "success",
      attemptedAt: firstAt.toISOString(),
      lastSuccessAt: firstAt.toISOString(),
    });

    const failedAt = new Date("2026-12-22T10:05:00.000Z");
    vi.setSystemTime(failedAt);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await espnJson(url, true);
    const failedInfo = summariseRefresh([url], failedAt);
    expect(failedInfo.status).toBe("failed");
    expect(failedInfo.attemptedAt).toBe(failedAt.toISOString());
    expect(failedInfo.lastSuccessAt).toBe(firstAt.toISOString());
    vi.useRealTimers();
    resetEspnResilience();
  });

  it("counts a cached provider response as partial when another provider fails", async () => {
    resetEspnResilience();
    vi.useFakeTimers();
    const at = new Date("2026-12-22T11:00:00.000Z");
    vi.setSystemTime(at);
    const okUrl = "https://example.test/cached-ok";
    const badUrl = "https://example.test/cached-bad";
    vi.stubGlobal("fetch", vi.fn(url => {
      if (String(url).includes("cached-ok")) return Promise.resolve(jsonRes({ ok: true }));
      return Promise.reject(new Error("offline"));
    }));
    await espnJson(okUrl);
    await espnJson(badUrl, true);
    const info = summariseRefresh([okUrl, badUrl], at, new Set([okUrl]));
    expect(info.status).toBe("partial");
    expect(info.lastSuccessAt).toBe(at.toISOString());
    vi.useRealTimers();
    resetEspnResilience();
  });
});
