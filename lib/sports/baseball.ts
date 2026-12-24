import { espnJson, eventStatus, parseCompetitors, parseEspnOdds } from "../espn";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "../sport-settings";
import { evaluateCandidate, finalizePicks, rankTopPicks, toMarketQuote } from "./markets";
import { clamp, mean, negativeBinomialSample, quantile, roundToHalf, seededRng } from "./ratings";
import type { MarketQuote, PickRecommendation, PlayerProjection, SimulationDetail, SportsBoard, SportsGame, SportsModel, SportsTeam } from "./types";

export const MLB_SPORT_PATH = "baseball/mlb";
const LEAGUE_RUNS = 4.5;
const HOME_RUN_FACTOR = 1.045;
const SIM_RUNS = 1600;
const RATING_PRIOR_GAMES = 40;
const RUN_DISPERSION = 10;
const EXTRA_INNING_FACTOR = 1.18;

export interface BaseballRating {
  id: string;
  name: string;
  runsFor: number;
  runsAgainst: number;
  games: number;
  winPct: number;
}

/** Read team run-scoring and run-prevention rates from ESPN's MLB standings payload. */
export function parseMlbStandings(payload: any): Map<string, BaseballRating> {
  const out = new Map<string, BaseballRating>();
  const visit = (node: any) => {
    const entries = node?.standings?.entries;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        const id = String(entry?.team?.id ?? "");
        if (!id) continue;
        const stats: any[] = entry?.stats ?? [];
        const get = (name: string) => {
          const v = stats.find((s) => s?.name === name)?.value;
          const n = typeof v === "number" ? v : Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const games = get("gamesPlayed");
        const runsFor = get("avgPointsFor");
        const runsAgainst = get("avgPointsAgainst");
        const winPct = get("winPercent");
        if (games && games > 0 && runsFor !== null && runsAgainst !== null) {
          out.set(id, {
            id,
            name: String(entry?.team?.displayName ?? ""),
            runsFor,
            runsAgainst,
            games,
            winPct: winPct ?? 0.5,
          });
        }
      }
    }
    for (const child of node?.children ?? []) visit(child);
  };
  visit(payload);
  return out;
}

export interface BaseballForecast {
  model: SportsModel;
  totals: number[];
  margins: number[];
}

export interface BaseballInput {
  homeRating: BaseballRating | null;
  awayRating: BaseballRating | null;
  homeStarter?: { era: number | null; innings: number | null } | null;
  awayStarter?: { era: number | null; innings: number | null } | null;
  /** Long-run venue run environment (1 = neutral). Applied equally to both teams. */
  parkFactor?: number;
  seed: string;
}

const PARK_FACTORS: Record<string, number> = {
  ARI: 1.02, ATL: 1.0, BAL: 1.02, BOS: 1.05, CHC: 1.01, CWS: 1.03, CIN: 1.06, CLE: 0.98,
  COL: 1.18, DET: 0.97, HOU: 0.98, KC: 1.02, LAA: 1.01, LAD: 0.97, MIA: 0.94, MIL: 1.01,
  MIN: 1.0, NYM: 0.96, NYY: 1.03, ATH: 0.96, PHI: 1.01, PIT: 0.98, SD: 0.94, SEA: 0.95,
  SF: 0.95, STL: 0.98, TB: 0.96, TEX: 1.03, TOR: 1.02, WSH: 1.0,
};

export function parkFactorFor(abbreviation: string | null | undefined): number {
  return PARK_FACTORS[String(abbreviation ?? "").toUpperCase()] ?? 1;
}

function pitcherFactor(era: number | null | undefined, innings: number | null | undefined): number | null {
  if (era === null || era === undefined || !Number.isFinite(era) || era <= 0) return null;
  if (innings !== null && innings !== undefined && innings < 25) return null;
  // A starter better than the ~4.30 league ERA suppresses the opposing run expectation; six innings of a nine-inning game.
  return clamp(0.6 + 0.4 * (era / 4.3), 0.7, 1.3);
}

/** Empirical-Bayes shrinkage toward league average; small samples move less. */
export function regressRuns(value: number, games: number): number {
  if (!Number.isFinite(value) || value <= 0) return LEAGUE_RUNS;
  const n = Number.isFinite(games) && games > 0 ? games : 0;
  const weight = n / (n + RATING_PRIOR_GAMES);
  return LEAGUE_RUNS + weight * (value - LEAGUE_RUNS);
}

