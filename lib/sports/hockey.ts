import { espnJson, eventStatus, parseCompetitors, parseEspnOdds } from "../espn";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "../sport-settings";
import { evaluateCandidate, finalizePicks, rankTopPicks, toMarketQuote } from "./markets";
import { clamp, mean, poissonSample, quantile, roundToHalf, seededRng } from "./ratings";
import { parseTeamRates, type TeamRate } from "./standings";
import { teamFromCompetitor } from "./baseball";
import type { MarketQuote, PickRecommendation, SimulationDetail, SportsBoard, SportsGame, SportsModel } from "./types";

export const NHL_SPORT_PATH = "hockey/nhl";
const LEAGUE_GOALS = 3.05;
const HOME_FACTOR = 1.06;
const OT_HOME_WIN = 0.52;
const SIM_RUNS = 1600;

export function parseNhlStandings(payload: any): Map<string, TeamRate> {
  return parseTeamRates(payload);
}

export interface HockeyForecast {
  model: SportsModel;
  totals: number[];
  margins: number[];
  homeWinRegProb: number;
  awayWinRegProb: number;
  drawRegProb: number;
}

export function predictHockey(input: {
  homeRating: TeamRate | null;
  awayRating: TeamRate | null;
  seed: string;
}): HockeyForecast {
  const homeOff = input.homeRating ? clamp(input.homeRating.pointsFor / LEAGUE_GOALS, 0.72, 1.32) : 1;
  const awayOff = input.awayRating ? clamp(input.awayRating.pointsFor / LEAGUE_GOALS, 0.72, 1.32) : 1;
  const homeDef = input.homeRating ? clamp(input.homeRating.pointsAgainst / LEAGUE_GOALS, 0.72, 1.32) : 1;
  const awayDef = input.awayRating ? clamp(input.awayRating.pointsAgainst / LEAGUE_GOALS, 0.72, 1.32) : 1;
  const lambdaHome = clamp(LEAGUE_GOALS * homeOff * awayDef * HOME_FACTOR, 1.9, 5.6);
  const lambdaAway = clamp((LEAGUE_GOALS * awayOff * homeDef) / HOME_FACTOR, 1.9, 5.6);

  const rng = seededRng(input.seed);
  const totals: number[] = [];
  const margins: number[] = [];
  let homeWins = 0;
  let awayWins = 0;
  let homeReg = 0;
  let awayReg = 0;
  let draws = 0;
  for (let i = 0; i < SIM_RUNS; i++) {
    let h = poissonSample(lambdaHome, rng);
    let a = poissonSample(lambdaAway, rng);
    if (h > a) homeReg++;
    else if (a > h) awayReg++;
    else {
      draws++;
      // Overtime / shootout: one extra deciding goal, home side slightly favoured.
      if (rng() < OT_HOME_WIN) h += 1;
      else a += 1;
    }
    totals.push(h + a);
    margins.push(h - a);
    if (h > a) homeWins++;
    else awayWins++;
  }
  totals.sort((x, y) => x - y);
  margins.sort((x, y) => x - y);
  const homeWinProb = homeWins / SIM_RUNS;
  const awayWinProb = awayWins / SIM_RUNS;
  const meanTotal = mean(totals);
  const meanMargin = mean(margins);
  const data = (input.homeRating ? 1 : 0) + (input.awayRating ? 1 : 0);

  const simulation: SimulationDetail = {
    runs: SIM_RUNS,
    homeWinPct: homeWinProb,
    awayWinPct: awayWinProb,
    drawPct: 0,
    meanHome: lambdaHome,
    meanAway: lambdaAway,
    meanTotal,
    p10Total: quantile(totals, 0.1),
    p90Total: quantile(totals, 0.9),
    p10Margin: quantile(margins, 0.1),
    p90Margin: quantile(margins, 0.9),
    pushProb: null,
    probabilities: {
      homeWinReg: homeReg / SIM_RUNS,
      awayWinReg: awayReg / SIM_RUNS,
      drawReg: draws / SIM_RUNS,
      homeWin: homeWinProb,
      awayWin: awayWinProb,
    },
  };

  const inputs = [
    input.homeRating
      ? `${input.homeRating.name || "Home"} ${input.homeRating.pointsFor.toFixed(2)} goals for / ${input.homeRating.pointsAgainst.toFixed(2)} against per game`
      : "Home goal rates unavailable — league average used",
    input.awayRating
      ? `${input.awayRating.name || "Away"} ${input.awayRating.pointsFor.toFixed(2)} goals for / ${input.awayRating.pointsAgainst.toFixed(2)} against per game`
      : "Away goal rates unavailable — league average used",
    "Regulation Poisson goals (3.05 league average, 1.06 home factor); ties resolved by overtime/shootout with 52% home edge and one added deciding goal",
  ];

  return {
    model: {
      method: "Regulation Poisson goals + overtime/shootout resolution",
      homeWinProb,
      awayWinProb,
      drawProb: null,
      expectedHome: lambdaHome,
      expectedAway: lambdaAway,
      fairSpreadHome: -roundToHalf(meanMargin),
      fairTotal: roundToHalf(meanTotal),
      confidence: Math.round(clamp(52 + data * 5, 45, 76)),
      uncertainty: `80% total range ${quantile(totals, 0.1).toFixed(1)}–${quantile(totals, 0.9).toFixed(1)} goals; 80% margin range ${quantile(margins, 0.1).toFixed(1)} to ${quantile(margins, 0.9).toFixed(1)}`,
      simulation,
      inputs,
    },
    totals,
    margins,
    homeWinRegProb: homeReg / SIM_RUNS,
    awayWinRegProb: awayReg / SIM_RUNS,
    drawRegProb: draws / SIM_RUNS,
  };
}

