import { basketballData, footballData } from "./data";
import { clamp } from "./math";
import { getLiveData, type LiveEvent, type LiveFreshness, type NormalizedMatch, type PlayerBox, type PlayEvent, type ProviderReport } from "./live-data";
import { predictFootballLive, type FootballLivePrediction } from "./live-football";
import { predictBasketballLive, type BasketballLivePrediction } from "./live-basketball";
import { predictBaseballLive, type BaseballLivePrediction } from "./live-baseball";
import { predictTennisLive, type TennisLivePrediction } from "./live-tennis";
import { getSportBoard } from "./sports";
import type { SportsGame } from "./sports/types";
import { projectGamePlayers, type ClosingLinesMap, type PlayerProjection } from "./live-player-projections";
import { dateWindowAround, loadClosingLines } from "./player-closing-lines";
import type { PlayerMarket } from "./basketball";
import { loadMergedNbaMarkets } from "./nba-markets";

export interface LiveTip {
  label: string;
  prob: number;
  fairOdds: number;
  delta: number;
  strength: "strong" | "lean" | "thin";
}

export interface LiveMatchMeta {
  provider: string;
  sources: string[];
  updatedAt: string;
  conflicts: string[];
  completeness: number;
  hasStats: boolean;
  hasEvents: boolean;
  hasBoxscore: boolean;
}

export interface LiveFootballMatch {
  sport: "football";
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  clock: string;
  period: number;
  minute: number;
  progress: number;
  home: { name: string; short: string; abbr: string; score: number };
  away: { name: string; short: string; abbr: string; score: number };
  homeProb: number;
  drawProb: number;
  awayProb: number;
  preHome: number;
  preDraw: number;
  preAway: number;
  redHome: number;
  redAway: number;
  tips: LiveTip[];
  note: string;
  prediction: FootballLivePrediction;
  homeStats: Record<string, number>;
  awayStats: Record<string, number>;
  events: LiveEvent[];
  liveInput?: { lh: number; la: number };
  meta: LiveMatchMeta;
}

export interface LiveBasketballGame {
  sport: "basketball";
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  clock: string;
  period: number;
  progress: number;
  home: { name: string; short: string; abbr: string; score: number };
  away: { name: string; short: string; abbr: string; score: number };
  homeProb: number;
  awayProb: number;
  preHome: number;
  preAway: number;
  projectedHome: number;
  projectedAway: number;
  projectedTotal: number;
  tips: LiveTip[];
  note: string;
  prediction: BasketballLivePrediction;
  players: PlayerProjection[];
  plays?: PlayEvent[];
  homeStats: Record<string, number>;
  awayStats: Record<string, number>;
  liveInput?: { predHome: number; predAway: number; sigmaMargin: number };
  meta: LiveMatchMeta;
}

export interface LiveMlbGame {
  sport: "mlb";
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  clock: string;
  period: number;
  progress: number;
  home: { name: string; short: string; abbr: string; score: number };
  away: { name: string; short: string; abbr: string; score: number };
  homeProb: number;
  awayProb: number;
  preHome: number;
  preAway: number;
  projectedHome: number;
  projectedAway: number;
  projectedTotal: number;
  tips: LiveTip[];
  note: string;
  prediction: BaseballLivePrediction;
  situation: {
    half: "top" | "bottom";
    outs: number;
    bases: { first: boolean; second: boolean; third: boolean };
    balls: number;
    strikes: number;
  };
  players: PlayerBox[];
  plays: PlayEvent[];
  homeStats: Record<string, number>;
  awayStats: Record<string, number>;
  liveInput?: { homeRunsPerGame: number; awayRunsPerGame: number };
  meta: LiveMatchMeta;
}

export interface LiveTennisMatch {
  sport: "tennis";
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  clock: string;
  progress: number;
  home: { name: string; short: string; abbr: string; score: number };
  away: { name: string; short: string; abbr: string; score: number };
  homeProb: number;
  awayProb: number;
  preHome: number;
  preAway: number;
  sets: Array<{ a: number; b: number }>;
  gamesA: number;
  gamesB: number;
  pointsA: number | null;
  pointsB: number | null;
  projectedSetScore: { a: number; b: number };
  projectedTotalGames: number;
  tips: LiveTip[];
  note: string;
  prediction: TennisLivePrediction;
  liveInput?: { holdA: number; holdB: number; homeProb: number };
  meta: LiveMatchMeta;
}