function simulateExtraInnings(
  lambdaHome: number,
  lambdaAway: number,
  rng: () => number,
): { home: number; away: number } {
  let home = 0;
  let away = 0;
  // Starting with the placed runner, each half-inning scores ~1.18x a normal half-inning.
  for (let inning = 0; inning < 20; inning++) {
    const awayRuns = negativeBinomialSample((lambdaAway / 9) * EXTRA_INNING_FACTOR, 8, rng);
    away += awayRuns;
    const homeRuns = negativeBinomialSample((lambdaHome / 9) * EXTRA_INNING_FACTOR, 8, rng);
    home += homeRuns;
    if (home !== away) return { home, away };
  }
  if (rng() < 0.52) home += 1;
  else away += 1;
  return { home, away };
}

export function predictBaseball(input: BaseballInput): BaseballForecast {
  const homeOff = input.homeRating
    ? clamp(regressRuns(input.homeRating.runsFor, input.homeRating.games) / LEAGUE_RUNS, 0.72, 1.32)
    : 1;
  const awayOff = input.awayRating
    ? clamp(regressRuns(input.awayRating.runsFor, input.awayRating.games) / LEAGUE_RUNS, 0.72, 1.32)
    : 1;
  const homeDef = input.homeRating
    ? clamp(regressRuns(input.homeRating.runsAgainst, input.homeRating.games) / LEAGUE_RUNS, 0.72, 1.32)
    : 1;
  const awayDef = input.awayRating
    ? clamp(regressRuns(input.awayRating.runsAgainst, input.awayRating.games) / LEAGUE_RUNS, 0.72, 1.32)
    : 1;
  const homePitch = pitcherFactor(input.homeStarter?.era, input.homeStarter?.innings);
  const awayPitch = pitcherFactor(input.awayStarter?.era, input.awayStarter?.innings);

  let lambdaHome = LEAGUE_RUNS * homeOff * awayDef * HOME_RUN_FACTOR;
  let lambdaAway = (LEAGUE_RUNS * awayOff * homeDef) / HOME_RUN_FACTOR;
  const park = clamp(input.parkFactor ?? 1, 0.88, 1.22);
  lambdaHome *= park;
  lambdaAway *= park;
  if (awayPitch !== null) lambdaHome *= awayPitch;
  if (homePitch !== null) lambdaAway *= homePitch;
  lambdaHome = clamp(lambdaHome, 2.2, 8.5);
  lambdaAway = clamp(lambdaAway, 2.2, 8.5);

  const rng = seededRng(input.seed);
  const totals: number[] = [];
  const margins: number[] = [];
  let homeWins = 0;
  let awayWins = 0;
  for (let i = 0; i < SIM_RUNS; i++) {
    let h = negativeBinomialSample(lambdaHome, RUN_DISPERSION, rng);
    let a = negativeBinomialSample(lambdaAway, RUN_DISPERSION, rng);
    if (h === a) {
      const extras = simulateExtraInnings(lambdaHome, lambdaAway, rng);
      h += extras.home;
      a += extras.away;
    }
    totals.push(h + a);
    margins.push(h - a);
    if (h > a) homeWins++;
    else awayWins++;
  }
  const homeWinProb = homeWins / SIM_RUNS;
  const awayWinProb = awayWins / SIM_RUNS;
  totals.sort((x, y) => x - y);
  margins.sort((x, y) => x - y);
  const meanTotal = mean(totals);
  const meanMargin = mean(margins);

  const dataCompleteness = (input.homeRating ? 1 : 0) + (input.awayRating ? 1 : 0);
  const starterBonus = (homePitch !== null ? 1 : 0) + (awayPitch !== null ? 1 : 0);
  const baseConfidence = 52 + dataCompleteness * 5 + starterBonus * 4;

  const simulation: SimulationDetail = {
    runs: SIM_RUNS,
    homeWinPct: homeWinProb,
    awayWinPct: awayWinProb,
    drawPct: null,
    meanHome: lambdaHome,
    meanAway: lambdaAway,
    meanTotal,
    p10Total: quantile(totals, 0.1),
    p90Total: quantile(totals, 0.9),
    p10Margin: quantile(margins, 0.1),
    p90Margin: quantile(margins, 0.9),
    pushProb: null,
    probabilities: { homeWin: homeWinProb, awayWin: awayWinProb },
  };

  const inputs = [
    input.homeRating
      ? `${input.homeRating.name || "Home"} score ${input.homeRating.runsFor.toFixed(2)} / allow ${input.homeRating.runsAgainst.toFixed(2)} runs per game`
      : "Home team run rates unavailable — league average used",
    input.awayRating
      ? `${input.awayRating.name || "Away"} score ${input.awayRating.runsFor.toFixed(2)} / allow ${input.awayRating.runsAgainst.toFixed(2)} runs per game`
      : "Away team run rates unavailable — league average used",
    "Run rates regressed 40 games toward league average; home-field factor 1.045; starter ERA adjustment applied when available",
  ];

  return {
    model: {
      method: "Overdispersed Poisson-Gamma run simulation + extra-inning half-innings (regressed team rates, home advantage)",
      homeWinProb,
      awayWinProb,
      drawProb: null,
      expectedHome: lambdaHome,
      expectedAway: lambdaAway,
      fairSpreadHome: -roundToHalf(meanMargin),
      fairTotal: roundToHalf(meanTotal),
      confidence: Math.round(clamp(baseConfidence, 45, 78)),
      uncertainty: `80% total range ${quantile(totals, 0.1).toFixed(1)}–${quantile(totals, 0.9).toFixed(1)} runs; 80% margin range ${quantile(margins, 0.1).toFixed(1)} to ${quantile(margins, 0.9).toFixed(1)}`,
      simulation,
      inputs,
    },
    totals,
    margins,
  };
}