export function nhlPickSet(args: {
  gameId: string;
  gameName: string;
  startsAt: string;
  homeName: string;
  awayName: string;
  forecast: HockeyForecast;
  market: MarketQuote | null;
}): PickRecommendation[] {
  const { forecast, market, gameId, gameName, startsAt, homeName, awayName } = args;
  const m = forecast.model;
  const common = { gameId, sport: "nhl" as const, league: "NHL", gameName, startsAt, baseConfidence: m.confidence };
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
      reason: `${homeName} win probability ${(m.homeWinProb * 100).toFixed(1)}% including overtime`,
    }),
    evaluateCandidate({
      ...common,
      kind: "moneyline",
      selection: `${awayName} to win`,
      line: null,
      odds: market?.moneyline.away ?? null,
      modelProb: m.awayWinProb,
      marketProb: market?.noVig.away ?? null,
      reason: `${awayName} win probability ${(m.awayWinProb * 100).toFixed(1)}% including overtime`,
    }),
  );

  const totalLine = market?.total.line ?? m.fairTotal;
  const overProb = probOverCount(forecast.totals, totalLine);
  const underProb = 1 - overProb;
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Over ${totalLine} goals`,
      line: totalLine,
      odds: market?.total.over ?? null,
      modelProb: overProb,
      marketProb: market?.noVig.over ?? null,
      reason: `Model projects ${(m.expectedHome + m.expectedAway).toFixed(2)} goals`,
    }),
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Under ${totalLine} goals`,
      line: totalLine,
      odds: market?.total.under ?? null,
      modelProb: underProb,
      marketProb: market?.noVig.under ?? null,
      reason: `Model projects ${(m.expectedHome + m.expectedAway).toFixed(2)} goals`,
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
      reason: `Expected goal margin ${mean(forecast.margins).toFixed(2)} for ${homeName}`,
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
      reason: `Expected goal margin ${mean(forecast.margins).toFixed(2)} for ${homeName}`,
      minUnpricedProb: 0.6,
    }),
  );
  return finalizePicks(candidates);
}

export function probOverCount(values: number[], line: number): number {
  if (values.length === 0) return 0.5;
  let n = 0;
  for (const v of values) if (v > line) n++;
  return n / values.length;
}

export function coverProb(margins: number[], spreadLine: number, home: boolean): number {
  if (margins.length === 0) return 0.5;
  let n = 0;
  for (const m of margins) {
    const side = home ? m : -m;
    if (side + spreadLine > 0) n++;
  }
  return n / margins.length;
}

