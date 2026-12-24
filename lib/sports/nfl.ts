import { espnJson, eventStatus, parseCompetitors, parseEspnOdds } from "../espn";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "../sport-settings";
import { evaluateCandidate, finalizePicks, rankTopPicks, toMarketQuote } from "./markets";
import { clamp, mean, normalSample, quantile, roundToHalf, seededRng } from "./ratings";
import { parseTeamRates, type TeamRate } from "./standings";
import { teamFromCompetitor } from "./baseball";
import { coverProb, probOverCount } from "./hockey";
import type { MarketQuote, PickRecommendation, SimulationDetail, SportsBoard, SportsGame, SportsModel } from "./types";

export const NFL_SPORT_PATH = "football/nfl";
const LEAGUE_POINTS = 22;
const HOME_ADVANTAGE = 2;
const MARGIN_SD = 13.5;
const TOTAL_SD = 10;
const SIM_RUNS = 1600;

export interface NflForecast {
  model: SportsModel;
  totals: number[];
  margins: number[];
}

export function predictNfl(input: {
  homeRating: TeamRate | null;
  awayRating: TeamRate | null;
  seed: string;
}): NflForecast {
  const homePF = input.homeRating ? clamp(input.homeRating.pointsFor, 12, 36) : LEAGUE_POINTS;
  const homePA = input.homeRating ? clamp(input.homeRating.pointsAgainst, 12, 36) : LEAGUE_POINTS;
  const awayPF = input.awayRating ? clamp(input.awayRating.pointsFor, 12, 36) : LEAGUE_POINTS;
  const awayPA = input.awayRating ? clamp(input.awayRating.pointsAgainst, 12, 36) : LEAGUE_POINTS;

  // Blend each offence against the opposing defence, then split home advantage between the two sides.
  const lambdaHome = clamp((homePF + awayPA) / 2 + HOME_ADVANTAGE / 2, 9, 42);
  const lambdaAway = clamp((awayPF + homePA) / 2 - HOME_ADVANTAGE / 2, 9, 42);
  const meanMargin = lambdaHome - lambdaAway;
  const meanTotal = lambdaHome + lambdaAway;

  const rng = seededRng(input.seed);
  const totals: number[] = [];
  const margins: number[] = [];
  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  for (let i = 0; i < SIM_RUNS; i++) {
    const margin = normalSample(meanMargin, MARGIN_SD, rng);
    const total = Math.max(6, normalSample(meanTotal, TOTAL_SD, rng));
    totals.push(total);
    margins.push(margin);
    if (margin > 0.5) homeWins++;
    else if (margin < -0.5) awayWins++;
    else draws++;
  }
  totals.sort((x, y) => x - y);
  margins.sort((x, y) => x - y);
  const homeWinProb = homeWins / SIM_RUNS;
  const awayWinProb = awayWins / SIM_RUNS;
  const data = (input.homeRating ? 1 : 0) + (input.awayRating ? 1 : 0);

  const simulation: SimulationDetail = {
    runs: SIM_RUNS,
    homeWinPct: homeWinProb,
    awayWinPct: awayWinProb,
    drawPct: draws / SIM_RUNS,
    meanHome: lambdaHome,
    meanAway: lambdaAway,
    meanTotal: mean(totals),
    p10Total: quantile(totals, 0.1),
    p90Total: quantile(totals, 0.9),
    p10Margin: quantile(margins, 0.1),
    p90Margin: quantile(margins, 0.9),
    pushProb: null,
    probabilities: { homeWin: homeWinProb, awayWin: awayWinProb, draw: draws / SIM_RUNS },
  };

  return {
    model: {
      method: "Offence/defence blend + normal margin and total simulation",
      homeWinProb,
      awayWinProb,
      drawProb: draws / SIM_RUNS,
      expectedHome: lambdaHome,
      expectedAway: lambdaAway,
      fairSpreadHome: -roundToHalf(meanMargin),
      fairTotal: roundToHalf(meanTotal),
      confidence: Math.round(clamp(52 + data * 5, 45, 76)),
      uncertainty: `80% total range ${quantile(totals, 0.1).toFixed(1)}–${quantile(totals, 0.9).toFixed(1)} points; 80% margin range ${quantile(margins, 0.1).toFixed(1)} to ${quantile(margins, 0.9).toFixed(1)}`,
      simulation,
      inputs: [
        input.homeRating
          ? `${input.homeRating.name || "Home"} ${input.homeRating.pointsFor.toFixed(1)} scored / ${input.homeRating.pointsAgainst.toFixed(1)} allowed per game`
          : "Home scoring rates unavailable — league average used",
        input.awayRating
          ? `${input.awayRating.name || "Away"} ${input.awayRating.pointsFor.toFixed(1)} scored / ${input.awayRating.pointsAgainst.toFixed(1)} allowed per game`
          : "Away scoring rates unavailable — league average used",
        "2-point home advantage; margin SD 13.5 points and total SD 10 points from NFL game-to-game dispersion",
      ],
    },
    totals,
    margins,
  };
}