export interface LiveBoard {
  fetchedAt: string;
  football: LiveFootballMatch[];
  basketball: LiveBasketballGame[];
  mlb: LiveMlbGame[];
  tennis: LiveTennisMatch[];
  ok: boolean;
  providers: ProviderReport[];
  conflicts: Array<{ matchId: string; field: string; sources: string; chosen: string }>;
  cache?: "hit" | "miss";
  freshness: LiveFreshness;
}

export interface InPlayFootballInput {
  lh: number;
  la: number;
  homeScore: number;
  awayScore: number;
  minute: number;
  redHome?: number;
  redAway?: number;
  regulationMinutes?: number;
}

export function inPlayFootball(input: InPlayFootballInput): { home: number; draw: number; away: number } {
  const p = predictFootballLive(input);
  return { home: p.home, draw: p.draw, away: p.away };
}

export interface InPlayBasketballInput {
  predMargin: number;
  predTotal: number;
  sigmaMargin: number;
  homeScore: number;
  awayScore: number;
  elapsedFraction: number;
  regulationMinutes?: number;
}

export function inPlayBasketball(input: InPlayBasketballInput): {
  home: number;
  away: number;
  projectedHome: number;
  projectedAway: number;
  projectedTotal: number;
} {
  const predHome = input.predTotal / 2 + input.predMargin / 2;
  const predAway = input.predTotal / 2 - input.predMargin / 2;
  const p = predictBasketballLive({
    predHome,
    predAway,
    sigmaMargin: input.sigmaMargin,
    homeScore: input.homeScore,
    awayScore: input.awayScore,
    elapsedFraction: input.elapsedFraction,
  });
  return {
    home: p.home,
    away: p.away,
    projectedHome: p.projectedHome,
    projectedAway: p.projectedAway,
    projectedTotal: p.projectedTotal,
  };
}

function strength(strengthData: { att?: number; def?: number } | undefined) {
  return { att: strengthData?.att ?? 0, def: strengthData?.def ?? 0 };
}

function liveTip(
  labelFor: (key: "home" | "draw" | "away") => string,
  probs: { home: number; draw: number; away: number },
  pre: { home: number; draw: number; away: number },
): LiveTip {
  const entries: ["home" | "draw" | "away", number][] = [
    ["home", probs.home],
    ["draw", probs.draw],
    ["away", probs.away],
  ];
  entries.sort((a, b) => b[1] - a[1]);
  const [key, prob] = entries[0];
  return {
    label: labelFor(key),
    prob,
    fairOdds: prob > 0 ? 1 / prob : 0,
    delta: prob - pre[key],
    strength: prob >= 0.6 ? "strong" : prob >= 0.45 ? "lean" : "thin",
  };
}

function metaFor(m: NormalizedMatch): LiveMatchMeta {
  return {
    provider: m.provider,
    sources: m.sources,
    updatedAt: new Date(m.updatedAt).toISOString(),
    conflicts: m.conflicts.map((c) => `${c.field}: ${c.from} → ${c.chosen}`),
    completeness: m.quality.completeness,
    hasStats: m.quality.hasStats,
    hasEvents: m.quality.hasEvents,
    hasBoxscore: m.quality.hasBoxscore,
  };
}

function footballPriors(match: NormalizedMatch, fdata: any): { lh: number; la: number; matched: boolean } {
  const model = fdata.models?.[match.league] ?? { mu: Math.log(1.35), homeAdv: 0.22 };
  const ht = fdata.teams?.[`${match.league}:${match.home.key}`] ?? fdata.teams?.[match.home.key];
  const at = fdata.teams?.[`${match.league}:${match.away.key}`] ?? fdata.teams?.[match.away.key];
  const hs = strength(ht);
  const as = strength(at);
  const lh = Math.max(0.2, Math.exp(model.mu + model.homeAdv + hs.att + as.def));
  const la = Math.max(0.2, Math.exp(model.mu + as.att + hs.def));
  return { lh, la, matched: Boolean(ht && at) };
}

function parseClockLeftMin(clock: string): number | undefined {
  const m = String(clock ?? "").match(/(\d+):(\d+)/);
  if (!m) return undefined;
  return Number(m[1]) + Number(m[2]) / 60;
}

