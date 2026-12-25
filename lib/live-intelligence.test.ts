import { describe, expect, it } from "vitest";
import { predictFootballLive } from "./live-football";
import { predictBasketballLive } from "./live-basketball";
import { projectGamePlayers } from "./live-player-projections";
import {
  isStale,
  mergeProviderMatches,
  normalizeTeamName,
  parseEspnPlayers,
  teamNamesSimilar,
  type NormalizedMatch,
  type PlayerBox,
} from "./live-data";
import { basketballData } from "./data";
import nbaFixture from "./fixtures/nba_summary_completed.json";

function baseMatch(overrides: Partial<NormalizedMatch> = {}): NormalizedMatch {
  return {
    sport: "football",
    id: "m1",
    league: "eng.1",
    leagueName: "English Premier League",
    leagueShort: "EPL",
    kickoff: new Date(0).toISOString(),
    status: "in",
    clock: "60'",
    period: 2,
    minute: 60,
    progress: 0.66,
    home: { key: "arsenal", name: "Arsenal", short: "Arsenal", abbr: "ARS", score: 1, stats: {} },
    away: { key: "chelsea", name: "Chelsea", short: "Chelsea", abbr: "CHE", score: 1, stats: {} },
    redHome: 0,
    redAway: 0,
    events: [],
    plays: [],
    players: [],
    provider: "espn",
    priority: 1,
    sources: ["espn"],
    updatedAt: 100_000,
    fetchedAt: 100_000,
    conflicts: [],
    quality: { hasStats: false, hasBoxscore: false, hasEvents: false, completeness: 0.5 },
    ...overrides,
  };
}

function player(overrides: Partial<PlayerBox> = {}): PlayerBox {
  return {
    id: "1",
    name: "Test Starter",
    teamAbbr: "ARS",
    side: "home",
    starter: true,
    active: true,
    didNotPlay: false,
    min: 18,
    pts: 14,
    reb: 5,
    ast: 4,
    tpm: 2,
    fgm: 5,
    fga: 10,
    ftm: 2,
    fta: 2,
    tov: 1,
    stl: 0,
    blk: 0,
    oreb: 1,
    dreb: 4,
    pf: 2,
    plusMinus: 4,
    ...overrides,
  };
}

function logs(n = 15, min = 32, pts = 20, reb = 6, ast = 5): any[][] {
  return Array.from({ length: n }, (_, i) => [`2026-11-${String((i % 28) + 1).padStart(2, "0")}`, "ARS", min, pts, reb, ast, 2, 0, 0, 0, 0, 0]);
}

describe("football live engine", () => {
  it("produces normalized probabilities, next-goal and scorelines", () => {
    const p = predictFootballLive({ lh: 1.6, la: 1.1, homeScore: 1, awayScore: 0, minute: 55 });
    expect(p.home + p.draw + p.away).toBeCloseTo(1, 6);
    expect(p.nextGoal.home + p.nextGoal.away + p.nextGoal.none).toBeCloseTo(1, 6);
    expect(p.anotherGoal).toBeCloseTo(1 - p.nextGoal.none, 6);
    expect(p.scorelines.length).toBeGreaterThan(0);
    expect(p.scorelines[0].home).toBeGreaterThanOrEqual(1);
    expect(p.over.find((o) => o.line === 0.5)?.prob).toBeCloseTo(1, 1);
    expect(p.home).toBeGreaterThan(0.5);
  });

  it("rewards live attacking pressure even at the same score", () => {
    const quiet = predictFootballLive({
      lh: 1.4,
      la: 1.4,
      homeScore: 0,
      awayScore: 0,
      minute: 40,
      homeStats: { totalShots: 2, shotsOnTarget: 0, possessionPct: 40, wonCorners: 1 },
      awayStats: { totalShots: 10, shotsOnTarget: 5, possessionPct: 60, wonCorners: 5 },
    });
    const dominant = predictFootballLive({
      lh: 1.4,
      la: 1.4,
      homeScore: 0,
      awayScore: 0,
      minute: 40,
      homeStats: { totalShots: 12, shotsOnTarget: 7, possessionPct: 65, wonCorners: 6 },
      awayStats: { totalShots: 2, shotsOnTarget: 0, possessionPct: 35, wonCorners: 1 },
    });
    expect(dominant.home).toBeGreaterThan(quiet.home);
    expect(dominant.xgProxy.home).toBeGreaterThan(dominant.xgProxy.away);
    expect(dominant.momentum.score).toBeGreaterThan(quiet.momentum.score);
    expect(dominant.expectedHome).toBeGreaterThan(quiet.expectedHome);
  });

  it("shortens the trailing side's win odds after a red card", () => {
    const eleven = predictFootballLive({ lh: 1.5, la: 1.2, homeScore: 1, awayScore: 0, minute: 50 });
    const red = predictFootballLive({ lh: 1.5, la: 1.2, homeScore: 1, awayScore: 0, minute: 50, redHome: 1 });
    expect(red.home).toBeLessThan(eleven.home);
    expect(red.expectedAway).toBeGreaterThan(eleven.expectedAway);
    expect(red.drivers.some((d) => d.includes("red card"))).toBe(true);
  });

  it("handles late two-goal leads without exploding probabilities", () => {
    const p = predictFootballLive({ lh: 1.2, la: 1.2, homeScore: 3, awayScore: 1, minute: 88 });
    expect(p.home).toBeGreaterThan(0.95);
    expect(p.home + p.draw + p.away).toBeCloseTo(1, 6);
    expect(p.expectedTotal).toBeGreaterThan(4);
  });
});

