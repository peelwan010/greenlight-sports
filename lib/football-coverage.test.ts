import { afterEach, describe, expect, it, vi } from "vitest";
import football from "../data/football.json";
import { competitionByEspn, fixtureCompetitions, predictionCompetitions } from "./competitions";

vi.mock("./espn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./espn")>();
  return { ...actual, espnJson: vi.fn() };
});

import { espnJson } from "./espn";
import {
  buildFixture,
  competitionEventContext,
  getFootballBoard,
  resolveCompetitionModel,
  resolveFootballTeam,
} from "./football";

const mockedEspnJson = vi.mocked(espnJson);

afterEach(() => {
  mockedEspnJson.mockReset();
});

describe("football prediction coverage across competitions", () => {
  it("marks every supported competition as prediction-supported", () => {
    expect(fixtureCompetitions().every((c) => c.espn !== null)).toBe(true);
    expect(fixtureCompetitions().every((c) => c.predictionSupported)).toBe(true);
    expect(predictionCompetitions().map((c) => c.id)).toEqual(fixtureCompetitions().map((c) => c.id));
    expect(competitionByEspn("uefa.champions")).toMatchObject({ fixtureSupported: true, predictionSupported: true });
    expect(competitionByEspn("fifa.world")).toMatchObject({ fixtureSupported: true, predictionSupported: true });
  });

  it("maps new competitions to an existing domestic or shared model", () => {
    const fa = resolveCompetitionModel(football, competitionByEspn("eng.fa"));
    expect(fa).toMatchObject({ baseLeague: "eng.1", modelSource: "domestic-league" });
    expect(fa?.model).toEqual(football.models["eng.1"]);

    const ucl = resolveCompetitionModel(football, competitionByEspn("uefa.champions"));
    expect(ucl?.modelSource).toBe("shared-league-average");
    const keys = Object.keys(football.models);
    const expectedMu = keys.reduce((sum, k) => sum + football.models[k as keyof typeof football.models].mu, 0) / keys.length;
    expect(ucl?.model.mu).toBeCloseTo(expectedMu, 10);
    expect(Object.keys(ucl?.profiles.buckets ?? {}).length).toBeGreaterThan(0);

    const primary = resolveCompetitionModel(football, competitionByEspn("eng.1"));
    expect(primary).toMatchObject({ baseLeague: "eng.1", modelSource: "competition" });
  });

  it("resolves teams across leagues by ESPN identity and uses an explicit fallback otherwise", () => {
    const betis = football.teams["esp.1:real betis"];
    const resolved = resolveFootballTeam(
      football,
      "uefa.champions",
      { id: betis.id, displayName: "Real Betis" },
      "Real Betis",
      "Betis",
      "BET",
    );
    expect(resolved.elo).toBe(betis.elo);
    expect(resolved.missing).toBeUndefined();
    expect(resolved.ratingSource).toBe("shared");

    const fallback = resolveFootballTeam(
      football,
      "uefa.champions",
      { id: "99999", displayName: "Sabah FK" },
      "Sabah FK",
      "Sabah",
      "SAB",
    );
    expect(fallback).toMatchObject({ missing: true, elo: 1500, att: 0, def: 0, ratingSource: "fallback" });
  });

  it("removes home advantage at neutral venues and labels fallback evidence and knockout context", () => {
    const ucl = resolveCompetitionModel(football, competitionByEspn("uefa.champions"))!;
    const home = resolveFootballTeam(football, "uefa.champions", { id: "244" }, "Real Betis", "Betis", "BET");
    const away = resolveFootballTeam(football, "uefa.champions", { id: "99999" }, "Sabah FK", "Sabah", "SAB");
    const base = {
      id: "1", league: "uefa.champions", leagueName: "UEFA Champions League", leagueShort: "UCL",
      kickoff: "2026-12-09T17:45Z", status: "Scheduled", statusState: "pre",
      home, away, model: ucl.model, profiles: ucl.profiles, odds: null, live: false, modelSource: ucl.modelSource,
    };
    const homeVenue = buildFixture(base);
    const neutral = buildFixture({
      ...base,
      neutralSite: true,
      knockout: true,
      leg: 2,
      tieNote: "2nd leg — 3-2 on aggregate",
    });
    expect(neutral.lambdaHome).toBeLessThan(homeVenue.lambdaHome);
    expect(neutral.eloDiff).toBe(home.elo - away.elo);
    expect(neutral.predictionSupported).toBe(true);
    expect(neutral.evidenceQuality).toBe("medium");
    expect(neutral.neutralSite).toBe(true);
    expect(neutral.knockout).toBe(true);
    expect(neutral.tieNote).toContain("2nd leg");
    expect(neutral.markets.length).toBeGreaterThan(0);
    expect(neutral.risks.join(" ")).toMatch(/Neutral venue/);
    expect(neutral.risks.join(" ")).toMatch(/Knockout context/);
    expect(neutral.risks.join(" ")).toMatch(/Evidence quality: medium/);
    expect(neutral.dots.join(" ")).toMatch(/fallback rating/);

    const unknownHome = resolveFootballTeam(football, "uefa.champions", { id: "99998" }, "Unknown Home", "UNKH", "UNH");
    const low = buildFixture({ ...base, home: unknownHome, away });
    expect(low.evidenceQuality).toBe("low");
  });

  it("reads legacy, neutrality and aggregate context from ESPN fields", () => {
    const ctx = competitionEventContext(competitionByEspn("uefa.champions_qual"), {
      notes: [{ text: "2nd Leg - Kairat Almaty advance 3-2 on aggregate", headline: "2nd Leg - Kairat Almaty advance 3-2 on aggregate" }],
      leg: { value: 2 },
    });
    expect(ctx.knockout).toBe(true);
    expect(ctx.leg).toBe(2);
    expect(ctx.tieNote).toContain("2nd leg");
    expect(ctx.tieNote).toContain("aggregate");

    const neutral = competitionEventContext(competitionByEspn("fifa.world"), { neutralSite: true });
    expect(neutral.neutralSite).toBe(true);

    const tournament = competitionEventContext(competitionByEspn("fifa.world"), {});
    expect(tournament.neutralSite).toBe(true);

    const abroad = competitionEventContext(competitionByEspn("ita.super_cup"), {
      venue: { address: { country: "Saudi Arabia" } },
    });
    expect(abroad.neutralSite).toBe(true);

    const cup = competitionEventContext(competitionByEspn("eng.fa"), {});
    expect(cup.knockout).toBe(true);
  });

  it("returns predictions for a new competition fixture from the board API", async () => {
    const now = new Date("2026-12-09T12:00:00Z");
    mockedEspnJson.mockImplementation(async (url: string) => {
      if (url.includes("/soccer/uefa.champions/scoreboard")) {
        return {
          events: [{
            id: "401915283",
            date: "2026-12-09T17:45Z",
            status: { type: { state: "pre", detail: "Scheduled", description: "Scheduled" } },
            competitions: [{
              neutralSite: false,
              venue: { fullName: "Benito Villamarin" },
              notes: [{ text: "2nd Leg - aggregate 3-2" }],
              leg: { value: 2 },
              competitors: [
                { homeAway: "home", team: { id: "244", displayName: "Real Betis", shortDisplayName: "Betis", abbreviation: "BET" } },
                { homeAway: "away", team: { id: "99999", displayName: "Sabah FK", shortDisplayName: "Sabah", abbreviation: "SAB" } },
              ],
            }],
          }],
        };
      }
      return null;
    });

    const board = await getFootballBoard({ league: "uefa.champions", now, force: true });
    expect(board.fixtures).toHaveLength(1);
    const fx = board.fixtures[0];
    expect(fx.predictionSupported).toBe(true);
    expect(fx.bucket).not.toBe("unrated");
    expect(fx.markets.length).toBeGreaterThan(0);
    expect(fx.topPicks).toHaveLength(0);
    expect(fx.markets.every((m) => m.marketVerified !== true && m.odds === null)).toBe(true);
    expect(fx.home.missing).toBeUndefined();
    expect(fx.home.elo).toBe(football.teams["esp.1:real betis"].elo);
    expect(fx.away).toMatchObject({ missing: true, elo: 1500 });
    expect(fx.evidenceQuality).toBe("medium");
    expect(fx.tieNote).toContain("2nd leg");
    expect(fx.risks.join(" ")).toMatch(/Knockout context/);
    expect(board.leagues.find((l) => l.espn === "uefa.champions")).toMatchObject({ predictionSupported: true });
  });

  it("fetches model leagues first and only lists yesterday-to-tomorrow scoreboards", async () => {
    const now = new Date("2026-12-23T18:00:00Z");
    mockedEspnJson.mockResolvedValue(null);
    await getFootballBoard({ league: "all", now, force: true });

    const scoreboardCalls = mockedEspnJson.mock.calls
      .map(([url]) => url as string)
      .filter((url) => url.includes("/scoreboard?"));
    expect(scoreboardCalls).toHaveLength(fixtureCompetitions().length * 3);

    const modelLeagues = new Set(Object.keys(football.models));
    const firstCalls = scoreboardCalls.slice(0, modelLeagues.size * 3);
    for (const url of firstCalls) {
      expect(modelLeagues.has(url.match(/\/soccer\/([^/]+)\/scoreboard/)![1])).toBe(true);
    }
    // Every scoreboard call shares one per-build fetch budget.
    const budgets = mockedEspnJson.mock.calls
      .filter(([url]) => (url as string).includes("/scoreboard?"))
      .map(([, , budget]) => budget);
    expect(budgets.every((b) => b && typeof b.remaining === "number")).toBe(true);
    expect(new Set(budgets).size).toBe(1);
  });

  it("serves cached ESPN data without a network call once the fetch budget is spent", async () => {
    const actual = await vi.importActual<typeof import("./espn")>("./espn");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const url = "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=20261223";
    const skipped = new Set<string>();
    const result = await actual.espnJson(url, true, { remaining: 0, skipped });
    expect(skipped.has(url)).toBe(true);
    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("only puts selections with verified bookmaker prices into topPicks", () => {
    const ucl = resolveCompetitionModel(football, competitionByEspn("uefa.champions"))!;
    const home = resolveFootballTeam(football, "uefa.champions", { id: "244" }, "Real Betis", "Betis", "BET");
    const away = resolveFootballTeam(football, "uefa.champions", { id: "99999" }, "Sabah FK", "Sabah", "SAB");
    const base = {
      id: "1", league: "uefa.champions", leagueName: "UEFA Champions League", leagueShort: "UCL",
      kickoff: "2026-12-09T17:45Z", status: "Scheduled", statusState: "pre",
      home, away, model: ucl.model, profiles: ucl.profiles, live: false, modelSource: ucl.modelSource,
    };
    const priced = buildFixture({
      ...base,
      odds: {
        provider: "TestBook",
        home: 2.1, draw: 3.4, away: 3.6,
        homeAmerican: "+110", drawAmerican: "+240", awayAmerican: "+260",
        totalLine: 2.5, overOdds: 1.95, underOdds: 1.9,
        overAmerican: "-105", underAmerican: "-110",
        spreadHomeLine: null, spreadHomeOdds: null, spreadAwayLine: null, spreadAwayOdds: null,
        spreadHomeAmerican: null, spreadAwayAmerican: null,
        details: null, opening: null, closing: null, best: null, bookCount: 1,
      },
    });
    expect(priced.markets.some((m) => m.marketVerified === true)).toBe(true);
    expect(priced.topPicks.every((p) => p.marketVerified === true && p.odds !== null && p.verdict === "green")).toBe(true);
    expect(priced.markets.filter((m) => m.verdict === "green").every((m) => m.marketVerified === true && m.odds !== null)).toBe(true);
    expect(priced.risks.join(" ")).not.toMatch(/No odds are listed/);

    const unpriced = buildFixture({ ...base, odds: null });
    expect(unpriced.topPicks).toHaveLength(0);
    expect(unpriced.markets.every((m) => m.marketVerified !== true)).toBe(true);
  });

  it("keeps Total goals out of recommended picks even when priced", () => {
    const ucl = resolveCompetitionModel(football, competitionByEspn("uefa.champions"))!;
    const home = resolveFootballTeam(football, "uefa.champions", { id: "244" }, "Real Betis", "Real Betis", "BET");
    const away = resolveFootballTeam(football, "uefa.champions", { id: "99999" }, "Sabah FK", "Sabah", "SAB");
    const fx = buildFixture({
      id: "1", league: "uefa.champions", leagueName: "UEFA Champions League", leagueShort: "UCL",
      kickoff: "2026-12-09T17:45Z", status: "Scheduled", statusState: "pre",
      home, away, model: ucl.model, profiles: ucl.profiles, live: false, modelSource: ucl.modelSource,
      odds: {
        provider: "TestBook",
        home: 2.1, draw: 3.4, away: 3.6,
        homeAmerican: "+110", drawAmerican: "+240", awayAmerican: "+260",
        totalLine: 2.5, overOdds: 1.95, underOdds: 1.9,
        overAmerican: "-105", underAmerican: "-110",
        spreadHomeLine: null, spreadHomeOdds: null, spreadAwayLine: null, spreadAwayOdds: null,
        spreadHomeAmerican: null, spreadAwayAmerican: null,
        details: null, opening: null, closing: null, best: null, bookCount: 1,
      },
    });
    const totalGoals = fx.markets.filter((m) => m.group === "Total goals");
    expect(totalGoals.length).toBeGreaterThan(0);
    expect(totalGoals.every((m) => m.verdict !== "green" && m.verdict !== "lean")).toBe(true);
    expect(fx.topPicks.every((p) => p.group !== "Total goals")).toBe(true);
  });
});