function buildFootballMatch(match: NormalizedMatch, fdata: any): LiveFootballMatch {
  const priors = footballPriors(match, fdata);
  const pre = predictFootballLive({ lh: priors.lh, la: priors.la, homeScore: 0, awayScore: 0, minute: 0 });
  const prediction = predictFootballLive({
    lh: priors.lh,
    la: priors.la,
    homeScore: match.home.score,
    awayScore: match.away.score,
    minute: match.minute,
    redHome: match.redHome,
    redAway: match.redAway,
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    events: match.events,
  });
  if (!priors.matched) {
    prediction.drivers.push("Pre-match team ratings unavailable for this provider; using league-average scoring prior");
  }
  const labelFor = (k: "home" | "draw" | "away") =>
    k === "home" ? `${match.home.short} win` : k === "away" ? `${match.away.short} win` : "Draw";
  const tips = [liveTip(labelFor, { home: prediction.home, draw: prediction.draw, away: prediction.away }, { home: pre.home, draw: pre.draw, away: pre.away })];
  const left = Math.max(1, Math.round(90 - match.minute));
  const note = `Live model: ${match.home.score}–${match.away.score} at ${match.minute ? Math.round(match.minute) + "'" : "kickoff"} with ${left} minute${left === 1 ? "" : "s"} left, using shot quality, momentum, game situation and ${match.redHome + match.redAway} red card${match.redHome + match.redAway === 1 ? "" : "s"}.`;
  return {
    sport: "football",
    id: match.id,
    league: match.league,
    leagueName: match.leagueName,
    leagueShort: match.leagueShort,
    kickoff: match.kickoff,
    clock: match.clock,
    period: match.period,
    minute: match.minute,
    progress: match.progress,
    home: { name: match.home.name, short: match.home.short, abbr: match.home.abbr, score: match.home.score },
    away: { name: match.away.name, short: match.away.short, abbr: match.away.abbr, score: match.away.score },
    homeProb: prediction.home,
    drawProb: prediction.draw,
    awayProb: prediction.away,
    preHome: pre.home,
    preDraw: pre.draw,
    preAway: pre.away,
    redHome: match.redHome,
    redAway: match.redAway,
    tips,
    note,
    prediction,
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    events: match.events,
    liveInput: { lh: priors.lh, la: priors.la },
    meta: metaFor(match),
  };
}

function buildBasketballGame(match: NormalizedMatch, bdata: any, closingLines?: ClosingLinesMap, liveMarkets?: PlayerMarket[]): LiveBasketballGame {
  const lgData = bdata.league ?? { avgPoints: 114, homeBoost: 1.03, sigmaMargin: 11.5 };
  const ht = bdata.teams?.[match.home.abbr];
  const at = bdata.teams?.[match.away.abbr];
  const hOff = ht?.off ?? 1;
  const hDef = ht?.def ?? 1;
  const hPace = ht?.pace ?? 1;
  const aOff = at?.off ?? 1;
  const aDef = at?.def ?? 1;
  const aPace = at?.pace ?? 1;
  const paceMatch = (hPace + aPace) / 2;
  const homeBoost = ht && at ? lgData.homeBoost : 1.02;
  const predHome = Math.max(60, lgData.avgPoints * hOff * aDef * paceMatch * (ht && at ? homeBoost : 1.02));
  const predAway = Math.max(60, lgData.avgPoints * aOff * hDef * paceMatch * (ht && at ? 2 - homeBoost : 1.02));
  const sigmaMargin = Number(lgData.sigmaMargin) || 11.5;

  const clockLeftMin = parseClockLeftMin(match.clock);
  const pre = predictBasketballLive({
    predHome,
    predAway,
    sigmaMargin,
    homeScore: 0,
    awayScore: 0,
    period: 1,
    clockLeftMin: 12,
  });
  const prediction = predictBasketballLive({
    predHome,
    predAway,
    sigmaMargin,
    homeScore: match.home.score,
    awayScore: match.away.score,
    period: clockLeftMin != null ? match.period : undefined,
    clockLeftMin,
    elapsedFraction: clockLeftMin != null ? undefined : match.progress,
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    plays: match.plays,
  });
  if (!ht || !at) {
    prediction.drivers.push("Pre-match team ratings unavailable for this provider; using league-average efficiency and pace");
  }

  const elapsedMin = match.period <= 4 ? match.progress * 48 : Math.min(48, match.progress * 48);
  const remainingMin =
    match.period <= 4
      ? Math.max(0, (1 - match.progress) * 48)
      : Math.max(0, (1.25 - match.progress) * 48);
  const players = projectGamePlayers(match, {
    remainingMin,
    elapsedMin,
    otProb: prediction.overtimeProb,
    projectedMargin: prediction.projectedMargin,
    paceFactor: {
      home: clamp(prediction.pace.home / Math.max(60, predHome), 0.85, 1.15),
      away: clamp(prediction.pace.away / Math.max(60, predAway), 0.85, 1.15),
    },
    storedPlayers: bdata.players ?? {},
    closingLines,
    liveMarkets,
  });

  const labelFor = (k: "home" | "draw" | "away") =>
    k === "home" ? `${match.home.short} win` : `${match.away.short} win`;
  const tips = [
    liveTip(
      labelFor,
      { home: prediction.home, draw: 0, away: prediction.away },
      { home: pre.home, draw: 0, away: pre.away },
    ),
  ];
  const periodLabel = match.period <= 4 ? `Q${match.period}` : `OT${match.period - 4}`;
  const note = `Live model: ${match.home.score}–${match.away.score} (${periodLabel}${match.clock ? " " + match.clock : ""}), using live pace, scoring efficiency, momentum and ${match.plays.length} plays; projects ${prediction.projectedHome.toFixed(0)}–${prediction.projectedAway.toFixed(0)}.`;
  return {
    sport: "basketball",
    id: match.id,
    league: match.league,
    leagueName: match.leagueName,
    leagueShort: match.leagueShort,
    kickoff: match.kickoff,
    clock: match.clock,
    period: match.period,
    progress: clamp(match.progress, 0, 1),
    home: { name: match.home.name, short: match.home.short, abbr: match.home.abbr, score: match.home.score },
    away: { name: match.away.name, short: match.away.short, abbr: match.away.abbr, score: match.away.score },
    homeProb: prediction.home,
    awayProb: prediction.away,
    preHome: pre.home,
    preAway: pre.away,
    projectedHome: prediction.projectedHome,
    projectedAway: prediction.projectedAway,
    projectedTotal: prediction.projectedTotal,
    tips,
    note,
    prediction,
    players,
    plays: match.plays,
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    liveInput: { predHome, predAway, sigmaMargin },
    meta: metaFor(match),
  };
}