describe("basketball live engine", () => {
  const base = { predHome: 114, predAway: 112, sigmaMargin: 11, period: 2, clockLeftMin: 6 };
  const stats = {
    homeStats: { fgm: 22, fga: 45, tpm: 8, tpa: 20, ftm: 8, fta: 10, totalRebounds: 22, offensiveRebounds: 5, turnovers: 5, assists: 14, threePointFieldGoalPct: 40, fieldGoalPct: 48.9 },
    awayStats: { fgm: 20, fga: 47, tpm: 6, tpa: 19, ftm: 7, fta: 9, totalRebounds: 20, offensiveRebounds: 4, turnovers: 7, assists: 11, threePointFieldGoalPct: 31.6, fieldGoalPct: 42.6 },
  };

  it("projects totals, margin bins and next score coherently", () => {
    const p = predictBasketballLive({ ...base, ...stats, homeScore: 60, awayScore: 53 });
    expect(p.home + p.away).toBeCloseTo(1, 6);
    expect(p.nextScore.home + p.nextScore.away).toBeCloseTo(1, 6);
    const bins = p.marginBins;
    expect(bins.home16 + bins.home11_15 + bins.home6_10 + bins.home1_5 + bins.ot + bins.away1_5 + bins.away6_10 + bins.away11_15 + bins.away16).toBeCloseTo(1, 3);
    expect(p.projectedHome).toBeGreaterThan(60);
    expect(p.projectedAway).toBeGreaterThan(53);
    expect(p.projectedTotal).toBeCloseTo(p.projectedHome + p.projectedAway, 6);
    expect(p.comeback.team).toBe("away");
    expect(p.comeback.prob).toBeCloseTo(p.away, 6);
    expect(p.periodProjection.label).toBe("Q2");
    expect(p.periodProjection.secondsLeft).toBe(360);
  });

  it("raises win probability when the home side leads late", () => {
    const early = predictBasketballLive({ ...base, period: 1, clockLeftMin: 8, homeScore: 10, awayScore: 10 });
    const lateLead = predictBasketballLive({ ...base, period: 4, clockLeftMin: 2, homeScore: 104, awayScore: 96 });
    const lateTrail = predictBasketballLive({ ...base, period: 4, clockLeftMin: 2, homeScore: 96, awayScore: 104 });
    expect(lateLead.home).toBeGreaterThan(0.85);
    expect(lateTrail.home).toBeLessThan(0.15);
    expect(early.home).toBeGreaterThan(0.3);
    expect(early.home).toBeLessThan(0.7);
  });

  it("uses recent scoring runs and play-by-play for momentum", () => {
    const plays = Array.from({ length: 8 }, (_, i) => ({
      period: 3,
      clockSec: 300 - i * 15,
      clock: "5:00",
      homeScore: 70 + i * 2,
      awayScore: 70,
      scoring: true,
      scoreValue: 2,
      teamSide: "home" as const,
      text: "Home makes layup",
    }));
    const p = predictBasketballLive({ ...base, period: 3, clockLeftMin: 3, homeScore: 84, awayScore: 70, plays });
    expect(p.momentum.score).toBeGreaterThan(0);
    expect(p.momentum.home).toBeGreaterThan(0.5);
    expect(p.momentum.runText).toMatch(/Home/);
  });

  it("handles overtime states without producing invalid probabilities", () => {
    const p = predictBasketballLive({ ...base, period: 5, clockLeftMin: 2, homeScore: 110, awayScore: 110 });
    expect(p.home).toBeGreaterThan(0.2);
    expect(p.home).toBeLessThan(0.8);
    expect(p.periodProjection.label).toBe("OT1");
  });

  it("labels home and away margin bins on the correct side", () => {
    const lead = predictBasketballLive({ ...base, period: 4, clockLeftMin: 2, homeScore: 104, awayScore: 96 });
    const trail = predictBasketballLive({ ...base, period: 4, clockLeftMin: 2, homeScore: 96, awayScore: 104 });
    expect(lead.marginBins.home1_5).toBeGreaterThan(lead.marginBins.away1_5);
    expect(lead.marginBins.home16).toBeGreaterThan(lead.marginBins.away16);
    expect(trail.marginBins.away1_5).toBeGreaterThan(trail.marginBins.home1_5);
    expect(trail.marginBins.away16).toBeGreaterThan(trail.marginBins.home16);
  });
});