export function probOver(totals: number[], line: number): number {
  if (totals.length === 0) return 0.5;
  let over = 0;
  for (const t of totals) if (t > line) over++;
  return over / totals.length;
}

export function probPush(totals: number[], line: number): number {
  if (totals.length === 0) return 0;
  let push = 0;
  for (const t of totals) if (Math.abs(t - line) < 1e-9) push++;
  return push / totals.length;
}

export function probHomeCovers(margins: number[], homeLine: number): number {
  if (margins.length === 0) return 0.5;
  let cover = 0;
  for (const m of margins) if (m + homeLine > 0) cover++;
  return cover / margins.length;
}

export function baseballPicks(args: {
  gameId: string;
  gameName: string;
  startsAt: string;
  homeName: string;
  awayName: string;
  forecast: BaseballForecast;
  market: MarketQuote | null;
}): PickRecommendation[] {
  const { forecast, market, gameId, gameName, startsAt, homeName, awayName } = args;
  const m = forecast.model;
  const base = m.confidence;
  const candidates: (PickRecommendation | null)[] = [];
  const common = { gameId, sport: "mlb" as const, league: "MLB", gameName, startsAt, baseConfidence: base };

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
  const overProb = probOver(forecast.totals, totalLine);
  const underProb = 1 - overProb - probPush(forecast.totals, totalLine);
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Over ${totalLine} runs`,
      line: totalLine,
      odds: market?.total.over ?? null,
      modelProb: overProb,
      marketProb: market?.noVig.over ?? null,
      reason: `Model projects ${m.expectedHome.toFixed(2)} + ${m.expectedAway.toFixed(2)} = ${(m.expectedHome + m.expectedAway).toFixed(2)} runs`,
    }),
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Under ${totalLine} runs`,
      line: totalLine,
      odds: market?.total.under ?? null,
      modelProb: underProb,
      marketProb: market?.noVig.under ?? null,
      reason: `Model projects ${(m.expectedHome + m.expectedAway).toFixed(2)} total runs`,
    }),
  );

  const homeSpreadLine = market?.spread.homeLine ?? m.fairSpreadHome;
  const awaySpreadLine = market?.spread.awayLine ?? -m.fairSpreadHome;
  const homeCover = probHomeCovers(forecast.margins, homeSpreadLine);
  const awayCoverProb = awaySpreadProb(forecast.margins, awaySpreadLine);
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "spread",
      selection: `${homeName} ${homeSpreadLine > 0 ? "+" : ""}${homeSpreadLine}`,
      line: homeSpreadLine,
      odds: market?.spread.home ?? null,
      modelProb: homeCover,
      marketProb: market?.noVigSpread?.home ?? null,
      reason: `Model run margin ${mean(forecast.margins).toFixed(2)} (home) vs line ${homeSpreadLine}`,
      minUnpricedProb: 0.6,
    }),
    evaluateCandidate({
      ...common,
      kind: "spread",
      selection: `${awayName} ${awaySpreadLine > 0 ? "+" : ""}${awaySpreadLine}`,
      line: awaySpreadLine,
      odds: market?.spread.away ?? null,
      modelProb: awayCoverProb,
      marketProb: market?.noVigSpread?.away ?? null,
      reason: `Model run margin ${mean(forecast.margins).toFixed(2)} (home) vs away line ${awaySpreadLine}`,
      minUnpricedProb: 0.6,
    }),
  );
  return finalizePicks(candidates);
}

