import { basketballData, footballData } from "./data";
import { clamp } from "./math";
import { getLiveData, type LiveEvent, type LiveFreshness, type NormalizedMatch, type ProviderReport } from "./live-data";
import { predictFootballLive, type FootballLivePrediction } from "./live-football";
import { predictBasketballLive, type BasketballLivePrediction } from "./live-basketball";
import { projectGamePlayers, type PlayerProjection } from "./live-player-projections";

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
  homeStats: Record<string, number>;
  awayStats: Record<string, number>;
  meta: LiveMatchMeta;
}

export interface LiveBoard {
  fetchedAt: string;
  football: LiveFootballMatch[];
  basketball: LiveBasketballGame[];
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
    meta: metaFor(match),
  };
}

function buildBasketballGame(match: NormalizedMatch, bdata: any): LiveBasketballGame {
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
    homeStats: match.home.stats,
    awayStats: match.away.stats,
    meta: metaFor(match),
  };
}

export async function getLiveBoard(opts: { force?: boolean } = {}): Promise<LiveBoard> {
  const fdata = footballData();
  const bdata = basketballData();
  const data = await getLiveData({ force: opts.force });
  const footballMatches = data.football
    .map((m) => buildFootballMatch(m, fdata))
    .sort((a, b) => b.progress - a.progress);
  const basketballGames = data.basketball
    .map((m) => buildBasketballGame(m, bdata))
    .sort((a, b) => b.progress - a.progress);
  return {
    fetchedAt: data.fetchedAt,
    football: footballMatches,
    basketball: basketballGames,
    ok: data.providers.some((p) => p.ok),
    providers: data.providers,
    conflicts: data.conflicts,
    cache: data.cache,
    freshness: data.freshness,
  };
}