describe("rotation-aware player projections", () => {
  const stored = {
    "1": { id: "1", name: "Test Starter", min: 32, ppg: 20, rpg: 6, apg: 5, pos: "SF", logs26: logs(15, 32, 20, 6, 5) },
    "2": { id: "2", name: "Bench Guard", min: 18, ppg: 9, rpg: 2.5, apg: 3, pos: "PG", logs26: logs(15, 18, 9, 2.5, 3) },
    "3": { id: "3", name: "Injured Wing", min: 30, ppg: 18, rpg: 5, apg: 4, pos: "SG", logs26: logs(15, 30, 18, 5, 4) },
    "4": { id: "4", name: "Away Star", min: 34, ppg: 26, rpg: 7, apg: 6, pos: "PF", logs26: logs(15, 34, 26, 7, 6) },
  };

  function buildMatch(players: PlayerBox[]): NormalizedMatch {
    return baseMatch({ sport: "basketball", league: "nba", leagueName: "NBA", leagueShort: "NBA", period: 2, clock: "6:00", progress: 0.375, home: { key: "arsenal", name: "Home", short: "HOM", abbr: "HOM", score: 55, stats: {} }, away: { key: "chelsea", name: "Away", short: "AWY", abbr: "AWY", score: 50, stats: {} }, players });
  }

  const ctx = { remainingMin: 30, elapsedMin: 18, otProb: 0.05, projectedMargin: 4, paceFactor: { home: 1, away: 1 }, storedPlayers: stored };

  it("projects starters for more minutes than bench players", () => {
    const match = buildMatch([
      player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", starter: true }),
      player({ id: "2", name: "Bench Guard", side: "home", teamAbbr: "HOM", starter: false, min: 8, pts: 4, reb: 1, ast: 2 }),
      player({ id: "4", name: "Away Star", side: "away", teamAbbr: "AWY", starter: true, min: 18, pts: 16, reb: 4, ast: 3 }),
    ]);
    const out = projectGamePlayers(match, ctx);
    const starter = out.find((p) => p.id === "1")!;
    const bench = out.find((p) => p.id === "2")!;
    expect(starter.projectedMinutes.final).toBeGreaterThan(bench.projectedMinutes.final);
    expect(starter.projection.pts).toBeGreaterThan(bench.projection.pts);
    for (const p of out) {
      expect(p.projection.pts).toBeGreaterThanOrEqual(p.current.pts);
      expect(p.lines.pts.over + p.lines.pts.under).toBeCloseTo(1, 6);
      expect(p.lines.pra.over + p.lines.pra.under).toBeCloseTo(1, 6);
      expect(p.interval80.pra[0]).toBeLessThanOrEqual(p.interval80.pra[1]);
      expect(p.confidenceScore).toBeGreaterThan(0);
    }
  });

  it("reduces minutes for foul trouble and blowouts", () => {
    const clean = buildMatch([player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", pf: 1 })]);
    const fouls = buildMatch([player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", pf: 5 })]);
    const a = projectGamePlayers(clean, ctx)[0];
    const b = projectGamePlayers(fouls, ctx)[0];
    expect(b.projectedMinutes.remaining).toBeLessThan(a.projectedMinutes.remaining);
    expect(b.adjustments.some((x) => x.includes("Foul"))).toBe(true);

    const close = projectGamePlayers(clean, ctx)[0];
    const blowout = projectGamePlayers(clean, { ...ctx, projectedMargin: 26, remainingMin: 12, elapsedMin: 36 })[0];
    expect(blowout.projectedMinutes.remaining).toBeLessThan(close.projectedMinutes.remaining);
    expect(blowout.adjustments.some((x) => x.includes("Score-margin"))).toBe(true);
  });

  it("redistributes minutes and usage when a teammate is inactive", () => {
    const healthy = buildMatch([
      player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM" }),
      player({ id: "2", name: "Bench Guard", side: "home", teamAbbr: "HOM", starter: false, min: 8, pts: 4, reb: 1, ast: 2 }),
      player({ id: "3", name: "Injured Wing", side: "home", teamAbbr: "HOM", min: 0, pts: 0, reb: 0, ast: 0, didNotPlay: false }),
    ]);
    const injured = buildMatch([
      player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM" }),
      player({ id: "2", name: "Bench Guard", side: "home", teamAbbr: "HOM", starter: false, min: 8, pts: 4, reb: 1, ast: 2 }),
      player({ id: "3", name: "Injured Wing", side: "home", teamAbbr: "HOM", min: 0, pts: 0, reb: 0, ast: 0, didNotPlay: true, active: false, reason: "Injury" }),
    ]);
    const withAll = projectGamePlayers(healthy, ctx).find((p) => p.id === "1")!;
    const withoutWing = projectGamePlayers(injured, ctx).find((p) => p.id === "1")!;
    expect(withoutWing.projectedMinutes.remaining).toBeGreaterThan(withAll.projectedMinutes.remaining);
    expect(withoutWing.adjustments.some((x) => x.includes("Teammate"))).toBe(true);
  });

  it("updates live rates from the box score and is deterministic", () => {
    const cold = buildMatch([player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", pts: 4, fgm: 1, fga: 8 })]);
    const hot = buildMatch([player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", pts: 24, fgm: 9, fga: 14 })]);
    const a = projectGamePlayers(cold, ctx)[0];
    const b = projectGamePlayers(hot, ctx)[0];
    const b2 = projectGamePlayers(hot, ctx)[0];
    expect(b.projection.pts).toBeGreaterThan(a.projection.pts);
    expect(b.projection.pts).toEqual(b2.projection.pts);
    expect(b.lines.pts.over).toEqual(b2.lines.pts.over);
  });

  it("returns nothing when the box score has no active players", () => {
    const match = buildMatch([player({ id: "9", name: "DNP", didNotPlay: true, active: false, min: 0, pts: 0, reb: 0, ast: 0 })]);
    expect(projectGamePlayers(match, ctx)).toEqual([]);
  });
});

describe("real ESPN box-score fixture", () => {
  it("parses athlete labels and produces projections matched to stored players", () => {
    const fixture = nbaFixture as any;
    const comps = fixture.header.competitions[0].competitors;
    const home = comps.find((c: any) => c.homeAway === "home");
    const away = comps.find((c: any) => c.homeAway === "away");
    const players = parseEspnPlayers(fixture, String(home.team.id), String(away.team.id), home.team.abbreviation, away.team.abbreviation);
    expect(players.length).toBeGreaterThan(20);
    const starter = players.find((p) => p.starter && p.min > 20);
    expect(starter).toBeTruthy();
    expect(starter!.pts).toBeGreaterThan(0);
    expect(starter!.fga).toBeGreaterThanOrEqual(starter!.fgm);
    expect(starter!.ast).toBeGreaterThanOrEqual(0);
    expect(players.some((p) => p.didNotPlay)).toBe(true);

    const bdata = basketballData();
    const mid = players.map((p) => ({
      ...p,
      min: Math.round(p.min * 0.6 * 10) / 10,
      pts: Math.round(p.pts * 0.6),
      reb: Math.round(p.reb * 0.6),
      ast: Math.round(p.ast * 0.6),
      pf: Math.min(5, Math.round(p.pf * 0.6)),
      didNotPlay: p.didNotPlay,
    }));
    const match = baseMatch({ sport: "basketball", league: "nba", leagueName: "NBA", leagueShort: "NBA", period: 3, clock: "6:00", progress: 0.625, home: { key: "home", name: home.team.displayName, short: home.team.shortDisplayName, abbr: home.team.abbreviation, score: 78, stats: {} }, away: { key: "away", name: away.team.displayName, short: away.team.shortDisplayName, abbr: away.team.abbreviation, score: 74, stats: {} }, players: mid });
    const out = projectGamePlayers(match, {
      remainingMin: 18,
      elapsedMin: 30,
      otProb: 0.05,
      projectedMargin: 4,
      paceFactor: { home: 1, away: 1 },
      storedPlayers: bdata.players,
    });
    expect(out.length).toBeGreaterThanOrEqual(5);
    expect(out[0].projection.pra).toBeGreaterThan(out[0].current.pra);
    for (const p of out) {
      expect(p.lines.pra.over).toBeGreaterThan(0);
      expect(p.lines.pra.over).toBeLessThan(1);
      expect(p.projectedMinutes.remaining).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(p.projection.pts)).toBe(true);
    }
  });
});

describe("live player prop lines", () => {
  const stored = {
    "1": { id: "1", name: "Test Starter", min: 32, ppg: 20, rpg: 6, apg: 5, pos: "SF", logs26: logs(15, 32, 20, 6, 5) },
  };
  function buildMatch(players: PlayerBox[]): NormalizedMatch {
    return baseMatch({ sport: "basketball", league: "nba", leagueName: "NBA", leagueShort: "NBA", period: 2, clock: "6:00", progress: 0.375, home: { key: "arsenal", name: "Home", short: "HOM", abbr: "HOM", score: 55, stats: {} }, away: { key: "chelsea", name: "Away", short: "AWY", abbr: "AWY", score: 50, stats: {} }, players });
  }
  const ctx = { remainingMin: 30, elapsedMin: 18, otProb: 0.05, projectedMargin: 4, paceFactor: { home: 1, away: 1 }, storedPlayers: stored };

  it("uses a fresh live book line, otherwise a buy target or skip — never a 50/50 fair line", () => {
    const match = buildMatch([player({ id: "1", name: "Test Starter", side: "home", teamAbbr: "HOM", starter: true })]);
    const noMarkets = projectGamePlayers(match, ctx)[0];
    for (const k of ["pts", "reb", "ast", "pra"] as const) {
      const line = noMarkets.lines[k];
      expect(["live_book", "buy_target", "skip"]).toContain(line.source);
      if (line.source === "buy_target") expect(line.buyTarget).toMatch(/^Watch: (Over|Under) [\d.]+ if offered at [\d.]+ or better/);
      if (line.source === "skip") expect(line.line).toBe(line.fairLine ?? line.line);
      if (line.source !== "skip" && line.fairLine !== undefined) expect(Math.abs(line.line - line.fairLine)).toBeGreaterThan(0.001);
    }
    const nowIso = new Date().toISOString();
    const live = projectGamePlayers(match, {
      ...ctx,
      liveMarkets: [{ playerId: "1", playerName: "Test Starter", matchId: "m1", stat: "pts", line: 12.5, overOdds: 1.85, underOdds: 1.95, bookmaker: "DraftKings", source: "PropLine", providerTimestamp: nowIso, retrievedAt: nowIso, isLive: true }],
    })[0];
    expect(live.lines.pts.source).toBe("live_book");
    expect(live.lines.pts.line).toBe(12.5);
    expect(live.lines.pts.bookmaker).toBe("DraftKings");
    expect(live.lines.pts.quoteAgeSec ?? 999).toBeLessThan(60);
  });
});

describe("provider normalization and merge", () => {
  it("normalizes team names and matches provider variants", () => {
    expect(normalizeTeamName("FC Bayern München")).toBe("bayern munchen");
    expect(normalizeTeamName("Paris Saint-Germain")).toBe("paris saint germain");
    expect(teamNamesSimilar("Bayern Munich", "Bayern München")).toBe(true);
    expect(teamNamesSimilar("Arsenal", "Chelsea")).toBe(false);
  });

  it("prefers the fresher, higher-priority source and records conflicts", () => {
    const now = 200_000;
    const espn = baseMatch({ provider: "espn", priority: 1, updatedAt: now - 5_000, home: { key: "arsenal", name: "Arsenal", short: "Arsenal", abbr: "ARS", score: 1, stats: { totalShots: 9 } }, away: { key: "chelsea", name: "Chelsea", short: "Chelsea", abbr: "CHE", score: 1, stats: {} } });
    const tsdb = baseMatch({ id: "tsdb:1", provider: "thesportsdb", priority: 3, updatedAt: now - 60_000, minute: 65, home: { key: "arsenal", name: "Arsenal", short: "Arsenal", abbr: "ARS", score: 2, stats: {} }, away: { key: "chelsea", name: "Chelsea", short: "Chelsea", abbr: "CHE", score: 1, stats: {} } });
    const res = mergeProviderMatches([{ provider: "espn", priority: 1, matches: [espn] }, { provider: "thesportsdb", priority: 3, matches: [tsdb] }], now);
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].home.score).toBe(1);
    expect(res.matches[0].minute).toBe(65);
    expect(res.matches[0].sources).toEqual(expect.arrayContaining(["espn", "thesportsdb"]));
    expect(res.matches[0].quality.hasStats).toBe(true);
    expect(res.conflicts.some((c) => c.field === "homeScore")).toBe(true);
    expect(res.conflicts.some((c) => c.field === "minute")).toBe(true);
  });

  it("fails over to a fresh lower-priority provider when the primary is stale", () => {
    const now = 500_000;
    const staleEspn = baseMatch({ provider: "espn", priority: 1, updatedAt: now - 400_000, home: { key: "arsenal", name: "Arsenal", short: "Arsenal", abbr: "ARS", score: 0, stats: {} }, away: { key: "chelsea", name: "Chelsea", short: "Chelsea", abbr: "CHE", score: 0, stats: {} } });
    const freshTsdb = baseMatch({ id: "tsdb:1", provider: "thesportsdb", priority: 3, updatedAt: now - 10_000, home: { key: "arsenal", name: "Arsenal", short: "Arsenal", abbr: "ARS", score: 1, stats: {} }, away: { key: "chelsea", name: "Chelsea", short: "Chelsea", abbr: "CHE", score: 1, stats: {} } });
    expect(isStale(staleEspn, now)).toBe(true);
    expect(isStale(freshTsdb, now)).toBe(false);
    const res = mergeProviderMatches([{ provider: "espn", priority: 1, matches: [staleEspn] }, { provider: "thesportsdb", priority: 3, matches: [freshTsdb] }], now);
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].provider).toBe("thesportsdb");
    expect(res.matches[0].home.score).toBe(1);
  });

  it("keeps distinct matches separate and dedupes identical source entries", () => {
    const now = 100_000;
    const a = baseMatch({ id: "a", updatedAt: now });
    const b = baseMatch({ id: "b", updatedAt: now, home: { key: "liverpool", name: "Liverpool", short: "Liverpool", abbr: "LIV", score: 1, stats: {} }, away: { key: "everton", name: "Everton", short: "Everton", abbr: "EVE", score: 0, stats: {} } });
    const res = mergeProviderMatches([{ provider: "espn", priority: 1, matches: [a, b] }, { provider: "thesportsdb", priority: 3, matches: [a] }], now);
    expect(res.matches).toHaveLength(2);
  });
});