interface MlbPrior {
  homeLambda: number;
  awayLambda: number;
}

function mlbPriorFor(match: NormalizedMatch, games: SportsGame[] | null): MlbPrior | null {
  if (!games) return null;
  const g = games.find((x) => x.home?.abbreviation === match.home.abbr && x.away?.abbreviation === match.away.abbr);
  if (!g) return null;
  const homeLambda = clamp(g.model.expectedHome, 2, 8);
  const awayLambda = clamp(g.model.expectedAway, 2, 8);
  if (!Number.isFinite(homeLambda) || !Number.isFinite(awayLambda)) return null;
  return { homeLambda, awayLambda };
}

function buildMlbGame(match: NormalizedMatch, prior: MlbPrior | null): LiveMlbGame {
  const homeLambda = prior?.homeLambda ?? 4.5;
  const awayLambda = prior?.awayLambda ?? 4.5;
  const d = match.detail;
  const situation = {
    half: (d?.half ?? "top") as "top" | "bottom",
    outs: clamp(Math.round(d?.outs ?? 0), 0, 2),
    bases: { first: Boolean(d?.bases?.first), second: Boolean(d?.bases?.second), third: Boolean(d?.bases?.third) },
    balls: Math.max(0, Math.round(d?.balls ?? 0)),
    strikes: Math.max(0, Math.round(d?.strikes ?? 0)),
  };
  const pre = predictBaseballLive({ homeRunsPerGame: homeLambda, awayRunsPerGame: awayLambda, homeScore: 0, awayScore: 0, inning: 1, half: "top", outs: 0 });
  const prediction = predictBaseballLive({
    homeRunsPerGame: homeLambda,
    awayRunsPerGame: awayLambda,
    homeScore: match.home.score,
    awayScore: match.away.score,
    inning: match.period,
    half: situation.half,
    outs: situation.outs,
    bases: situation.bases,
  });
  if (!prior) prediction.drivers.push("Pre-match run ratings unavailable for this game; using league-average scoring (4.5 runs per team).");
  const labelFor = (k: "home" | "draw" | "away") =>
    k === "home" ? `${match.home.short} win` : `${match.away.short} win`;
  const tips = [liveTip(labelFor, { home: prediction.home, draw: 0, away: prediction.away }, { home: pre.home, draw: 0, away: pre.away })];
  const baseText = [situation.bases.first ? "1B" : "", situation.bases.second ? "2B" : "", situation.bases.third ? "3B" : ""].filter(Boolean).join("/");
  const halfLabel = `${situation.half === "top" ? "Top" : "Bot"} ${match.period}`;
  const note = `Live model: ${match.home.short} ${match.home.score}–${match.away.score} ${match.away.short} (${halfLabel}, ${situation.outs} out${situation.outs === 1 ? "" : "s"}, ${baseText || "bases empty"}); projects final ${prediction.homeExpFinal.toFixed(1)}–${prediction.awayExpFinal.toFixed(1)}.`;
  return {
    sport: "mlb",
    id: match.id,
    league: match.league,
    leagueName: match.leagueName,
    leagueShort: match.leagueShort,
    kickoff: match.kickoff,
    clock: match.clock,
    period: match.period,
    progress: clamp(match.progress, 0, 1),
    home: { name: match.home.name, short: match.home.short, abbr: match.home.abbr, score: match.home.score },
    away: { name: match.away.name, short: match.away.short, abbr: match.away.abbr, score: match.away.score },
    homeProb: prediction.home,
    awayProb: prediction.away,
    preHome: pre.home,
    preAway: pre.away,
    projectedHome: prediction.homeExpFinal,
    projectedAway: prediction.awayExpFinal,
    projectedTotal: prediction.homeExpFinal + prediction.awayExpFinal,
    tips,
    note,
    prediction,
    situation,
    players: match.players,
    plays: match.plays,
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    liveInput: { homeRunsPerGame: homeLambda, awayRunsPerGame: awayLambda },
    meta: metaFor(match),
  };
}