/** Away side covers when the away margin (-homeMargin) plus its handicap is above zero. */
export function awaySpreadProb(margins: number[], awayLine: number): number {
  if (margins.length === 0) return 0.5;
  let cover = 0;
  for (const m of margins) if (-m + awayLine > 0) cover++;
  return cover / margins.length;
}

export function teamFromCompetitor(c: any): SportsTeam | null {
  if (!c?.team) return null;
  return {
    id: String(c.team.id ?? ""),
    name: String(c.team.displayName ?? c.team.name ?? "TBD"),
    shortName: String(c.team.shortName ?? c.team.name ?? "TBD"),
    abbreviation: String(c.team.abbreviation ?? ""),
    logo: c.team.logo ?? null,
    score: c.score !== undefined && c.score !== null && c.score !== "" ? Number(c.score) : null,
    record: c.records?.[0]?.summary ?? null,
    winner: Boolean(c.winner),
  };
}

function statNumber(athlete: any, names: string[]): number | null {
  const stats = Array.isArray(athlete?.statistics) ? athlete.statistics
    : Array.isArray(athlete?.stats) ? athlete.stats : [];
  for (const stat of stats) {
    const name = String(stat?.name ?? stat?.abbreviation ?? stat?.shortDisplayName ?? "").toUpperCase();
    if (!names.includes(name)) continue;
    const raw = stat?.value ?? stat?.displayValue ?? stat?.display;
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

/** Probable starter ERA/innings when ESPN publishes them on the competition competitor. */
export function probableStarter(competitor: any): { era: number | null; innings: number | null } | null {
  const probable = competitor?.probables?.[0] ?? competitor?.probable;
  const athlete = probable?.athlete ?? probable?.player ?? probable;
  if (!athlete) return null;
  if (typeof athlete.era === "number" || typeof athlete.innings === "number") {
    return { era: athlete.era ?? null, innings: athlete.innings ?? null };
  }
  const era = statNumber(probable, ["ERA", "EARNED RUN AVERAGE"]) ?? statNumber(athlete, ["ERA", "EARNED RUN AVERAGE"]);
  const innings = statNumber(probable, ["IP", "INNINGS", "INNINGS PITCHED"])
    ?? statNumber(athlete, ["IP", "INNINGS", "INNINGS PITCHED"]);
  if (era === null && innings === null) return null;
  return { era, innings };
}

export function buildBaseballGame(ev: any, ratings: Map<string, BaseballRating>): SportsGame | null {
  const comp = ev?.competitions?.[0];
  const { home, away } = parseCompetitors(comp);
  const homeTeam = teamFromCompetitor(home);
  const awayTeam = teamFromCompetitor(away);
  if (!homeTeam || !awayTeam) return null;
  const status = eventStatus(ev);
  const forecast = predictBaseball({
    homeRating: ratings.get(homeTeam.id) ?? null,
    awayRating: ratings.get(awayTeam.id) ?? null,
    homeStarter: probableStarter(home),
    awayStarter: probableStarter(away),
    parkFactor: parkFactorFor(home?.team?.abbreviation),
    seed: `${ev.id ?? ev.uid}:${ev.date}`,
  });
  const market = toMarketQuote(parseEspnOdds(comp));
  const gameId = String(ev.id ?? ev.uid ?? `${homeTeam.id}-${awayTeam.id}`);
  const gameName = String(ev.name ?? `${awayTeam.name} at ${homeTeam.name}`);
  const picks = baseballPicks({
    gameId,
    gameName,
    startsAt: String(ev.date ?? ""),
    homeName: homeTeam.shortName || homeTeam.name,
    awayName: awayTeam.shortName || awayTeam.name,
    forecast,
    market,
  });
  const explanation = [
    `Expected runs: ${homeTeam.shortName} ${forecast.model.expectedHome.toFixed(2)} vs ${awayTeam.shortName} ${forecast.model.expectedAway.toFixed(2)}.`,
    `Win probability: ${homeTeam.shortName} ${(forecast.model.homeWinProb * 100).toFixed(1)}% / ${awayTeam.shortName} ${(forecast.model.awayWinProb * 100).toFixed(1)}%.`,
    `Fair total ${forecast.model.fairTotal.toFixed(1)} runs, fair run line ${forecast.model.fairSpreadHome > 0 ? "+" : ""}${forecast.model.fairSpreadHome.toFixed(1)} for ${homeTeam.shortName}.`,
    forecast.model.uncertainty + ".",
  ];
  return {
    id: gameId,
    sport: "mlb",
    league: "MLB",
    name: gameName,
    shortName: String(ev.shortName ?? gameName),
    date: String(ev.date ?? ""),
    status: status as SportsGame["status"],
    venue: comp?.venue?.fullName ?? null,
    round: ev?.season?.slug ?? null,
    home: homeTeam,
    away: awayTeam,
    model: forecast.model,
    market,
    picks,
    players: [],
    explanation,
  };
}

export function buildMlbBoardFromPayloads(args: {
  scoreboard: any | null;
  standings: Map<string, BaseballRating>;
  generatedAt?: string;
  standingsOk?: boolean;
}): SportsBoard {
  const generatedAt = args.generatedAt ?? new Date().toISOString();
  const events: any[] = Array.isArray(args.scoreboard?.events) ? args.scoreboard.events : [];
  const season = events[0]?.season?.year ? String(events[0].season.year) : null;
  const phase = events[0]?.season?.slug ?? null;
  const games = events
    .map((ev) => buildBaseballGame(ev, args.standings))
    .filter((g): g is SportsGame => g !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
  // Actionable top picks require a genuine verified market price; unpriced model leans stay on the game card only.
  const topPicks = rankTopPicks(games.flatMap((g) => g.picks.filter((p) => p.marketBacked)), 8);
  const scoreboardOk = args.scoreboard !== null;
  return {
    sport: "mlb",
    league: "MLB",
    label: "Baseball",
    generatedAt,
    season,
    seasonPhase: phase,
    refresh: {
      status: scoreboardOk && (args.standingsOk ?? args.standings.size > 0) ? "success" : scoreboardOk || args.standings.size > 0 ? "partial" : "failed",
      attemptedAt: generatedAt,
      sources: [
        { name: "ESPN MLB scoreboard", ok: scoreboardOk },
        { name: "ESPN MLB standings", ok: args.standingsOk ?? args.standings.size > 0 },
      ],
    },
    games,
    topPicks,
    methods: [
      "Team scoring rates blended from season runs scored and allowed per game (regressed toward the 4.5 run league average).",
      "Overdispersed Poisson-Gamma run simulation with a 1.045 home factor, venue park factor and real extra-inning half-innings; starter ERA adjusts the opposing run rate when available.",
      "Moneyline, run line and totals are compared with the no-vig price from the verified feed only. No price is invented.",
    ],
    dataNotes: [
      "Starting pitcher adjustment is applied only when a probable starter with at least 25 innings is present in the verified feed.",
      "Player props are not published by the free MLB feed; no individual player lines are shown rather than inventing them.",
    ],
  };
}

let cache: { at: number; board: SportsBoard } | null = null;
const CACHE_MS = 60_000;

export function clearMlbCache(): void {
  cache = null;
}

async function loadMlbStandings(seasonYear: number): Promise<{ map: Map<string, BaseballRating>; ok: boolean }> {
  for (const year of [seasonYear, seasonYear - 1]) {
    if (year < 2000) continue;
    const payload = await espnJson(`https://site.api.espn.com/apis/v2/sports/${MLB_SPORT_PATH}/standings?season=${year}`);
    if (payload) {
      const map = parseMlbStandings(payload);
      if (map.size > 0) return { map, ok: true };
    }
  }
  return { map: new Map(), ok: false };
}

export async function getMlbBoard(opts: { force?: boolean; now?: Date; ignoreSwitch?: boolean } = {}): Promise<SportsBoard> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString();
  if (!opts.ignoreSwitch && !(await isSportEnabled("mlb", { now }))) {
    return {
      sport: "mlb",
      league: "MLB",
      label: "Baseball",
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
  const scoreboard = await espnJson(`https://site.api.espn.com/apis/site/v2/sports/${MLB_SPORT_PATH}/scoreboard`, Boolean(opts.force));
  const events: any[] = Array.isArray(scoreboard?.events) ? scoreboard.events : [];
  const seasonYear = Number(events[0]?.season?.year ?? now.getUTCFullYear()) || now.getUTCFullYear();
  const { map, ok } = await loadMlbStandings(seasonYear);
  const board = buildMlbBoardFromPayloads({ scoreboard, standings: map, generatedAt: stamp, standingsOk: ok });
  cache = { at: now.getTime(), board };
  return board;
}