export function buildNhlGame(ev: any, ratings: Map<string, TeamRate>): SportsGame | null {
  const comp = ev?.competitions?.[0];
  const { home, away } = parseCompetitors(comp);
  const homeTeam = teamFromCompetitor(home);
  const awayTeam = teamFromCompetitor(away);
  if (!homeTeam || !awayTeam) return null;
  const forecast = predictHockey({
    homeRating: ratings.get(homeTeam.id) ?? null,
    awayRating: ratings.get(awayTeam.id) ?? null,
    seed: `${ev.id ?? ev.uid}:${ev.date}`,
  });
  const market = toMarketQuote(parseEspnOdds(comp));
  const gameId = String(ev.id ?? ev.uid ?? `${homeTeam.id}-${awayTeam.id}`);
  const gameName = String(ev.name ?? `${awayTeam.name} at ${homeTeam.name}`);
  const picks = nhlPickSet({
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
    sport: "nhl",
    league: "NHL",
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
      `Expected goals: ${homeTeam.shortName} ${forecast.model.expectedHome.toFixed(2)} vs ${awayTeam.shortName} ${forecast.model.expectedAway.toFixed(2)}.`,
      `Win probability incl. overtime: ${homeTeam.shortName} ${(forecast.model.homeWinProb * 100).toFixed(1)}% / ${awayTeam.shortName} ${(forecast.model.awayWinProb * 100).toFixed(1)}%.`,
      `Fair total ${forecast.model.fairTotal.toFixed(1)} goals, fair puck line ${forecast.model.fairSpreadHome > 0 ? "+" : ""}${forecast.model.fairSpreadHome.toFixed(1)} for ${homeTeam.shortName}.`,
      forecast.model.uncertainty + ".",
    ],
  };
}

export function buildNhlBoardFromPayloads(args: {
  scoreboard: any | null;
  standings: Map<string, TeamRate>;
  generatedAt?: string;
  standingsOk?: boolean;
}): SportsBoard {
  const generatedAt = args.generatedAt ?? new Date().toISOString();
  const events: any[] = Array.isArray(args.scoreboard?.events) ? args.scoreboard.events : [];
  const games = events
    .map((ev) => buildNhlGame(ev, args.standings))
    .filter((g): g is SportsGame => g !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
  const topPicks = rankTopPicks(games.flatMap((g) => g.picks.filter((p) => p.marketBacked)), 8);
  const scoreboardOk = args.scoreboard !== null;
  const standingsOk = args.standingsOk ?? args.standings.size > 0;
  return {
    sport: "nhl",
    league: "NHL",
    label: "Ice hockey",
    generatedAt,
    season: events[0]?.season?.year ? String(events[0].season.year) : null,
    seasonPhase: events[0]?.season?.slug ?? null,
    refresh: {
      status: scoreboardOk && standingsOk ? "success" : scoreboardOk || standingsOk ? "partial" : "failed",
      attemptedAt: generatedAt,
      sources: [
        { name: "ESPN NHL scoreboard", ok: scoreboardOk },
        { name: "ESPN NHL standings", ok: standingsOk },
      ],
    },
    games,
    topPicks,
    methods: [
      "Team goal rates from season goals for and against per game, regressed to the 3.05 goals league average.",
      "Regulation scoring simulated as independent Poisson draws with a 1.06 home factor; ties go to overtime with a 52% home edge and one deciding goal.",
      "Moneyline, puck line and totals are compared with the no-vig price from the verified feed only. No price is invented.",
    ],
    dataNotes: [
      "NHL moneyline here includes overtime and shootout, matching the league's 2-way market convention.",
      "Player shots and points props are not published by the free NHL feed; no individual player lines are shown rather than inventing them.",
    ],
  };
}

let cache: { at: number; board: SportsBoard } | null = null;
const CACHE_MS = 60_000;

export function clearNhlCache(): void {
  cache = null;
}

async function loadNhlStandings(seasonYear: number): Promise<{ map: Map<string, TeamRate>; ok: boolean }> {
  for (const year of [seasonYear, seasonYear - 1]) {
    if (year < 2000) continue;
    const payload = await espnJson(`https://site.api.espn.com/apis/v2/sports/${NHL_SPORT_PATH}/standings?season=${year}`);
    if (payload) {
      const map = parseNhlStandings(payload);
      if (map.size > 0) return { map, ok: true };
    }
  }
  return { map: new Map(), ok: false };
}

export async function getNhlBoard(opts: { force?: boolean; now?: Date } = {}): Promise<SportsBoard> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString();
  if (!(await isSportEnabled("nhl", { now }))) {
    return {
      sport: "nhl",
      league: "NHL",
      label: "Ice hockey",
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
  const scoreboard = await espnJson(`https://site.api.espn.com/apis/site/v2/sports/${NHL_SPORT_PATH}/scoreboard`, Boolean(opts.force));
  const events: any[] = Array.isArray(scoreboard?.events) ? scoreboard.events : [];
  const seasonYear = Number(events[0]?.season?.year ?? now.getUTCFullYear()) || now.getUTCFullYear();
  const { map, ok } = await loadNhlStandings(seasonYear);
  const board = buildNhlBoardFromPayloads({ scoreboard, standings: map, generatedAt: stamp, standingsOk: ok });
  cache = { at: now.getTime(), board };
  return board;
}