interface TennisPrior {
  holdA: number;
  holdB: number;
  homeProb: number;
}

const nameKey = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/[^a-z]+/g, "");

function tennisPriorFor(match: NormalizedMatch, games: SportsGame[] | null): TennisPrior | null {
  if (!games) return null;
  const hk = nameKey(match.home.name);
  const ak = nameKey(match.away.name);
  const g = games.find((x) => {
    const gh = nameKey(x.home?.name);
    const ga = nameKey(x.away?.name);
    return (gh === hk && ga === ak) || (gh === ak && ga === hk);
  });
  if (!g) return null;
  const same = nameKey(g.home?.name) === hk;
  const probs = g.model.simulation?.probabilities ?? {};
  const holdA = clamp(same ? probs.holdA ?? 0.72 : probs.holdB ?? 0.72, 0.3, 0.95);
  const holdB = clamp(same ? probs.holdB ?? 0.72 : probs.holdA ?? 0.72, 0.3, 0.95);
  const homeProb = same ? g.model.homeWinProb : g.model.awayWinProb;
  if (!Number.isFinite(homeProb)) return null;
  return { holdA, holdB, homeProb };
}

function buildTennisMatch(match: NormalizedMatch, prior: TennisPrior | null): LiveTennisMatch {
  const holdA = prior?.holdA ?? 0.72;
  const holdB = prior?.holdB ?? 0.72;
  const d = match.detail;
  const setsA = match.home.score;
  const setsB = match.away.score;
  const gamesA = Math.max(0, Math.round(d?.gamesA ?? 0));
  const gamesB = Math.max(0, Math.round(d?.gamesB ?? 0));
  const pointsA = d?.pointsFirst ?? null;
  const pointsB = d?.pointsSecond ?? null;
  const serveFirst: "a" | "b" = d?.serveFirst === "second" ? "b" : "a";
  const bestOf: 3 | 5 = setsA >= 2 || setsB >= 2 ? 5 : 3;
  const pre = predictTennisLive({ holdA, holdB, bestOf: 3, setsA: 0, setsB: 0, gamesA: 0, gamesB: 0, pointsA: null, pointsB: null, serveFirst: "a" });
  const prediction = predictTennisLive({ holdA, holdB, bestOf, setsA, setsB, gamesA, gamesB, pointsA, pointsB, serveFirst });
  if (!prior) prediction.drivers.push("Pre-match serve hold rates unavailable for this match; using 72% holds for both players.");
  const preHome = prior?.homeProb ?? pre.home;
  const labelFor = (k: "home" | "draw" | "away") =>
    k === "home" ? `${match.home.short} win` : `${match.away.short} win`;
  const tips = [liveTip(labelFor, { home: prediction.home, draw: 0, away: prediction.away }, { home: preHome, draw: 0, away: 1 - preHome })];
  const completed = (d?.sets ?? []).map((s) => `${s.a}-${s.b}`).join(", ");
  const scoreLine = `${completed ? completed + ", " : ""}${gamesA}-${gamesB}`;
  const note = `Live model: ${match.home.short} vs ${match.away.short} ${scoreLine} in set ${setsA + setsB + 1}${pointsA != null && pointsB != null ? ` at ${pointsA}-${pointsB} points` : ""}; ${match.home.short} ${(prediction.home * 100).toFixed(1)}% to win, likely final sets ${prediction.projectedSetScore.a}-${prediction.projectedSetScore.b}.`;
  return {
    sport: "tennis",
    id: match.id,
    league: match.league,
    leagueName: match.leagueName,
    leagueShort: match.leagueShort,
    kickoff: match.kickoff,
    clock: match.clock,
    progress: clamp(match.progress, 0, 1),
    home: { name: match.home.name, short: match.home.short, abbr: match.home.abbr, score: setsA },
    away: { name: match.away.name, short: match.away.short, abbr: match.away.abbr, score: setsB },
    homeProb: prediction.home,
    awayProb: prediction.away,
    preHome,
    preAway: 1 - preHome,
    sets: d?.sets ?? [],
    gamesA,
    gamesB,
    pointsA,
    pointsB,
    projectedSetScore: prediction.projectedSetScore,
    projectedTotalGames: prediction.projectedTotalGames,
    tips,
    note,
    prediction,
    liveInput: { holdA, holdB, homeProb: preHome },
    meta: metaFor(match),
  };
}