export function nflPickSet(args: {
  gameId: string;
  gameName: string;
  startsAt: string;
  homeName: string;
  awayName: string;
  forecast: NflForecast;
  market: MarketQuote | null;
}): PickRecommendation[] {
  const { forecast, market, gameId, gameName, startsAt, homeName, awayName } = args;
  const m = forecast.model;
  const common = { gameId, sport: "nfl" as const, league: "NFL", gameName, startsAt, baseConfidence: m.confidence };
  const candidates: (PickRecommendation | null)[] = [];

  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "moneyline",
      selection: `${homeName} to win`,
      line: null,
      odds: market?.moneyline.home ?? null,
      modelProb: m.homeWinProb,
      marketProb: market?.noVig.home ?? null,
      reason: `${homeName} win probability ${(m.homeWinProb * 100).toFixed(1)}%`,
    }),
    evaluateCandidate({
      ...common,
      kind: "moneyline",
      selection: `${awayName} to win`,
      line: null,
      odds: market?.moneyline.away ?? null,
      modelProb: m.awayWinProb,
      marketProb: market?.noVig.away ?? null,
      reason: `${awayName} win probability ${(m.awayWinProb * 100).toFixed(1)}%`,
    }),
  );

  const totalLine = market?.total.line ?? m.fairTotal;
  const overProb = probOverCount(forecast.totals, totalLine);
  const underProb = 1 - overProb;
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Over ${totalLine} points`,
      line: totalLine,
      odds: market?.total.over ?? null,
      modelProb: overProb,
      marketProb: market?.noVig.over ?? null,
      reason: `Model projects ${(m.expectedHome + m.expectedAway).toFixed(1)} points`,
    }),
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Under ${totalLine} points`,
      line: totalLine,
      odds: market?.total.under ?? null,
      modelProb: underProb,
      marketProb: market?.noVig.under ?? null,
      reason: `Model projects ${(m.expectedHome + m.expectedAway).toFixed(1)} points`,
    }),
  );

  const homeSpread = market?.spread.homeLine ?? m.fairSpreadHome;
  const awaySpread = market?.spread.awayLine ?? -m.fairSpreadHome;
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "spread",
      selection: `${homeName} ${homeSpread > 0 ? "+" : ""}${homeSpread}`,
      line: homeSpread,
      odds: market?.spread.home ?? null,
      modelProb: coverProb(forecast.margins, homeSpread, true),
      marketProb: market?.noVigSpread?.home ?? null,
      reason: `Model margin ${mean(forecast.margins).toFixed(1)} points for ${homeName}`,
      minUnpricedProb: 0.6,
    }),
    evaluateCandidate({
      ...common,
      kind: "spread",
      selection: `${awayName} ${awaySpread > 0 ? "+" : ""}${awaySpread}`,
      line: awaySpread,
      odds: market?.spread.away ?? null,
      modelProb: coverProb(forecast.margins, awaySpread, false),
      marketProb: market?.noVigSpread?.away ?? null,
      reason: `Model margin ${mean(forecast.margins).toFixed(1)} points for ${homeName}`,
      minUnpricedProb: 0.6,
    }),
  );
  return finalizePicks(candidates);
}

export function buildNflGame(ev: any, ratings: Map<string, TeamRate>): SportsGame | null {
  const comp = ev?.competitions?.[0];
  const { home, away } = parseCompetitors(comp);
  const homeTeam = teamFromCompetitor(home);
  const awayTeam = teamFromCompetitor(away);
  if (!homeTeam || !awayTeam) return null;
  const forecast = predictNfl({
    homeRating: ratings.get(homeTeam.id) ?? null,
    awayRating: ratings.get(awayTeam.id) ?? null,
    seed: `${ev.id ?? ev.uid}:${ev.date}`,
  });
  const market = toMarketQuote(parseEspnOdds(comp));
  const gameId = String(ev.id ?? ev.uid ?? `${homeTeam.id}-${awayTeam.id}`);
  const gameName = String(ev.name ?? `${awayTeam.name} at ${homeTeam.name}`);
  const picks = nflPickSet({
    gameId,
    gameName,
    startsAt: String(ev.date ?? ""),
    homeName: homeTeam.shortName || homeTeam.name,
    awayName: awayTeam.shortName || awayTeam.name,
    forecast,
    market,
  });
  return {
    id: gameId,
    sport: "nfl",
    league: "NFL",
    name: gameName,
    shortName: String(ev.shortName ?? gameName),
    date: String(ev.date ?? ""),
    status: eventStatus(ev) as SportsGame["status"],
    venue: comp?.venue?.fullName ?? null,
    round: ev?.season?.slug ?? null,
    home: homeTeam,
    away: awayTeam,
    model: forecast.model,
    market,
    picks,
    players: [],
    explanation: [
      `Expected points: ${homeTeam.shortName} ${forecast.model.expectedHome.toFixed(1)} vs ${awayTeam.shortName} ${forecast.model.expectedAway.toFixed(1)}.`,
      `Win probability: ${homeTeam.shortName} ${(forecast.model.homeWinProb * 100).toFixed(1)}% / ${awayTeam.shortName} ${(forecast.model.awayWinProb * 100).toFixed(1)}%.`,
      `Fair spread ${forecast.model.fairSpreadHome > 0 ? "+" : ""}${forecast.model.fairSpreadHome.toFixed(1)} for ${homeTeam.shortName}, fair total ${forecast.model.fairTotal.toFixed(1)}.`,
      forecast.model.uncertainty + ".",
    ],
  };
}