async function preMatchGames(sport: "mlb" | "tennis", needed: boolean): Promise<SportsGame[] | null> {
  if (!needed) return null;
  try {
    const board = await getSportBoard(sport);
    if (board.disabled) return null;
    return board.games;
  } catch (e) {
    console.error("live pre-match board", sport, e);
    return null;
  }
}

export async function getLiveBoard(opts: { force?: boolean } = {}): Promise<LiveBoard> {
  const fdata = footballData();
  const bdata = basketballData();
  const data = await getLiveData({ force: opts.force });
  const footballMatches = data.football
    .map((m) => buildFootballMatch(m, fdata))
    .sort((a, b) => b.progress - a.progress);
  const closingByDate = new Map<string, ClosingLinesMap>();
  const liveDates = Array.from(new Set(data.basketball.map((m) => (m.kickoff || new Date().toISOString()).slice(0, 10))));
  for (const date of liveDates) {
    try {
      const map = await loadClosingLines("basketball", dateWindowAround(date, 1));
      closingByDate.set(date, map);
    } catch (e) {
      console.error("load closing lines", e);
      closingByDate.set(date, {});
    }
  }
  let liveMarkets: PlayerMarket[] = [];
  if (data.basketball.length) {
    try {
      const merged = await loadMergedNbaMarkets(!!opts.force);
      liveMarkets = merged.markets.filter((m) => m.isLive === true);
    } catch (e) {
      console.error("load live NBA markets", e);
    }
  }
  const basketballGames = data.basketball
    .map((m) => buildBasketballGame(m, bdata, closingByDate.get((m.kickoff || new Date().toISOString()).slice(0, 10)), liveMarkets))
    .sort((a, b) => b.progress - a.progress);
  const [mlbBoardGames, tennisBoardGames] = await Promise.all([
    preMatchGames("mlb", data.mlb.length > 0),
    preMatchGames("tennis", data.tennis.length > 0),
  ]);
  const mlbGames = data.mlb
    .map((m) => buildMlbGame(m, mlbPriorFor(m, mlbBoardGames)))
    .sort((a, b) => b.progress - a.progress);
  const tennisMatches = data.tennis
    .map((m) => buildTennisMatch(m, tennisPriorFor(m, tennisBoardGames)))
    .sort((a, b) => b.progress - a.progress);
  return {
    fetchedAt: data.fetchedAt,
    football: footballMatches,
    basketball: basketballGames,
    mlb: mlbGames,
    tennis: tennisMatches,
    ok: data.providers.some((p) => p.ok),
    providers: data.providers,
    conflicts: data.conflicts,
    cache: data.cache,
    freshness: data.freshness,
  };
}