export function buildNflBoardFromPayloads(args: {
  scoreboard: any | null;
  standings: Map<string, TeamRate>;
  generatedAt?: string;
  standingsOk?: boolean;
}): SportsBoard {
  const generatedAt = args.generatedAt ?? new Date().toISOString();
  const events: any[] = Array.isArray(args.scoreboard?.events) ? args.scoreboard.events : [];
  const games = events
    .map((ev) => buildNflGame(ev, args.standings))
    .filter((g): g is SportsGame => g !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
  const topPicks = rankTopPicks(games.flatMap((g) => g.picks.filter((p) => p.marketBacked)), 8);
  const scoreboardOk = args.scoreboard !== null;
  const standingsOk = args.standingsOk ?? args.standings.size > 0;
  return {
    sport: "nfl",
    league: "NFL",
    label: "American football",
    generatedAt,
    season: events[0]?.season?.year ? String(events[0].season.year) : null,
    seasonPhase: events[0]?.season?.slug ?? null,
    refresh: {
      status: scoreboardOk && standingsOk ? "success" : scoreboardOk || standingsOk ? "partial" : "failed",
      attemptedAt: generatedAt,
      sources: [
        { name: "ESPN NFL scoreboard", ok: scoreboardOk },
        { name: "ESPN NFL standings", ok: standingsOk },
      ],
    },
    games,
    topPicks,
    methods: [
      "Each team's scoring and conceding rates are blended with the opponent's defence, then a 2-point home advantage is applied.",
      "Score margin and total are simulated 1,600 times from normal distributions (margin SD 13.5, total SD 10).",
      "Moneyline, spread and totals are compared with the no-vig price from the verified feed only. No price is invented.",
    ],
    dataNotes: [
      "Injury reports, weather and quarterback starters are not part of the free feed; missing starters are reflected in wider uncertainty through the fixed dispersion assumptions.",
      "Player passing, rushing and receiving props are not published by the free NFL feed; no individual player lines are shown rather than inventing them.",
    ],
  };
}

let cache: { at: number; board: SportsBoard } | null = null;
const CACHE_MS = 60_000;

export function clearNflCache(): void {
  cache = null;
}

async function loadNflStandings(seasonYear: number): Promise<{ map: Map<string, TeamRate>; ok: boolean }> {
  for (const year of [seasonYear, seasonYear - 1]) {
    if (year < 2000) continue;
    const payload = await espnJson(`https://site.api.espn.com/apis/v2/sports/${NFL_SPORT_PATH}/standings?season=${year}`);
    if (payload) {
      const map = parseTeamRates(payload);
      if (map.size > 0) return { map, ok: true };
    }
  }
  return { map: new Map(), ok: false };
}

export async function getNflBoard(opts: { force?: boolean; now?: Date } = {}): Promise<SportsBoard> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString();
  if (!(await isSportEnabled("nfl", { now }))) {
    return {
      sport: "nfl",
      league: "NFL",
      label: "American football",
      generatedAt: stamp,
      season: null,
      seasonPhase: null,
      refresh: { status: "failed", attemptedAt: stamp, sources: [{ name: SPORT_DISABLED_MESSAGE, ok: false }] },
      games: [],
      topPicks: [],
      methods: [],
      dataNotes: [SPORT_DISABLED_MESSAGE],
      disabled: true,
    };
  }
  if (!opts.force && cache && now.getTime() - cache.at < CACHE_MS) return cache.board;
  const scoreboard = await espnJson(`https://site.api.espn.com/apis/site/v2/sports/${NFL_SPORT_PATH}/scoreboard`, Boolean(opts.force));
  const events: any[] = Array.isArray(scoreboard?.events) ? scoreboard.events : [];
  const seasonYear = Number(events[0]?.season?.year ?? now.getUTCFullYear()) || now.getUTCFullYear();
  const { map, ok } = await loadNflStandings(seasonYear);
  const board = buildNflBoardFromPayloads({ scoreboard, standings: map, generatedAt: stamp, standingsOk: ok });
  cache = { at: now.getTime(), board };
  return board;
}
