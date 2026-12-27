import { basketballData } from "./data";
import { ESPN_BASE, espnJson, istDateString, mapLimit, parseCompetitors, parseEspnOdds, type ParsedOdds } from "./espn";
import { BBALL_DURATION_MS, FINISHED_WINDOW_MS } from "./tab-window";
import { clamp, mean, phi, stdev, studentTCdf, weightedMean } from "./math";
import { pct, type Verdict } from "./format";
import type { Selection } from "./football";
import {
  availabilityWeight, buildBasketballIntel, summarizeAvailability,
  type AvailabilityPlayer, type MatchIntel, type TeamIntel,
} from "./intel";
import { computeGapProfile, gapNote as describeGap, logStat, type GapStat } from "./basketball-gap";
import { plattCalibrate, powerNoVig } from "./odds";
import { summariseRefresh, type BoardRefresh } from "./refresh";
import { applyPlatt } from "./calibration";
import { projectPlayerPregame, type PlayerProjectionSummary } from "./player-projections";
import { softnessWeight, staleLineSignal, correlatedPropPairs, type CorrelatedPair } from "./market-edges";
import { forecastMinutes } from "./minutes-model";
import { simulateBasketball, hashSeed } from "./monte-carlo";
import { fitCovariance } from "./covariance";
import { loadMergedNbaMarkets } from "./nba-markets";
import { LIVE_QUOTE_MAX_AGE_MS, PREGAME_QUOTE_MAX_AGE_MS, normPersonName, playerNamesMatch, quoteAgeSec, teamNamesMatch } from "./market-matching";
import { addMiss, buildBuyTarget, marketPairNoVig, mergeCoverageSources, rankValueGaps, type BuyTarget, type MissReason, type SourceCoverage, type SportCoverage, type ValueGap } from "./value-gaps";
import { recordPlayerClosingLines, type ClosingLineInput } from "./player-closing-lines";
import {
  DEFAULT_PROP_RULES, DEFAULT_SETTINGS, calibrateBasketballTeam, segmentSettings,
  type ModelSettings, type PropRuleSettings,
} from "./model-settings";

const ALIAS: Record<string, string> = { GS: "GSW", NO: "NOP", NY: "NYK", SA: "SAS", UTAH: "UTA", WSH: "WAS" };
const normAbbr = (a: string) => ALIAS[a] ?? a;

/**
 * Schedule/fatigue effect in points for one team: back-to-backs and heavy
 * congestion cost energy, long rest gives a small freshness edge, and Denver's
 * altitude helps the home side while penalising the visitor.
 */
/** Empirical-Bayes shrinkage of early-season efficiency factors toward league average (1.0). */
export function regressTeamFactor(factor: number, gamesPlayed: number, priorGames = 12): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  const gp = Number.isFinite(gamesPlayed) && gamesPlayed > 0 ? gamesPlayed : 0;
  const weight = gp / (gp + priorGames);
  return 1 + weight * (factor - 1);
}

export function nbaSchedulePoints(intel: TeamIntel, venueHome: string, teamAbbr: string): number {
  let pts = 0;
  if (intel.restDays != null) {
    if (intel.restDays === 0) pts -= 1.8;
    else if (intel.restDays === 1) pts -= 0.5;
    else if (intel.restDays >= 3) pts += 0.25;
  }
  if (intel.congestion === "very_busy") pts -= 0.6;
  else if (intel.congestion === "busy") pts -= 0.25;
  if (normAbbr(venueHome) === "DEN") pts += normAbbr(teamAbbr) === "DEN" ? 0.3 : -0.5;
  return Math.round(pts * 10) / 10;
}

export type BballStat = "pts" | "reb" | "ast" | "tpm" | "pra";

export interface PropPick {
  key: string;
  stat: BballStat;
  statLabel: string;
  line: number;
  side: "over" | "under";
  prob: number;
  /** Walk-forward Platt calibrated probability from the stored prop backtest. */
  calibratedProb: number;
  uncertainty: number;
  gapApplied?: boolean;
  mu: number;
  sd: number;
  hitSeason: { hits: number; n: number; rate: number };
  hitLast10: { hits: number; n: number; rate: number };
  hitPrev: { hits: number; n: number; rate: number } | null;
  consistency: number;
  verdict: Verdict;
  kind: "recommended" | "alt" | "milestone";
  /** True when this exact line is the bookmaker's main real line for the player and stat. */
  isMainLine?: boolean;
  oppFactor: number;
  blendedHit: number;
  baselineMu?: number;
  baselineProb?: number;
  gapLift?: number;
  gapNote?: string;
  hitWithout?: { hits: number; n: number; rate: number } | null;
  playerId?: string;
  playerName?: string;
  team?: string;
  opp?: string;
  pos?: string;
  /** True only when a genuine bookmaker player market matches this player, stat, side and exact line. */
  marketVerified?: boolean;
  /** Provider/bookmaker timestamp for the verified quote. */
  quoteTimestamp?: string | null;
  /** Provider event identifier for the verified quote. */
  eventId?: string | null;
  /** Timestamp when the provider response was successfully fetched. */
  quoteRetrievedAt?: string | null;
  /** Where the line came from. Model thresholds are never presented as bookmaker offerings. */
  lineSource?: "model" | "bookmaker";
  bookmaker?: string | null;
  /** Every bookmaker whose live feed quoted this exact player, stat, side and line. */
  bookmakers?: string[];
  decimalOdds?: number | null;
  /** No-vig probability for this side from the same bookmaker's over/under pair. */
  noVigProb?: number | null;
  source?: string;
  /** A model projection is shown as analysis (watchlist) until a verified bookmaker market exists. */
  actionable?: boolean;
  /** Quote predates the current lineup-gap news window (bookmakers usually take 15–30 min to reprice props). */
  staleNewsLine?: boolean;
  /** Percentage price improvement from taking the best bookmaker price over the worst one for this exact line. */
  priceShoppingLift?: number;
  /** Number of bookmakers quoting this exact player, stat and line. */
  bookCount?: number;
}

/** A genuine bookmaker player-prop market (one row per player, market, exact line, bookmaker and source). */
export interface PlayerMarket {
  playerId: string;
  playerName: string;
  matchId: string;
  stat: BballStat;
  line: number;
  overOdds: number;
  underOdds: number;
  bookmaker: string;
  source: string;
  providerTimestamp?: string | null;
  retrievedAt?: string;
  eventHomeTeam?: string;
  eventAwayTeam?: string;
  commenceTime?: string;
  isLive?: boolean;
  /** Provider's own main/alternate classification, when it supplies one. */
  isMain?: boolean;
}

export interface BballPlayer {
  id: string;
  name: string;
  team: string;
  teamName: string;
  opp: string;
  oppName: string;
  pos: string;
  min: number;
  minutesLast5: number;
  minutesTrend: number;
  availability: AvailabilityPlayer | null;
  teammatesOut: string[];
  gameId: string;
  ppg: number;
  rpg: number;
  apg: number;
  recommended: PropPick[];
  allProps: PropPick[];
  dots: string[];
  risks: string[];
  projection?: PlayerProjectionSummary;
  minutesForecast?: { expected: number; low: number; high: number };
  /** Fitted same-player stat correlations from this player's own game logs. */
  statCorrelation?: Partial<Record<BballStat, Partial<Record<BballStat, number>>>>;
}

export interface GapEdge {
  playerId: string;
  playerName: string;
  team: string;
  opp: string;
  gameId: string;
  stat: BballStat;
  statLabel: string;
  line: number;
  side: "over" | "under";
  prob: number;
  baselineProb: number;
  gapLift: number;
  mu: number;
  baselineMu: number;
  hitWithout: { hits: number; n: number; rate: number } | null;
  missing: string[];
  reason: string;
}

export interface BballTeamSide {
  abbr: string;
  name: string;
  short: string;
  elo: number;
  off: number;
  def: number;
  pace: number;
  season: { gp: number; w: number; l: number; ppg: number; oppPpg: number };
  last10: { date: string; opp: string; pts: number; oppPts: number; w: boolean }[];
  missing?: boolean;
}

export interface BballGame {
  id: string;
  kickoff: string;
  status: string;
  statusState: string;
  homeScore?: number | null;
  awayScore?: number | null;
  homeHtScore?: number | null;
  awayHtScore?: number | null;
  completedAt?: string | null;
  home: BballTeamSide;
  away: BballTeamSide;
  predHome: number;
  predAway: number;
  predTotal: number;
  predMargin: number;
  homeWin: number;
  /** Seeded Monte Carlo simulation of the normal team model (diagnostic, analytic values remain canonical). */
  monteCarlo?: { samples: number; homeWin: number; meanMargin: number; meanTotal: number; totalP10: number; totalP90: number };
  odds: ParsedOdds | null;
  markets: Selection[];
  topPicks: Selection[];
  dots: string[];
  risks: string[];
  bestEdge: Selection | null;
  marketGap: Selection | null;
  intel: MatchIntel;
  availabilityShift: { home: number; away: number; total: number };
  rotation: { homeMissingMinutes: number; awayMissingMinutes: number };
  /** Strongest pre-match market that passes the recommendation qualification checks. */
  topMarket?: import("./decision").TopMarket | null;
  /** Full match detail kept for the expandable card when the list payload omits it. */
  cardDetail?: {
    markets: Selection[];
    odds: ParsedOdds | null;
    bestEdge: Selection | null;
    marketGap: Selection | null;
  };
}

export interface BballConnection {
  gameId: string;
  matchup: string;
  outPlayer: string;
  outStatus: string;
  beneficiary: string;
  beneficiaryTeam: string;
  reason: string;
}

export interface BasketballBoard {
  fetchedAt: string;
  ratingsThrough: string;
  games: BballGame[];
  players: BballPlayer[];
  topPicks: PropPick[];
  lottery: PropPick[];
  gapEdges: GapEdge[];
  topGaps: ValueGap[];
  experimentalGaps: ValueGap[];
  buyTargets: Array<BuyTarget & { playerId: string; playerName: string; team: string; opp: string; gameId: string; mu: number; sd: number; uncertainty: number }>;
  coverage: SportCoverage;
  oddsSources: SourceCoverage[];
  connections: BballConnection[];
  live: boolean;
  source: string;
  league: { avgPoints: number; sigmaTotal: number; sigmaMargin: number };
  refresh?: BoardRefresh;
}

const STAT_LABEL: Record<BballStat, string> = { pts: "Points", reb: "Rebounds", ast: "Assists", tpm: "Threes", pra: "Pts + Reb + Ast" };
const MILESTONES: Record<BballStat, number[]> = {
  pts: [20.5, 25.5, 30.5, 35.5, 40.5],
  reb: [8.5, 10.5, 12.5, 15.5],
  ast: [5.5, 8.5, 10.5, 12.5],
  tpm: [2.5, 3.5, 4.5, 5.5],
  pra: [25.5, 35.5, 45.5, 55.5],
};

const PROP_CALIBRATION: Record<BballStat, { a: number; b: number }> = {
  pts: { a: -0.1, b: 0.84 },
  reb: { a: -0.2, b: 0.86 },
  ast: { a: -0.18, b: 1.0 },
  tpm: { a: -0.24, b: 0.84 },
  pra: { a: -0.18, b: 0.88 },
};

export function propSegmentKey(stat: BballStat): string {
  return `basketball_prop:Player props / ${STAT_LABEL[stat]}`;
}

export function calibratedPropProb(stat: BballStat, prob: number, settings: ModelSettings = DEFAULT_SETTINGS, segmentKey: string = propSegmentKey(stat)): number {
  const segCal = settings.segments[segmentKey]?.calibration;
  if (segCal) return applyPlatt(segCal, prob);
  const override = settings.calibration.basketballProp;
  if (override) return applyPlatt(override, prob);
  const c = PROP_CALIBRATION[stat];
  return plattCalibrate(prob, c.a, c.b);
}

export function propSegmentRules(stat: BballStat, settings: ModelSettings = DEFAULT_SETTINGS): PropRuleSettings {
  const seg = segmentSettings(settings, propSegmentKey(stat));
  if (seg?.greenProb == null && seg?.leanProb == null) return settings.prop;
  return {
    ...settings.prop,
    greenProb: seg?.greenProb ?? settings.prop.greenProb,
    leanProb: seg?.leanProb ?? settings.prop.leanProb,
  };
}

export function propVerdict(prob: number, blendedHit: number, consistency: number, kind: string, s: PropRuleSettings = DEFAULT_PROP_RULES): Verdict {
  if (prob <= s.avoidProb) return "avoid";
  if (kind === "milestone") return prob >= s.milestoneLeanProb ? "lean" : "neutral";
  if (prob >= s.greenProb && blendedHit >= s.greenHit && consistency >= s.greenConsistency) return "green";
  if (prob >= s.leanProb) return "lean";
  return "neutral";
}

function rateOf(arr: number[], line: number, side: "over" | "under") {
  if (!arr.length) return { hits: 0, n: 0, rate: 0.5 };
  let hits = 0;
  for (const v of arr) {
    if (side === "over" ? v > line : v < line) hits++;
  }
  return { hits, n: arr.length, rate: hits / arr.length };
}

export function evaluateProp(args: {
  stat: BballStat; line: number; mu: number; sd: number; series: number[]; prevSeries: number[];
  oppFactor: number; kind: PropPick["kind"];
  baselineMu?: number; withoutSeries?: number[]; settings?: ModelSettings;
}): PropPick {
  const { stat, line, mu, sd, series, prevSeries, oppFactor, kind, baselineMu, withoutSeries } = args;
  const settings = args.settings ?? DEFAULT_SETTINGS;
  const pOver = 1 - phi((line - mu) / sd);
  const side: "over" | "under" = pOver >= 0.5 ? "over" : "under";
  const prob = side === "over" ? pOver : 1 - pOver;
  const pOverBase = baselineMu !== undefined ? 1 - phi((line - baselineMu) / sd) : pOver;
  const baselineProb = side === "over" ? pOverBase : 1 - pOverBase;
  const hitWithout = withoutSeries && withoutSeries.length >= 2 ? rateOf(withoutSeries, line, side) : null;
  const hitSeason = rateOf(series, line, side);
  const hitLast10 = rateOf(series.slice(-10), line, side);
  const prev = prevSeries.length >= 5 ? rateOf(prevSeries.slice(-40), line, side) : null;
  const hitPrev = prev;
  // monthly stability
  const chunkRates: number[] = [];
  const chunks = 3;
  const size = Math.ceil(series.length / chunks);
  for (let i = 0; i < chunks; i++) {
    const part = series.slice(i * size, (i + 1) * size);
    if (part.length >= 3) chunkRates.push(rateOf(part, line, side).rate);
  }
  const stability = chunkRates.length > 1 ? clamp(1 - stdev(chunkRates) * 2.2, 0, 1) : 0.7;
  const blendedHit = prev
    ? hitSeason.rate * 0.5 + hitLast10.rate * 0.3 + prev.rate * 0.2
    : hitSeason.rate * 0.65 + hitLast10.rate * 0.35;
  const consistency = Math.round(100 * blendedHit * (0.85 + 0.15 * stability) * 10) / 10;
  return {
    key: `${stat}:${line}:${side}`,
    stat, statLabel: STAT_LABEL[stat], line, side, prob,
    calibratedProb: calibratedPropProb(stat, prob, settings),
    uncertainty: Math.max(0.04, Math.sqrt((prob * (1 - prob)) / Math.max(10, series.length))),
    mu, sd,
    hitSeason, hitLast10, hitPrev, consistency,
    verdict: propVerdict(prob, blendedHit, consistency, kind, propSegmentRules(stat, settings)),
    kind, oppFactor, blendedHit,
    baselineMu, baselineProb, gapLift: prob - baselineProb, hitWithout,
    marketVerified: false,
    lineSource: "model",
    bookmaker: null,
    bookmakers: [],
    decimalOdds: null,
    source: "GreenLight model projection",
    actionable: false,
  };
}

const MAX_QUOTE_AGE_MS = PREGAME_QUOTE_MAX_AGE_MS;

const normalizeMarketId = (raw: unknown) => String(raw ?? "").replace(/^nba:/i, "").trim();

export const CLOSING_LINE_WINDOW_MS = 60 * 60_000;
export const CLOSING_LINE_GRACE_MS = 5 * 60_000;

/** True in the window just before tip-off where the pregame quote is the closing line. */
export function isNearTipOff(kickoff: string, nowMs: number, windowMs: number = CLOSING_LINE_WINDOW_MS): boolean {
  const start = Date.parse(kickoff);
  if (!Number.isFinite(start)) return false;
  return nowMs >= start - windowMs && nowMs <= start + CLOSING_LINE_GRACE_MS;
}

function isFreshPlayerMarket(m: PlayerMarket, nowMs: number, phase: "pre" | "live" = "pre"): boolean {
  const stamp = Date.parse(m.providerTimestamp || m.retrievedAt || "");
  if (!Number.isFinite(stamp)) return false;
  const age = nowMs - stamp;
  const max = phase === "live" ? LIVE_QUOTE_MAX_AGE_MS : PREGAME_QUOTE_MAX_AGE_MS;
  return age <= max && age >= -5 * 60_000;
}

function marketMatchesPlayer(m: PlayerMarket, playerId?: string, playerName?: string): boolean {
  const id = playerId ? normalizeMarketId(playerId) : "";
  const mId = normalizeMarketId(m.playerId);
  if (id && mId && id === mId) return true;
  return Boolean(playerName) && playerNamesMatch(m.playerName, playerName);
}

/** Fresh bookmaker lines actually offered for this player and stat. */
export function playerMarketLines(
  markets: PlayerMarket[],
  player: { id?: string; name?: string },
  stat: BballStat,
  nowMs: number = Date.now(),
): number[] {
  const lines = new Set<number>();
  for (const m of markets) {
    if (m.stat !== stat || !isFreshPlayerMarket(m, nowMs)) continue;
    if (!marketMatchesPlayer(m, player.id, player.name)) continue;
    if (Number.isFinite(m.line) && m.line > 0) lines.add(m.line);
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * Evaluate every bookmaker-offered line for a player and pick the best priced
 * side. Lines come from the bookmaker, never from the model threshold.
 */
/**
 * Pick the single main real bookmaker line for a player/stat: the provider's
 * main line when it marks one (consensus across books, nearest the model line
 * on ties), otherwise the most-quoted offered line nearest the model line.
 */
export function mainPlayerMarketLine(args: {
  markets: PlayerMarket[];
  lines: number[];
  stat: BballStat;
  playerId?: string;
  playerName?: string;
  nowMs: number;
  preferredLine?: number | null;
}): number | null {
  const lines = [...new Set(args.lines)].filter((l) => Number.isFinite(l) && l > 0);
  if (!lines.length) return null;
  const pid = args.playerId ? normalizeMarketId(args.playerId) : "";
  const fresh = args.markets.filter((m) => {
    if (m.stat !== args.stat || !isFreshPlayerMarket(m, args.nowMs)) return false;
    const mpid = normalizeMarketId(m.playerId);
    if (pid && mpid && mpid === pid) return true;
    return Boolean(args.playerName) && playerNamesMatch(m.playerName, args.playerName);
  });
  const counts = (markets: PlayerMarket[]) => {
    const map = new Map<number, number>();
    for (const m of markets) {
      const offered = lines.find((l) => Math.abs(l - m.line) < 0.01);
      if (offered === undefined) continue;
      map.set(offered, (map.get(offered) ?? 0) + 1);
    }
    return map;
  };
  const choose = (map: Map<number, number>): number | null => {
    if (!map.size) return null;
    const pref = args.preferredLine ?? null;
    return [...map.entries()].sort((a, b) =>
      b[1] - a[1]
      || (pref !== null ? Math.abs(a[0] - pref) - Math.abs(b[0] - pref) : 0)
      || a[0] - b[0],
    )[0][0];
  };
  const main = choose(counts(fresh.filter((m) => m.isMain === true)));
  if (main !== null) return main;
  const all = choose(counts(fresh));
  if (all !== null) return all;
  if (args.preferredLine != null) {
    return lines.reduce((best, l) => (Math.abs(l - args.preferredLine!) < Math.abs(best - args.preferredLine!) ? l : best), lines[0]);
  }
  return null;
}

export function evaluateAvailableLines(args: {
  stat: BballStat; lines: number[]; mu: number; sd: number; series: number[]; prevSeries: number[];
  oppFactor: number; baselineMu?: number; withoutSeries?: number[]; settings?: ModelSettings;
  playerId?: string; playerName?: string; markets: PlayerMarket[]; nowMs?: number; preferredLine?: number;
}): { rec: PropPick | null; all: PropPick[] } {
  const nowMs = args.nowMs ?? Date.now();
  const lines = [...new Set(args.lines)].filter((line) => Number.isFinite(line) && line > 0).sort((a, b) => a - b);
  if (!lines.length) return { rec: null, all: [] };
  const evaluated = lines.map((line) => {
    const pick = evaluateProp({
      stat: args.stat, line, mu: args.mu, sd: args.sd, series: args.series, prevSeries: args.prevSeries,
      oppFactor: args.oppFactor, kind: "alt", baselineMu: args.baselineMu, withoutSeries: args.withoutSeries, settings: args.settings,
    });
    pick.playerId = args.playerId;
    pick.playerName = args.playerName;
    return pick;
  });
  attachPlayerMarkets(evaluated, args.markets, nowMs);
  const mainLine = mainPlayerMarketLine({
    markets: args.markets, lines, stat: args.stat, playerId: args.playerId, playerName: args.playerName,
    nowMs, preferredLine: args.preferredLine ?? null,
  });
  for (const pick of evaluated) pick.isMainLine = mainLine !== null && Math.abs(pick.line - mainLine) < 0.01;
  const verified = evaluated.filter((p) => p.marketVerified === true && p.decimalOdds != null);
  if (!verified.length) return { rec: null, all: evaluated };
  const valueScore = (p: PropPick) => {
    const implied = 1 / (p.decimalOdds ?? 1);
    const edge = (p.calibratedProb ?? p.prob) - implied;
    // Prefer softer markets (assists, rebounds, threes) where bookmaker margins are wider than points.
    return (edge + p.prob * 0.12 + (p.consistency / 100) * 0.05) * softnessWeight(args.stat);
  };
  const best = [...verified].sort((a, b) => valueScore(b) - valueScore(a) || b.prob - a.prob)[0];
  return { rec: { ...best, kind: "recommended" }, all: evaluated };
}

/** Same-player correlated prop pairs across the board (books price each leg separately). */
export function basketballCorrelatedPairs(players: BballPlayer[]): CorrelatedPair[] {
  const statsByPlayer = new Map(players.map((p) => [p.id, p.statCorrelation ?? null]));
  const picks = players.flatMap((p) => p.recommended.filter((r) => r.marketVerified === true).map((r) => ({
    playerId: p.id, playerName: p.name, stat: r.stat, statLabel: r.statLabel, side: r.side,
    line: r.line, mu: r.mu, sd: r.sd, prob: r.prob, calibratedProb: r.calibratedProb,
  })));
  return correlatedPropPairs(picks, (playerId, a, b) => {
    const table = statsByPlayer.get(playerId);
    return table?.[a as BballStat]?.[b as BballStat] ?? null;
  });
}

/** Attach genuine bookmaker prices to model projections by exact player, stat, side and line. */
const marketIndexCache = new WeakMap<PlayerMarket[], Map<string, PlayerMarket[]>>();

function marketIndexFor(markets: PlayerMarket[]): Map<string, PlayerMarket[]> {
  const existing = marketIndexCache.get(markets);
  if (existing) return existing;
  const index = new Map<string, PlayerMarket[]>();
  const addKey = (key: string, m: PlayerMarket) => {
    const list = index.get(key);
    if (list) list.push(m);
    else index.set(key, [m]);
  };
  for (const m of markets) {
    const lineKey = `${m.stat}|${Math.round(m.line * 100)}`;
    const id = normalizeMarketId(m.playerId);
    const tokens = normPersonName(m.playerName).split(" ").filter(Boolean);
    const last = tokens[tokens.length - 1] ?? "";
    if (id) addKey(`id:${id}|${lineKey}`, m);
    if (last) addKey(`last:${last}|${lineKey}`, m);
  }
  marketIndexCache.set(markets, index);
  return index;
}

export function attachPlayerMarkets(picks: PropPick[], markets: PlayerMarket[], nowMs: number = Date.now()): PropPick[] {
  const index = marketIndexFor(markets);
  for (const pick of picks) {
    let best: { match: PlayerMarket; price: number } | null = null;
    let worstPrice: number | null = null;
    let bookCount = 0;
    const bookmakerSet = new Set<string>();
    const lineKey = `${pick.stat}|${Math.round(pick.line * 100)}`;
    const pid = pick.playerId ? normalizeMarketId(pick.playerId) : "";
    const tokens = normPersonName(pick.playerName ?? "").split(" ").filter(Boolean);
    const last = tokens[tokens.length - 1] ?? "";
    const candidates: PlayerMarket[] = [];
    const seen = new Set<PlayerMarket>();
    for (const list of [pid ? index.get(`id:${pid}|${lineKey}`) : undefined, last ? index.get(`last:${last}|${lineKey}`) : undefined]) {
      if (!list) continue;
      for (const m of list) {
        if (seen.has(m)) continue;
        if (!isFreshPlayerMarket(m, nowMs)) continue;
        const idMatch = Boolean(pid) && normalizeMarketId(m.playerId) === pid;
        if (!idMatch && !playerNamesMatch(m.playerName, pick.playerName)) continue;
        seen.add(m);
        candidates.push(m);
      }
    }
    for (const m of candidates) {
      if (Math.abs(m.line - pick.line) >= 0.01) continue;
      const price = pick.side === "over" ? m.overOdds : m.underOdds;
      if (!Number.isFinite(price) || price <= 1 || price >= 1000) continue;
      bookCount++;
      if (m.bookmaker) bookmakerSet.add(m.bookmaker);
      worstPrice = worstPrice === null ? price : Math.min(worstPrice, price);
      if (!best || price > best.price) best = { match: m, price };
    }
    if (!best) {
      pick.marketVerified = false;
      pick.lineSource = "model";
      pick.bookmaker = null;
      pick.bookmakers = [];
      pick.decimalOdds = null;
      pick.noVigProb = null;
      pick.source = "GreenLight model projection";
      pick.actionable = false;
      pick.quoteTimestamp = null;
      pick.eventId = null;
      pick.quoteRetrievedAt = null;
      continue;
    }
    pick.marketVerified = true;
    pick.lineSource = "bookmaker";
    pick.bookmaker = best.match.bookmaker;
    pick.bookmakers = [...bookmakerSet].sort((a, b) => a.localeCompare(b));
    pick.decimalOdds = best.price;
    const overImplied = best.match.overOdds > 1 ? 1 / best.match.overOdds : null;
    const underImplied = best.match.underOdds > 1 ? 1 / best.match.underOdds : null;
    const totalImplied = overImplied !== null && underImplied !== null ? overImplied + underImplied : null;
    pick.noVigProb = totalImplied && totalImplied > 0
      ? (pick.side === "over" ? overImplied! : underImplied!) / totalImplied
      : null;
    pick.source = best.match.source;
    pick.actionable = true;
    pick.quoteTimestamp = best.match.providerTimestamp ?? best.match.retrievedAt ?? null;
    pick.eventId = best.match.matchId;
    pick.quoteRetrievedAt = best.match.retrievedAt ?? null;
    pick.bookCount = bookCount;
    pick.priceShoppingLift = bookCount > 1 && worstPrice && worstPrice > 0 ? (best.price / worstPrice - 1) * 100 : 0;
  }
  return picks;
}

export function availabilityImpact(intel: TeamIntel, rosterPlayers: any[]): { missingPoints: number; missingMinutes: number; replacement: number } {
  const byId = new Map(rosterPlayers.map((p) => [String(p.id), p]));
  const byName = new Map(rosterPlayers.map((p) => [String(p.name).toLowerCase(), p]));
  const rotation = [...rosterPlayers].sort((a, b) => b.min - a.min).slice(0, 8);
  const replacement = rotation.length >= 6 ? mean(rotation.slice(-2).map((p) => p.ppg)) : 0;
  let missingPoints = 0;
  let missingMinutes = 0;
  for (const inj of intel.injuries) {
    const w = availabilityWeight(inj.status);
    if (w <= 0) continue;
    const p = byId.get(inj.id) ?? byName.get(inj.name.toLowerCase());
    if (p) {
      missingPoints += Math.max(0, p.ppg - replacement) * w;
      missingMinutes += p.min * w;
    } else if (inj.status === "out") {
      missingPoints += 0.8;
    }
  }
  return {
    missingPoints: Math.min(16, Math.round(missingPoints * 10) / 10),
    missingMinutes: Math.min(100, Math.round(missingMinutes * 10) / 10),
    replacement,
  };
}

/**
 * The production rule that turns a player's recent series into the one recommended
 * line per stat. Shared by the live board and the exact-rule backtest.
 */
export function recommendPlayerProp(args: {
  stat: BballStat; series: number[]; prevSeries: number[]; oppFactor: number; gapFactor: number;
  minRatio: number; withoutSeries: number[]; floors: Record<BballStat, number>; settings?: ModelSettings;
}): { rec: PropPick; mu: number; sd: number; mainLine: number; baselineMu: number } {
  const { stat, series, prevSeries, oppFactor: factor, gapFactor, minRatio, withoutSeries, floors } = args;
  const settings = args.settings ?? DEFAULT_SETTINGS;
  const recent = series.slice(-15);
  const ewma = weightedMean([...recent].reverse(), 0.88);
  const seasonMean = series.reduce((a, b) => a + b, 0) / series.length;
  const base = 0.72 * ewma + 0.28 * seasonMean;
  const baselineMu = base * (0.55 + 0.45 * factor) * minRatio;
  const mu = baselineMu * gapFactor;
  const baseSd = Math.max(stdev(recent) || floors[stat], floors[stat]);
  // Small-sample handling: a short recent window cannot understate the spread.
  // Pool its variance with last season's, weighted by degrees of freedom.
  let sd = baseSd;
  if (recent.length < 10 && prevSeries.length >= 5) {
    const nR = Math.max(1, recent.length - 1);
    const nP = prevSeries.length - 1;
    const prevSd = Math.max(stdev(prevSeries) || floors[stat], floors[stat]);
    sd = Math.max(floors[stat], Math.sqrt((nR * baseSd * baseSd + nP * prevSd * prevSd) / (nR + nP)));
  }
  // A usage-gap lift projects a different regime (teammate out), so its spread
  // is not the recent baseline spread. Widen sigma to the predictive spread of
  // that regime: from the teammate-out games when there are at least two,
  // otherwise by the lift itself (in quadrature). Never narrower than baseline.
  const lift = mu - baselineMu;
  if (Math.abs(gapFactor - 1) > 1e-9) {
    if (withoutSeries.length >= 2) {
      const withoutSd = Math.max(stdev(withoutSeries) || floors[stat], floors[stat]);
      sd = Math.max(sd, withoutSd * Math.sqrt(1 + 1 / withoutSeries.length));
    } else {
      sd = Math.max(sd, Math.sqrt(sd * sd + lift * lift));
    }
  }
  const mainLine = Math.floor(mu) + 0.5;
  const k = Math.max(1, Math.round(0.55 * sd));
  // Recommended "likely to hit" thresholds: one step ~0.55 sd beyond the projection
  const overPick = evaluateProp({ stat, line: Math.max(0.5, mainLine - k), mu, sd, series, prevSeries, oppFactor: factor, kind: "recommended", baselineMu, withoutSeries, settings });
  const underPick = evaluateProp({ stat, line: mainLine + k, mu, sd, series, prevSeries, oppFactor: factor, kind: "recommended", baselineMu, withoutSeries, settings });
  const score = (p: PropPick) => p.prob * 0.55 + p.blendedHit * 0.3 + (p.consistency / 100) * 0.15;
  const rec = score(overPick) >= score(underPick) ? overPick : underPick;
  return { rec, mu, sd, mainLine, baselineMu };
}

function buildPlayerProps(args: {
  player: any; oppAbbr: string; oppName: string; teamName: string; gameId: string; data: any;
  teamIntel: TeamIntel; oppIntel: TeamIntel; missingPoints: number; missingMinutes: number; roster: any[];
  settings?: ModelSettings;
  playerMarkets?: PlayerMarket[];
  predMargin?: number;
  restDays?: number | null;
  nowMs?: number;
}): BballPlayer {
  const { player, oppAbbr, oppName, teamName, gameId, data, teamIntel, roster, settings } = args;
  const nowMs = args.nowMs ?? Date.now();
  const logs: any[][] = player.logs26 ?? [];
  const prevLogs: any[][] = player.logs25 ?? [];
  const mins = logs.map((r) => Number(r[2]) || 0);
  const seasonMin = mean(mins) || player.min || 1;
  const minutesLast5 = mins.length >= 5 ? mean(mins.slice(-5)) : seasonMin;
  const minutesForecast = forecastMinutes({
    recentMinutes: mins.slice(-10),
    seasonMean: seasonMin,
    isStarter: Boolean((player as any).starter) || minutesLast5 >= 24,
    restDays: args.restDays ?? teamIntel.restDays ?? null,
    predMargin: args.predMargin ?? 0,
  });
  const minRatio = clamp(minutesForecast.expected / Math.max(seasonMin, 1), 0.8, 1.15);
  const availability = teamIntel.injuries.find((p) => p.id === String(player.id) || p.name.toLowerCase() === String(player.name).toLowerCase()) ?? null;
  const gap = computeGapProfile(player, roster, teamIntel);
  const teammatesOut = gap.missing.map((p) => p.name);
  const valueOf = (row: any[], stat: BballStat): number => logStat(row, stat);
  const floors: Record<BballStat, number> = { pts: 4.5, reb: 2.0, ast: 1.8, tpm: 0.9, pra: 7.0 };
  const stats: BballStat[] = ["pts", "reb", "ast", "tpm", "pra"];
  const recommended: PropPick[] = [];
  const allProps: PropPick[] = [];

  for (const stat of stats) {
    const series = logs.map((r) => valueOf(r, stat));
    const prevSeries = prevLogs.map((r) => valueOf(r, stat));
    if (series.length < 4) continue;
    const factor = data.teamDef?.[stat]?.[oppAbbr] ?? 1;
    const rawGapFactor = gap.factors[stat as GapStat] ?? 1;
    const withoutSeries = gap.withoutLogs.map((r) => valueOf(r, stat));
    const gapApplied = Math.abs(rawGapFactor - 1) > 1e-9;
    const gapConfidence = clamp(withoutSeries.length / 6, 0.35, 1);
    const gapFactor = 1 + clamp((rawGapFactor - 1) * gapConfidence, -0.18, 0.18);
    const { rec, mu, sd, mainLine, baselineMu } = recommendPlayerProp({ stat, series, prevSeries, oppFactor: factor, gapFactor, minRatio, withoutSeries, floors, settings });
    rec.gapNote = describeGap(gap, stat as GapStat, player.name);
    rec.gapApplied = gapApplied;
    const offeredLines = playerMarketLines(args.playerMarkets ?? [], { id: player.id, name: player.name }, stat, nowMs);
    const marketEvaluation = offeredLines.length
      ? evaluateAvailableLines({
          stat, lines: offeredLines, mu, sd, series, prevSeries, oppFactor: factor, baselineMu, withoutSeries, settings,
          playerId: player.id, playerName: player.name, markets: args.playerMarkets ?? [], nowMs, preferredLine: mainLine,
        })
      : null;

    if (marketEvaluation?.rec) {
      const chosen = marketEvaluation.rec;
      chosen.gapNote = rec.gapNote;
      chosen.gapApplied = gapApplied;
      recommended.push(chosen);
      for (const p of marketEvaluation.all) {
        p.gapNote = rec.gapNote;
        allProps.push(p);
      }
      continue;
    }

    recommended.push(rec);

    // No fresh bookmaker line for this stat: show model thresholds as analysis only.
    for (let delta = -2; delta <= 2; delta++) {
      const line = mainLine + delta;
      if (line < 0.5) continue;
      const p = evaluateProp({ stat, line, mu, sd, series, prevSeries, oppFactor: factor, kind: "alt", baselineMu, withoutSeries, settings });
      p.gapNote = rec.gapNote;
      allProps.push(p);
    }
    for (const line of MILESTONES[stat]) {
      if (line <= mainLine) continue;
      const p = evaluateProp({ stat, line, mu, sd, series, prevSeries, oppFactor: factor, kind: "milestone", baselineMu, withoutSeries, settings });
      p.gapNote = rec.gapNote;
      allProps.push(p);
    }
  }

  if (availability && (availability.status === "questionable" || availability.status === "doubtful")) {
    for (const prop of recommended) {
      if (prop.verdict === "green") prop.verdict = "lean";
    }
  }
  recommended.sort((a, b) => {
    const order: Record<string, number> = { pts: 0, reb: 1, ast: 2, pra: 3, tpm: 4 };
    return order[a.stat] - order[b.stat];
  });
  for (const prop of [...recommended, ...allProps]) {
    prop.playerId = player.id;
    prop.playerName = player.name;
    prop.team = player.team;
    prop.opp = oppAbbr;
    prop.pos = player.pos;
  }
  attachPlayerMarkets([...recommended, ...allProps], args.playerMarkets ?? [], nowMs);
  for (const prop of [...recommended, ...allProps]) {
    const raw = prop.quoteRetrievedAt ?? prop.quoteTimestamp ?? null;
    const quotedAt = raw ? Date.parse(raw) : NaN;
    const quoteAgeMin = Number.isFinite(quotedAt) ? Math.max(0, (nowMs - quotedAt) / 60000) : null;
    const implied = prop.decimalOdds ? 1 / prop.decimalOdds : null;
    const modelEdge = implied !== null ? (prop.calibratedProb ?? prop.prob) - implied : null;
    prop.staleNewsLine = staleLineSignal({ quoteAgeMin, gapApplied: Boolean(prop.gapApplied), modelEdge, movementDelta: null }).staleAfterNews;
  }
  const oppDefFactor = data.teamDef?.pts?.[oppAbbr] ?? 1;
  const teams = (data.teams ?? {}) as Record<string, { pace?: number }>;
  const myPace = Number(teams[player.team]?.pace) || 1;
  const oppPace = Number(teams[oppAbbr]?.pace) || 1;
  const paceValues = Object.values(teams).map((t) => Number(t.pace)).filter((x) => Number.isFinite(x) && x > 0);
  const leaguePace = paceValues.length ? mean(paceValues) : 1;
  const paceFactor = leaguePace > 0 ? clamp(((myPace + oppPace) / 2) / leaguePace, 0.9, 1.1) : 1;
  const projection = projectPlayerPregame(player, {
    oppAbbr,
    oppDefFactor,
    paceFactor,
    minuteShift: args.missingMinutes > 0 && gapAppliedForPlayer(gap) ? clamp(args.missingMinutes * 0.12, 0, 4) : 0,
    usageFactor: {
      pts: clamp(gap.factors.pts ?? 1, 0.85, 1.18),
      reb: clamp(gap.factors.reb ?? 1, 0.9, 1.12),
      ast: clamp(gap.factors.ast ?? 1, 0.9, 1.15),
    },
  });
  const propScore = (p: PropPick) => p.prob * 0.55 + p.blendedHit * 0.3 + (p.consistency / 100) * 0.15;
  const topRec = [...recommended].sort((a, b) => Number(Boolean(b.marketVerified)) - Number(Boolean(a.marketVerified)) || propScore(b) - propScore(a))[0];
  const dots: string[] = [];
  const risks: string[] = [];
  if (topRec) {
    dots.push(`Projection: ${player.name} averages ${player.ppg} points / ${player.rpg} rebounds / ${player.apg} assists this season; we expect ${topRec.mu.toFixed(1)} ${topRec.statLabel.toLowerCase()} vs ${oppName} (this opponent allows ${((topRec.oppFactor - 1) * 100 >= 0 ? "+" : "")}${((topRec.oppFactor - 1) * 100).toFixed(1)}% compared with the league average).`);
    dots.push(`Past results: ${topRec.side === "over" ? "Over" : "Under"} ${topRec.line} ${topRec.statLabel} landed ${topRec.hitSeason.hits}/${topRec.hitSeason.n} this season (${pct(topRec.hitSeason.rate)}), ${topRec.hitLast10.hits}/${topRec.hitLast10.n} in the last 10${topRec.hitPrev ? `, ${pct(topRec.hitPrev.rate)} last season` : ""}.`);
    dots.push(`Our chance of clearing this mark: ${pct(topRec.prob)} (projection ± ${topRec.sd.toFixed(1)}); consistency score ${topRec.consistency}/100.`);
    if (topRec.marketVerified) {
      const offered = playerMarketLines(args.playerMarkets ?? [], { id: player.id, name: player.name }, topRec.stat, nowMs);
      if (offered.length) dots.push(`Bookmaker lines available for ${topRec.statLabel.toLowerCase()}: ${offered.join(", ")}. Recommended line is ${topRec.side === "over" ? "Over" : "Under"} ${topRec.line} at ${topRec.decimalOdds?.toFixed(2)} decimal${topRec.bookmaker ? ` (${topRec.bookmaker})` : ""}.`);
    }
    if (Math.abs(minutesLast5 - seasonMin) >= 1.2 || gap.factors.pts > 1.015) {
      const bits = [`Playing time: ${minutesLast5.toFixed(1)} minutes over the last 5 games vs ${seasonMin.toFixed(1)} on the season`];
      if (gap.factors.pts > 1.015) bits.push(`expected scoring raised ${Math.round((gap.factors.pts - 1) * 100)}% because of the gap left by ${gap.missing.map((m) => `${m.name} (${m.status})`).slice(0, 2).join(" / ")}`);
      dots.push(`${bits.join("; ")}.`);
    }
    if (topRec.gapNote) dots.push(topRec.gapNote);
    if (availability) {
      const label = availability.status === "probable" ? "Probable" : availability.status === "doubtful" ? "Doubtful" : "Questionable";
      risks.push(`${label} on the official injury report — this projection assumes he plays; check the final report before acting.`);
    }
    if (player.min < 22) risks.push(`Playing-time risk: ${player.name} averages only ${player.min} minutes — a change in rotation can move the projection by 2–3 points.`);
    if (topRec.hitSeason.n < 10) risks.push("Small sample this season (fewer than 10 games) — last season's rate carries more weight.");
    if (topRec.marketVerified) {
      risks.push(`The bookmaker line and price are verified${topRec.bookmaker ? ` with ${topRec.bookmaker}` : ""}; lines and prices can move before tip-off.`);
    } else {
      risks.push("No verified bookmaker price is available for this player right now, so this is our projection and consistency check only.");
    }
    risks.push("Early foul trouble or a one-sided game can cut minutes; player picks are less predictable than full-game picks.");
  }
  const statOrder: BballStat[] = ["pts", "reb", "ast", "tpm", "pra"];
  const statRows = logs.map((r) => statOrder.map((st) => logStat(r, st)));
  const fit = fitCovariance(statRows);
  let statCorrelation: Partial<Record<BballStat, Partial<Record<BballStat, number>>>> | undefined;
  if (fit) {
    statCorrelation = {};
    for (let i = 0; i < statOrder.length; i++) {
      const row: Partial<Record<BballStat, number>> = {};
      for (let j = 0; j < statOrder.length; j++) {
        if (i !== j) row[statOrder[j]] = fit.correlation[i][j];
      }
      statCorrelation[statOrder[i]] = row;
    }
  }
  return {
    id: player.id, name: player.name, team: player.team, teamName, opp: oppAbbr, oppName, pos: player.pos,
    min: player.min, minutesLast5, minutesTrend: seasonMin ? minutesLast5 / seasonMin - 1 : 0,
    availability, teammatesOut, gameId, ppg: player.ppg, rpg: player.rpg, apg: player.apg,
    recommended, allProps, dots, risks, projection,
    minutesForecast: { expected: Math.round(minutesForecast.expected * 10) / 10, low: Math.round(minutesForecast.low * 10) / 10, high: Math.round(minutesForecast.high * 10) / 10 },
    statCorrelation,
  };
}

function gapAppliedForPlayer(gap: ReturnType<typeof computeGapProfile>): boolean {
  return Object.values(gap.factors).some((v) => Math.abs(v - 1) > 1e-9);
}

export function basketballSpreadProb(predMargin: number, line: number, sigmaMargin: number): number {
  return 1 - studentTCdf((-line - predMargin) / sigmaMargin, 8);
}

function pickScore(s: Selection): number {
  const rate = s.hist?.rate ?? 0.5;
  const edgeBoost = s.edge !== null ? clamp(s.edge * 2, -0.06, 0.08) : 0;
  return s.prob * 0.65 + rate * 0.25 + edgeBoost;
}

function teamSide(abbrRaw: string, teamObj: any, data: any): BballTeamSide {
  const abbr = normAbbr(abbrRaw);
  const t = data.teams?.[abbr];
  const name = teamObj?.displayName ?? abbr;
  const short = teamObj?.shortDisplayName ?? name;
  if (!t) {
    return { abbr, name, short, elo: 1500, off: 1, def: 1, pace: 1, season: { gp: 0, w: 0, l: 0, ppg: 0, oppPpg: 0 }, last10: [], missing: true };
  }
  return { abbr, name, short, elo: t.elo, off: t.off, def: t.def, pace: t.pace, season: t.season, last10: t.last10 ?? [] };
}

function buildMarketMatcher(game: BballGame): (m: PlayerMarket) => boolean {
  const home = { abbr: game.home.abbr, name: game.home.name, short: game.home.short };
  const away = { abbr: game.away.abbr, name: game.away.name, short: game.away.short };
  const kickoffMs = Date.parse(game.kickoff);
  return (m: PlayerMarket) => {
    if (m.eventHomeTeam && m.eventAwayTeam) {
      const direct = teamNamesMatch(m.eventHomeTeam, home) && teamNamesMatch(m.eventAwayTeam, away);
      const reversed = teamNamesMatch(m.eventHomeTeam, away) && teamNamesMatch(m.eventAwayTeam, home);
      if (!direct && !reversed) return false;
    } else if (m.eventHomeTeam && !teamNamesMatch(m.eventHomeTeam, home) && !teamNamesMatch(m.eventHomeTeam, away)) {
      return false;
    } else if (m.eventAwayTeam && !teamNamesMatch(m.eventAwayTeam, home) && !teamNamesMatch(m.eventAwayTeam, away)) {
      return false;
    }
    if (m.commenceTime) {
      const diff = Math.abs(Date.parse(m.commenceTime) - kickoffMs);
      if (Number.isFinite(diff) && diff > 36 * 60 * 60_000) return false;
    }
    return true;
  };
}

export async function getBasketballBoard(opts: { force?: boolean; days?: number; now?: Date; settings?: ModelSettings; maxSummaries?: number } = {}): Promise<BasketballBoard> {
  const data = basketballData();
  const settings = opts.settings ?? DEFAULT_SETTINGS;
  const days = opts.days ?? 3;
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const proplinePromise = loadMergedNbaMarkets(!!opts.force, nowMs);
  const events: any[] = [];
  const seen = new Set<string>();
  let live = false;
  // Start at yesterday's IST date so games finishing inside the previous 24 hours are picked up.
  const dayOffsets = Array.from({ length: days + 1 }, (_, i) => i - 1);
  const fetchedUrls: string[] = [];
  const slateUrls = dayOffsets.map((d) => `${ESPN_BASE}/basketball/nba/scoreboard?dates=${istDateString(d, now)}`);
  fetchedUrls.push(...slateUrls);
  const slates = await mapLimit(slateUrls, 2, (url) => espnJson(url, opts.force).catch(() => null));
  for (const day of slates) {
    if (!day) continue;
    live = true;
    for (const ev of day.events ?? []) {
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        events.push(ev);
      }
    }
  }
  const summaries = new Map<string, any>();
  const summaryEvents = events.filter((ev) => {
    const comp = ev.competitions?.[0];
    if (!comp) return false;
    const st = ev.status?.type ?? comp.status?.type ?? {};
    if (String(st.state ?? "pre") !== "pre") return false;
    const kickoffMs = Date.parse(ev.date ?? "");
    return Number.isFinite(kickoffMs) && kickoffMs > nowMs && kickoffMs <= nowMs + 2 * 24 * 3600 * 1000;
  });
  await mapLimit(opts.maxSummaries === undefined ? summaryEvents : summaryEvents.slice(0, opts.maxSummaries), 3, async (ev) => {
    const summary = await espnJson(`${ESPN_BASE}/basketball/nba/summary?event=${ev.id}`, opts.force).catch(() => null);
    summaries.set(String(ev.id), summary);
  });
  const games: BballGame[] = [];
  const teamNames: Record<string, { name: string; short: string }> = {};
  const gameByTeam: Record<string, { gameId: string; opp: string; oppName: string }> = {};

  for (const ev of events) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const st = ev.status?.type ?? comp.status?.type ?? {};
    const state = String(st.state ?? "pre");
    const kickoffMs = Date.parse(ev.date ?? "");
    if (!Number.isFinite(kickoffMs)) continue;
    if (state === "post") {
      if (kickoffMs + BBALL_DURATION_MS < nowMs - FINISHED_WINDOW_MS) continue;
      if (kickoffMs > nowMs + 5 * 60 * 1000) continue;
    } else if (state === "in") {
      if (kickoffMs < nowMs - 8 * 3600 * 1000) continue;
    } else if (kickoffMs <= nowMs || kickoffMs > nowMs + 2 * 24 * 3600 * 1000) {
      continue;
    }
    const { home: hc, away: ac } = parseCompetitors(comp);
    if (!hc || !ac) continue;
    const home = teamSide(hc.team?.abbreviation ?? "", hc.team, data);
    const away = teamSide(ac.team?.abbreviation ?? "", ac.team, data);
    teamNames[home.abbr] = { name: home.name, short: home.short };
    teamNames[away.abbr] = { name: away.name, short: away.short };
    gameByTeam[home.abbr] = { gameId: String(ev.id), opp: away.abbr, oppName: away.short };
    gameByTeam[away.abbr] = { gameId: String(ev.id), opp: home.abbr, oppName: home.short };

    const lg = data.league;
    const kickoff = ev.date ?? comp.date ?? new Date().toISOString();
    const summary = state === "pre" ? summaries.get(String(ev.id)) ?? null : null;
    const intel = buildBasketballIntel({
      summary,
      home: { abbr: home.abbr, teamId: hc.team?.id ? String(hc.team.id) : null },
      away: { abbr: away.abbr, teamId: ac.team?.id ? String(ac.team.id) : null },
      kickoff,
      homeDates: home.last10.map((g) => g.date),
      awayDates: away.last10.map((g) => g.date),
    });
    const allPlayers = Object.values(data.players ?? {}) as any[];
    const homeRoster = allPlayers.filter((p) => p.team === home.abbr);
    const awayRoster = allPlayers.filter((p) => p.team === away.abbr);
    const homeImpact = availabilityImpact(intel.home, homeRoster);
    const awayImpact = availabilityImpact(intel.away, awayRoster);
    const paceMatch = (home.pace + away.pace) / 2;
    const homeOff = regressTeamFactor(home.off, home.season.gp);
    const awayOff = regressTeamFactor(away.off, away.season.gp);
    const homeDef = regressTeamFactor(home.def, home.season.gp);
    const awayDef = regressTeamFactor(away.def, away.season.gp);
    const baseHome = lg.avgPoints * homeOff * awayDef * paceMatch * lg.homeBoost;
    const baseAway = lg.avgPoints * awayOff * homeDef * paceMatch * (2 - lg.homeBoost);
    const homeSchedule = nbaSchedulePoints(intel.home, home.abbr, home.abbr);
    const awaySchedule = nbaSchedulePoints(intel.away, home.abbr, away.abbr);
    const rawPredHome = baseHome + homeSchedule;
    const rawPredAway = baseAway + awaySchedule;
    const predHome = Math.max(60, rawPredHome - homeImpact.missingPoints);
    const predAway = Math.max(60, rawPredAway - awayImpact.missingPoints);
    const predTotal = predHome + predAway;
    const predMargin = predHome - predAway;
    // Missing players shift the mean projection and make it less certain, so widen the
    // margin/total spread with the size of the injury shift instead of keeping a fixed sigma.
    const missingPoints = homeImpact.missingPoints + awayImpact.missingPoints;
    const availabilitySd = 0.45 * missingPoints;
    const sigmaMarginEff = Math.hypot(lg.sigmaMargin, availabilitySd);
    const sigmaTotalEff = Math.hypot(lg.sigmaTotal, availabilitySd);
    const homeWin = studentTCdf(predMargin / sigmaMarginEff, 8);
    const odds = parseEspnOdds(comp);

    const best = odds?.best ?? null;
    const books = odds?.bookCount || 1;
    const priceOf = (key: "home" | "away" | "overOdds" | "underOdds" | "spreadHomeOdds" | "spreadAwayOdds", fallback: number | null, american: string | null, impliedNorm: number | null, prob: number): { dec: number | null; am: string | null; prov: string | null; implied: number | null; cal: number; noVig: number | null; original: string | null } => {
      const q = best?.[key] ?? null;
      const dec = q?.odds ?? fallback;
      const am = q?.american ?? american;
      const prov = q?.provider ?? odds?.provider ?? null;
      return {
        dec, am, prov,
        implied: impliedNorm ?? (dec ? 1 / dec : null),
        cal: prob,
        noVig: q?.noVigProb ?? impliedNorm ?? null,
        original: q?.original ?? null,
      };
    };
    const mkSel = (key: string, group: string, label: string, prob: number, oddsDec: number | null, american: string | null, impliedRaw: number | null, impliedNorm: number | null, bestAm?: string | null, provider?: string | null, opening?: number | null, closing?: number | null, noVig?: number | null, original?: string | null): Selection => {
      const cal = prob;
      const s: Selection = {
        key, group, label, prob, hist: null, verdict: "neutral",
        odds: oddsDec, american, implied: impliedRaw, edge: null, ev: null,
        calibratedProb: cal, bestOdds: oddsDec, bestAmerican: bestAm ?? american, bestProvider: provider ?? null,
        bestOriginal: original ?? null, bestNoVigProb: noVig ?? impliedNorm ?? null,
        bookCount: books, openingOdds: opening ?? null, closingOdds: closing ?? null, movementDelta: null,
        marketVerified: oddsDec !== null && !!provider,
        providerTimestamp: null,
      };
      if (oddsDec && impliedNorm !== null) {
        s.implied = impliedNorm;
        s.edge = cal - impliedNorm;
        s.ev = cal * oddsDec - 1;
      }
      return s;
    };

    const markets: Selection[] = [];
    // Moneyline: proportional no-vig, best available price across books.
    const mlFair = powerNoVig([odds?.home, odds?.away]);
    const hWinRate = home.last10.length ? home.last10.filter((g) => g.w).length / home.last10.length : 0.5;
    const aWinRate = away.last10.length ? away.last10.filter((g) => g.w).length / away.last10.length : 0.5;
    const qh = priceOf("home", odds?.home ?? null, odds?.homeAmerican ?? null, mlFair[0], homeWin);
    const qa = priceOf("away", odds?.away ?? null, odds?.awayAmerican ?? null, mlFair[1], 1 - homeWin);
    const mlHome = mkSel("ml_home", "Moneyline", `${home.short} to win`, homeWin, qh.dec, qh.am, odds?.home ? 1 / odds.home : null, qh.implied, qh.am, qh.prov, odds?.opening?.home ?? null, odds?.closing?.home ?? null, qh.noVig, qh.original);
    const mlAway = mkSel("ml_away", "Moneyline", `${away.short} to win`, 1 - homeWin, qa.dec, qa.am, odds?.away ? 1 / odds.away : null, qa.implied, qa.am, qa.prov, odds?.opening?.away ?? null, odds?.closing?.away ?? null, qa.noVig, qa.original);
    mlHome.hist = { hit: Math.round(hWinRate * home.last10.length), n: home.last10.length, rate: hWinRate, consistency: Math.round(hWinRate * 100 * 0.9), seasons: [] };
    mlAway.hist = { hit: Math.round(aWinRate * away.last10.length), n: away.last10.length, rate: aWinRate, consistency: Math.round(aWinRate * 100 * 0.9), seasons: [] };
    const teamRule = settings.basketballTeam;
    const mlSegKey = "basketball_team:Moneyline";
    const mlSeg = segmentSettings(settings, mlSegKey);
    const calHomeWin = calibrateBasketballTeam(homeWin, settings, mlSegKey);
    const calAwayWin = calibrateBasketballTeam(1 - homeWin, settings, mlSegKey);
    for (const [m, cal] of [[mlHome, calHomeWin], [mlAway, calAwayWin]] as const) {
      m.calibratedProb = cal;
      if (m.odds && m.implied !== null) {
        m.edge = cal - m.implied;
        m.ev = cal * m.odds - 1;
      }
    }
    const mlGreen = mlSeg?.greenProb ?? teamRule.greenProb;
    const mlLean = mlSeg?.leanProb ?? teamRule.leanProb;
    mlHome.verdict = calHomeWin >= mlGreen && hWinRate >= teamRule.greenRate ? "green" : calHomeWin >= mlLean ? "lean" : "neutral";
    mlAway.verdict = calAwayWin >= mlGreen && aWinRate >= teamRule.greenRate ? "green" : calAwayWin >= mlLean ? "lean" : "neutral";
    markets.push(mlHome, mlAway);

    // Spread
    if (odds?.spreadHomeLine !== null && odds?.spreadHomeLine !== undefined) {
      const line = odds.spreadHomeLine;
      const pHome = basketballSpreadProb(predMargin, line, sigmaMarginEff);
      const pAway = 1 - pHome;
      const spFair = powerNoVig([odds.spreadHomeOdds, odds.spreadAwayOdds]);
      const qsh = priceOf("spreadHomeOdds", odds.spreadHomeOdds, odds.spreadHomeAmerican, spFair[0], pHome);
      const qsa = priceOf("spreadAwayOdds", odds.spreadAwayOdds, odds.spreadAwayAmerican, spFair[1], pAway);
      markets.push(
        mkSel("spread_home", "Spread", `${home.short} ${line > 0 ? "+" : ""}${line}`, pHome, qsh.dec, qsh.am, odds.spreadHomeOdds ? 1 / odds.spreadHomeOdds : null, qsh.implied, qsh.am, qsh.prov, undefined, undefined, qsh.noVig, qsh.original),
        mkSel("spread_away", "Spread", `${away.short} ${-line > 0 ? "+" : ""}${-line}`, pAway, qsa.dec, qsa.am, odds.spreadAwayOdds ? 1 / odds.spreadAwayOdds : null, qsa.implied, qsa.am, qsa.prov, undefined, undefined, qsa.noVig, qsa.original),
      );
      for (const m of markets.filter((x) => x.group === "Spread" && x.odds)) {
        m.calibratedProb = calibrateBasketballTeam(m.prob, settings, "basketball_team:Spread");
        m.edge = m.calibratedProb - (m.implied ?? 1 / (m.odds as number));
        m.ev = m.calibratedProb * (m.odds as number) - 1;
      }
    }
    // Total
    if (odds?.totalLine !== null && odds?.totalLine !== undefined && odds.overOdds && odds.underOdds) {
      const line = odds.totalLine;
      const pOver = 1 - studentTCdf((line - predTotal) / sigmaTotalEff, 8);
      const combined = [...home.last10, ...away.last10];
      const overHits = combined.filter((g) => g.pts + g.oppPts > line).length;
      const overRate = combined.length ? overHits / combined.length : 0.5;
      const iOver = 1 / odds.overOdds, iUnder = 1 / odds.underOdds;
      const iSum = iOver + iUnder;
      const tFair = powerNoVig([odds.overOdds, odds.underOdds]);
      const qo = priceOf("overOdds", odds.overOdds, odds.overAmerican, tFair[0], pOver);
      const qu = priceOf("underOdds", odds.underOdds, odds.underAmerican, tFair[1], 1 - pOver);
      const o = mkSel("total_over", "Total", `Over ${line}`, pOver, qo.dec, qo.am, iOver, qo.implied, qo.am, qo.prov, odds.opening?.overOdds ?? null, odds.closing?.overOdds ?? null, qo.noVig, qo.original);
      const u = mkSel("total_under", "Total", `Under ${line}`, 1 - pOver, qu.dec, qu.am, iUnder, qu.implied, qu.am, qu.prov, odds.opening?.underOdds ?? null, odds.closing?.underOdds ?? null, qu.noVig, qu.original);
      o.edge = o.calibratedProb - (qo.implied ?? iOver / iSum); o.ev = o.odds ? o.calibratedProb * o.odds - 1 : null;
      u.edge = u.calibratedProb - (qu.implied ?? iUnder / iSum); u.ev = u.odds ? u.calibratedProb * u.odds - 1 : null;
      o.hist = { hit: overHits, n: combined.length, rate: overRate, consistency: Math.round(overRate * 100 * 0.9), seasons: [] };
      u.hist = { hit: combined.length - overHits, n: combined.length, rate: 1 - overRate, consistency: Math.round((1 - overRate) * 100 * 0.9), seasons: [] };
      const totalSegKey = "basketball_team:Total";
      const totalSeg = segmentSettings(settings, totalSegKey);
      const calOver = calibrateBasketballTeam(pOver, settings, totalSegKey);
      const calUnder = calibrateBasketballTeam(1 - pOver, settings, totalSegKey);
      for (const [m, cal] of [[o, calOver], [u, calUnder]] as const) {
        m.calibratedProb = cal;
        if (m.odds && m.implied !== null) {
          m.edge = cal - m.implied;
          m.ev = cal * m.odds - 1;
        }
      }
      const totalGreen = totalSeg?.greenProb ?? teamRule.totalGreenProb;
      const totalLean = totalSeg?.leanProb ?? teamRule.totalLeanProb;
      o.verdict = calOver >= totalGreen && overRate >= teamRule.totalGreenRate ? "green" : calOver >= totalLean ? "lean" : "neutral";
      u.verdict = calUnder >= totalGreen && 1 - overRate >= teamRule.totalGreenRate ? "green" : calUnder >= totalLean ? "lean" : "neutral";
      markets.push(o, u);
    }

    const pickPool = markets.filter((m) => m.prob >= 0.4);
    const topPicks = markets
      .filter((s) => s.odds !== null && s.marketVerified === true)
      .sort((a, b) => pickScore(b) - pickScore(a))
      .slice(0, 3);
    const bestEdge = markets.filter((m) => m.edge !== null).sort((a, b) => (b.edge ?? 0) * Math.min(1, b.prob * 1.4) - (a.edge ?? 0) * Math.min(1, a.prob * 1.4))[0] ?? null;
    const marketGap = bestEdge && (bestEdge.edge ?? 0) >= 0.04 && bestEdge.prob >= 0.4 ? bestEdge : null;

    const dots: string[] = [];
    dots.push(`Our predicted score: ${home.short} ${predHome.toFixed(1)} – ${predAway.toFixed(1)} ${away.short} (total ${predTotal.toFixed(1)}). This comes from recent scoring, defence and pace, with recent games counting more.`);
    dots.push(`Team strength: ${home.short} ${home.elo.toFixed(0)} vs ${away.short} ${away.elo.toFixed(0)}; recent record ${home.short} ${home.season.w}-${home.season.l} (${home.season.ppg} points per game), ${away.short} ${away.season.w}-${away.season.l} (${away.season.ppg} points per game).`);
    dots.push(`Availability: ${home.short} — ${summarizeAvailability(intel.home)}; ${away.short} — ${summarizeAvailability(intel.away)}.`);
    dots.push(`Rotation and rest: ${home.short} ${intel.home.restLabel.toLowerCase()}; ${away.short} ${intel.away.restLabel.toLowerCase()}. Missing rotation minutes: ${home.short} ${homeImpact.missingMinutes.toFixed(0)}, ${away.short} ${awayImpact.missingMinutes.toFixed(0)}.`);
    if (Math.abs(homeSchedule) > 0.05 || Math.abs(awaySchedule) > 0.05) {
      dots.push(`Schedule and travel: rest/congestion${home.abbr === "DEN" ? " and Denver altitude" : ""} shifted the projection by ${homeSchedule >= 0 ? "+" : ""}${homeSchedule.toFixed(1)} for ${home.short} and ${awaySchedule >= 0 ? "+" : ""}${awaySchedule.toFixed(1)} for ${away.short} points.`);
    }
    if (homeImpact.missingPoints > 0 || awayImpact.missingPoints > 0) {
      dots.push(`Injury adjustment: predicted score moved from ${rawPredHome.toFixed(1)}–${rawPredAway.toFixed(1)} to ${predHome.toFixed(1)}–${predAway.toFixed(1)} because of missing players (their replacements' scoring is already counted).`);
    }
    if (topPicks[0]?.odds && topPicks[0].implied !== null) {
      const t = topPicks[0];
      dots.push(`Odds check: our chance ${pct(t.prob)} vs ${pct(t.implied)} implied by the odds on "${t.label}" → we are ${(t.edge ?? 0) >= 0 ? "+" : ""}${((t.edge ?? 0) * 100).toFixed(1)} points ${(t.edge ?? 0) >= 0 ? "above" : "below"} the odds (a difference of opinion, not a proven advantage).`);
    } else {
      dots.push("No odds are listed for the leading pick right now — this is based on our model and recent form only.");
    }
    if (marketGap) {
      dots.push(`Us vs the odds: our adjusted model gives ${pct(marketGap.prob)} on "${marketGap.label}" while the odds (without the bookmaker's cut) imply ${pct(marketGap.implied)} — a ${((marketGap.edge ?? 0) * 100).toFixed(1)}-point disagreement (a difference of opinion, not a proven advantage).`);
    }
    const risks: string[] = [];
    if (odds) risks.push("Injury reports update until tip-off; a late scratch or minutes restriction can invalidate the adjustment. Confirm the final report before acting.");
    risks.push("Totals and score gaps swing with pace and late-game substitutions; a one-sided game changes minutes and who scores.");
    risks.push("Injury adjustments are estimates: replacement scoring is based on each team's recent rotation, not a full simulation of every lineup.");
    if (home.missing || away.missing) risks.push("One team is missing from the ratings dataset; league-average defaults are used.");

    const hs = Number(hc.score);
    const as = Number(ac.score);
    const hasScore = (state === "in" || state === "post") && hc.score !== undefined && ac.score !== undefined && Number.isFinite(hs) && Number.isFinite(as);
    games.push({
      id: String(ev.id), kickoff: ev.date ?? new Date().toISOString(),
      status: String(state === "in" ? (hasScore ? `LIVE ${hs}-${as}` : "LIVE") : state === "post" ? (hasScore ? `FT ${hs}-${as}` : "FT") : (st.detail ?? "Scheduled")),
      statusState: state,
      homeScore: hasScore ? hs : null,
      awayScore: hasScore ? as : null,
      homeHtScore: null,
      awayHtScore: null,
      completedAt: state === "post" ? new Date(Math.min(nowMs, kickoffMs + BBALL_DURATION_MS)).toISOString() : null,
      home, away, predHome, predAway, predTotal, predMargin, homeWin,
      monteCarlo: simulateBasketball({
        marginMean: predMargin, marginSd: sigmaMarginEff, totalMean: predTotal, totalSd: sigmaTotalEff,
        n: 1200, seed: hashSeed(String(ev.id)), df: 8,
      }),
      odds, markets, topPicks, dots, risks, bestEdge, marketGap, intel,
      availabilityShift: {
        home: Math.round((baseHome - (predHome - homeSchedule)) * 10) / 10,
        away: Math.round((baseAway - (predAway - awaySchedule)) * 10) / 10,
        total: Math.round(((baseHome + baseAway) - (predTotal - homeSchedule - awaySchedule)) * 10) / 10,
      },
      rotation: { homeMissingMinutes: homeImpact.missingMinutes, awayMissingMinutes: awayImpact.missingMinutes },
    });
  }
  games.sort((a, b) => +new Date(a.kickoff) - +new Date(b.kickoff));

  // ---- player props for teams playing today ----
  const propline = await proplinePromise;
  // Snapshot the latest pregame bookmaker lines: whatever is captured last before tip becomes the closing line.
  const pregameMarkets = propline.markets.filter((m) => !m.isLive);
  const gameMarketsByGame = new Map<BballGame, PlayerMarket[]>();
  for (const game of games) gameMarketsByGame.set(game, pregameMarkets.filter(buildMarketMatcher(game)));
  const players: BballPlayer[] = [];
  const teamMaxDate: Record<string, string> = {};
  for (const p of Object.values(data.players ?? {}) as any[]) {
    if (!teamMaxDate[p.team] || p.lastDate > teamMaxDate[p.team]) teamMaxDate[p.team] = p.lastDate;
  }
  for (const game of games) {
    const gameMarkets = gameMarketsByGame.get(game) ?? [];
    for (const side of [game.home, game.away]) {
      const roster = (Object.values(data.players ?? {}) as any[])
        .filter((p) => p.team === side.abbr && p.games >= 5 && p.min >= 12)
        .sort((a, b) => b.min - a.min)
        .slice(0, 8);
      const opp = side === game.home ? game.away : game.home;
      const teamIntel = side === game.home ? game.intel.home : game.intel.away;
      const oppIntel = side === game.home ? game.intel.away : game.intel.home;
      const missingMinutes = side === game.home ? game.rotation.homeMissingMinutes : game.rotation.awayMissingMinutes;
      const missingPoints = side === game.home ? game.availabilityShift.home : game.availabilityShift.away;
      for (const p of roster) {
        const outNow = teamIntel.out.some((x) => x.id === String(p.id) || x.name.toLowerCase() === String(p.name).toLowerCase());
        if (outNow) continue;
        players.push(buildPlayerProps({
          player: p, oppAbbr: opp.abbr, oppName: opp.short, teamName: side.short, gameId: game.id, data,
          teamIntel, oppIntel, missingMinutes, missingPoints, roster, settings,
          playerMarkets: gameMarkets,
          predMargin: game.predMargin,
          restDays: teamIntel.restDays,
          nowMs,
        }));
      }
    }
  }

  // Capture closing lines only for the stored main real lines, near tip-off.
  if (pregameMarkets.length) {
    const closingInputs: ClosingLineInput[] = [];
    const storedStatsByPlayer = new Map<string, Set<string>>();
    for (const player of players) {
      const stats = new Set<string>();
      for (const pick of [...player.recommended, ...player.allProps]) {
        if (stats.has(pick.stat) || pick.isMainLine !== true || pick.marketVerified !== true) continue;
        stats.add(pick.stat);
      }
      storedStatsByPlayer.set(player.id, stats);
    }
    for (const game of games) {
      if (!isNearTipOff(game.kickoff, nowMs)) continue;
      const gm = gameMarketsByGame.get(game) ?? [];
      for (const player of players) {
        if (player.gameId !== game.id) continue;
        const stats = storedStatsByPlayer.get(player.id);
        if (!stats?.size) continue;
        const storedPicks = [...player.recommended, ...player.allProps].filter((pick) =>
          pick.isMainLine === true && pick.marketVerified === true && stats.has(pick.stat));
        const seen = new Set<string>();
        for (const pick of storedPicks) {
          if (seen.has(pick.stat)) continue;
          seen.add(pick.stat);
          for (const m of gm) {
            if (m.stat !== pick.stat || !isFreshPlayerMarket(m, nowMs)) continue;
            if (Math.abs(m.line - pick.line) > 0.01 || !marketMatchesPlayer(m, player.id, player.name)) continue;
            closingInputs.push({
              sport: "basketball",
              eventDate: game.kickoff.slice(0, 10),
              homeTeam: game.home.name,
              awayTeam: game.away.name,
              playerName: m.playerName,
              playerId: m.playerId || null,
              stat: m.stat,
              line: m.line,
              overOdds: m.overOdds,
              underOdds: m.underOdds,
              bookmaker: m.bookmaker,
              commenceTime: m.commenceTime ?? game.kickoff,
            });
          }
        }
      }
    }
    if (closingInputs.length) {
      await recordPlayerClosingLines(closingInputs, now).catch((e) => console.error("closing lines", e));
    }
  }

  const recAll = players.flatMap((p) => p.recommended.map((r) => ({ p, r })));
  const seenGapPlayers = new Set<string>();
  const gapEdges: GapEdge[] = recAll
    .filter(({ p, r }) => (r.gapLift ?? 0) >= 0.02 && r.prob >= 0.55 && r.side === "over" && (!p.availability || p.availability.status === "probable"))
    .sort((a, b) => ((b.r.gapLift ?? 0) * b.r.prob + (b.r.hitWithout?.rate ?? 0) * 0.15) - ((a.r.gapLift ?? 0) * a.r.prob + (a.r.hitWithout?.rate ?? 0) * 0.15))
    .filter(({ p }) => {
      if (seenGapPlayers.has(p.id)) return false;
      seenGapPlayers.add(p.id);
      return true;
    })
    .slice(0, 12)
    .map(({ p, r }) => ({
      playerId: p.id,
      playerName: p.name,
      team: p.teamName,
      opp: p.opp,
      gameId: p.gameId,
      stat: r.stat,
      statLabel: r.statLabel,
      line: r.line,
      side: r.side,
      prob: r.prob,
      baselineProb: r.baselineProb ?? r.prob,
      gapLift: r.gapLift ?? 0,
      mu: r.mu,
      baselineMu: r.baselineMu ?? r.mu,
      hitWithout: r.hitWithout ?? null,
      missing: p.teammatesOut,
      reason: r.gapNote ?? `${p.name}'s projection is raised ${Math.round(((r.mu / Math.max(r.baselineMu ?? r.mu, 0.01)) - 1) * 100)}% because a key teammate is unavailable.`,
    }));
  // Only projections backed by a genuine bookmaker player market are actionable picks.
  const topPicks = recAll
    .filter(({ p, r }) => r.marketVerified === true && r.decimalOdds !== null && r.prob >= 0.6 && r.blendedHit >= 0.56 && (!p.availability || p.availability.status === "probable"))
    .sort((a, b) => (b.r.prob * 0.5 + b.r.blendedHit * 0.3 + (b.r.consistency / 100) * 0.2) - (a.r.prob * 0.5 + a.r.blendedHit * 0.3 + (a.r.consistency / 100) * 0.2))
    .slice(0, 14)
    .map(({ r }) => r);
  const lottery = players
    .flatMap((p) => p.allProps.filter((x) => x.kind === "milestone" && x.side === "over" && x.prob <= 0.1).map((r) => ({ p, r })))
    .sort((a, b) => a.r.prob - b.r.prob)
    .slice(0, 14)
    .map(({ r }) => r);

  // Hidden connections: who absorbs an injured player's minutes and shots, per game.
  const connections: BballConnection[] = [];
  for (const game of games) {
    const matchup = `${game.away.short} at ${game.home.short}`;
    for (const side of [game.home, game.away]) {
      const intel = side === game.home ? game.intel.home : game.intel.away;
      const opp = side === game.home ? game.away : game.home;
      const roster = (Object.values(data.players ?? {}) as any[])
        .filter((p) => p.team === side.abbr && p.games >= 5)
        .sort((a, b) => b.min - a.min);
      const outNames = new Set(intel.out.concat(intel.doubtful).map((x) => x.name.toLowerCase()));
      for (const inj of intel.out) {
        const injured = roster.find((p) => String(p.id) === inj.id || p.name.toLowerCase() === inj.name.toLowerCase());
        if (!injured || injured.min < 18) continue;
        const pos = String(injured.pos ?? "").toUpperCase();
        const sameRole = roster.filter((p) => {
          const n = String(p.name).toLowerCase();
          if (outNames.has(n)) return false;
          const q = String(p.pos ?? "").toUpperCase();
          return pos.startsWith(q.charAt(0)) || q.startsWith(pos.charAt(0));
        });
        const pool = sameRole.length ? sameRole : roster.filter((p) => !outNames.has(String(p.name).toLowerCase()));
        const beneficiary = pool.find((p) => p.min >= 15 && p.min < injured.min) ?? pool[0];
        if (!beneficiary) continue;
        const gain = Math.round(injured.min * 0.55);
        const points = Math.round((beneficiary.ppg * (gain / Math.max(beneficiary.min, 1))) * 10) / 10;
        connections.push({
          gameId: game.id,
          matchup,
          outPlayer: inj.name,
          outStatus: "out",
          beneficiary: beneficiary.name,
          beneficiaryTeam: side.short,
          reason: `${inj.name} is out (${injured.min.toFixed(0)} min/game), so ${beneficiary.name} is first in line for roughly ${gain} of those minutes against ${opp.short} — about +${points.toFixed(1)} points on his ${beneficiary.ppg.toFixed(1)} average before matchup adjustments.`,
        });
      }
    }
    if (connections.filter((c) => c.gameId === game.id).length > 3) break;
  }
  connections.splice(6);

  // ---- value gaps, buy targets and source coverage ----
  const marketsByPlayer = new Map<string, PlayerMarket[]>();
  for (const m of pregameMarkets) {
    const key = normPersonName(m.playerName);
    const list = marketsByPlayer.get(key) ?? [];
    list.push(m);
    marketsByPlayer.set(key, list);
  }
  const gapCandidates: ValueGap[] = [];
  const playerMissReasons: MissReason[] = [];
  let playersWithLines = 0;
  const buyTargets: BasketballBoard["buyTargets"] = [];
  for (const p of players) {
    const verified = p.allProps.filter((x) => x.marketVerified === true && x.decimalOdds != null && x.lineSource === "bookmaker");
    const pMarkets = marketsByPlayer.get(normPersonName(p.name)) ?? [];
    if (verified.length) playersWithLines++;
    else {
      if (!pMarkets.length) addMiss(playerMissReasons, "Player not found in any bookmaker player market", p.name);
      else {
        const newest = Math.max(...pMarkets.map((m) => Date.parse(String(m.providerTimestamp ?? m.retrievedAt ?? "")) || 0));
        const ageMs = nowMs - newest;
        if (!Number.isFinite(newest) || newest <= 0) addMiss(playerMissReasons, "Bookmaker quote has no timestamp", p.name);
        else if (ageMs > PREGAME_QUOTE_MAX_AGE_MS) addMiss(playerMissReasons, `Quotes stale (>${Math.round(PREGAME_QUOTE_MAX_AGE_MS / 60000)} min old)`, p.name);
        else addMiss(playerMissReasons, "No bookmaker line matched player, stat and exact line", p.name);
      }
      if (!pMarkets.length && !marketsByPlayer.size) addMiss(playerMissReasons, "No player-market source returned data", p.name);
    }
    for (const stat of ["pts", "reb", "ast", "tpm", "pra"] as BballStat[]) {
      const statVerified = verified.some((x) => x.stat === stat);
      if (!statVerified) addMiss(playerMissReasons, `Stat not offered or unmatched (${stat})`, p.name);
    }
    for (const x of verified) {
      const pct = x.calibratedProb;
      const dec = Number(x.decimalOdds);
      if (!Number.isFinite(dec) || dec <= 1) continue;
      const sameLine = pMarkets.filter((m) => m.stat === x.stat && Math.abs(m.line - x.line) < 0.001);
      const sameBook = sameLine.find((m) => m.bookmaker === x.bookmaker) ?? sameLine[0];
      const fair = sameBook ? marketPairNoVig(sameBook.overOdds, sameBook.underOdds) : null;
      const marketPct = fair ? (x.side === "over" ? fair.over : fair.under) : 1 / dec;
      const edge = pct - marketPct;
      const ageSec = quoteAgeSec(x.quoteTimestamp ?? x.quoteRetrievedAt ?? null, nowMs);
      if (edge < 0.01 || edge > 0.35) continue;
      if (dec < 1.25 || dec > 4.0) continue;
      if (marketPct < 0.12 || marketPct > 0.88) continue;
      if (ageSec == null || ageSec > PREGAME_QUOTE_MAX_AGE_MS / 1000) continue;
      const quoteAt = x.quoteTimestamp ?? x.quoteRetrievedAt ?? null;
      gapCandidates.push({
        id: `${p.id}|${x.stat}|${x.line}|${x.side}|${x.bookmaker ?? "book"}`,
        sport: "basketball",
        kind: "player",
        label: `${p.name} ${x.side === "over" ? "Over" : "Under"} ${x.line} ${x.statLabel}`,
        match: `${p.teamName} vs ${p.oppName}`,
        gameId: p.gameId,
        playerId: p.id,
        playerName: p.name,
        team: p.teamName,
        opp: p.oppName,
        stat: x.stat,
        statLabel: x.statLabel,
        line: x.line,
        side: x.side,
        odds: dec,
        bookmaker: x.bookmaker ?? sameBook?.bookmaker ?? null,
        bookCount: Math.max(x.bookCount ?? 0, sameLine.length),
        modelPct: pct,
        marketPct,
        edge,
        ev: pct * dec - 1,
        quoteAgeSec: quoteAgeSec(quoteAt, nowMs),
        quoteAt: quoteAt ? String(quoteAt) : null,
        live: false,
        experimental: false,
        source: x.source ?? sameBook?.source ?? "bookmaker",
        note: x.gapNote,
      });
    }
    const recByStat = new Map<BballStat, PropPick>();
    for (const r of p.recommended) if (!recByStat.has(r.stat)) recByStat.set(r.stat, r);
    if (p.min < 10) continue;
    for (const [stat, r] of recByStat) {
      if (verified.some((x) => x.stat === stat)) continue;
      const target = buildBuyTarget({
        stat,
        statLabel: r.statLabel,
        mu: r.mu,
        sd: r.sd,
        uncertainty: r.uncertainty,
        minProb: 0.58,
        minOdds: 1.9,
        minLineGap: 0.5,
      });
      if (target.skip || (!target.over && !target.under)) continue;
      buyTargets.push({
        ...target,
        playerId: p.id,
        playerName: p.name,
        team: p.teamName,
        opp: p.oppName,
        gameId: p.gameId,
        mu: r.mu,
        sd: r.sd,
        uncertainty: r.uncertainty,
      });
    }
  }
  const topBuyTargets = buyTargets
    .filter((t) => t.mu >= 3)
    .sort(
      (a, b) =>
        Math.max(b.over?.conservativePct ?? 0, b.under?.conservativePct ?? 0) -
        Math.max(a.over?.conservativePct ?? 0, a.under?.conservativePct ?? 0),
    )
    .slice(0, 60);
  // Match-level gaps from verified ESPN match odds.
  let gamesWithLines = 0;
  const matchMissReasons: MissReason[] = [];
  for (const g of games) {
    const real = g.markets.filter((s) => s.odds !== null && s.marketVerified !== false);
    if (real.length) gamesWithLines++;
    else addMiss(matchMissReasons, "No verified match odds for this fixture", `${g.away.short} at ${g.home.short}`);
    if (!real.length) continue;
    for (const s of real) {
      if (s.edge === null || s.edge < 0.015) continue;
      const lineMatch = String(s.label).match(/-?\d+(?:\.\d+)?/);
      const line = lineMatch ? Number(lineMatch[0]) : 0;
      const low = String(s.label).toLowerCase();
      const side: ValueGap["side"] = low.includes("over") ? "over" : low.includes("under") ? "under" : low.includes(String(g.home.short).toLowerCase()) || low.includes(String(g.home.abbr).toLowerCase()) ? "home" : "away";
      const pct = s.calibratedProb;
      const marketPct = s.implied ?? s.bestNoVigProb ?? null;
      gapCandidates.push({
        id: `${g.id}|${s.key}`,
        sport: "basketball",
        kind: "match",
        label: `${g.away.short} at ${g.home.short} · ${s.label}`,
        match: `${g.away.short} at ${g.home.short}`,
        gameId: g.id,
        stat: String(s.group || "match"),
        statLabel: s.group || "Match",
        line,
        side,
        odds: s.odds,
        bookmaker: s.bestProvider ?? "ESPN",
        bookCount: s.bookCount ?? 1,
        modelPct: pct,
        marketPct,
        edge: s.edge,
        ev: s.ev ?? (s.odds ? pct * s.odds - 1 : null),
        quoteAgeSec: quoteAgeSec(s.providerTimestamp, nowMs),
        quoteAt: s.providerTimestamp ?? null,
        live: g.statusState === "in",
        experimental: false,
        source: "ESPN",
      });
    }
  }
  const topGaps = rankValueGaps(gapCandidates).slice(0, 30);
  const experimentalGaps: ValueGap[] = gapEdges.map((e) => {
    const p = players.find((pl) => pl.id === e.playerId);
    const prop = p?.recommended.find((r) => r.stat === e.stat && Math.abs(r.line - e.line) < 0.001 && r.side === e.side);
    const realOdds = prop?.decimalOdds ?? null;
    const pct = e.prob;
    const marketPct = prop?.marketVerified && prop.decimalOdds ? 1 / prop.decimalOdds : null;
    return {
      id: `exp|${e.playerId}|${e.stat}|${e.line}|${e.side}`,
      sport: "basketball",
      kind: "experimental",
      label: `${e.playerName} ${e.side === "over" ? "Over" : "Under"} ${e.line} ${e.statLabel} (teammate out)`,
      match: `${e.team} vs ${e.opp}`,
      gameId: e.gameId,
      playerId: e.playerId,
      playerName: e.playerName,
      team: e.team,
      opp: e.opp,
      stat: e.stat,
      statLabel: e.statLabel,
      line: e.line,
      side: e.side,
      odds: realOdds,
      bookmaker: prop?.bookmaker ?? null,
      bookCount: prop?.bookCount ?? 0,
      modelPct: pct,
      marketPct,
      edge: marketPct != null ? pct - marketPct : null,
      ev: realOdds ? pct * realOdds - 1 : null,
      quoteAgeSec: quoteAgeSec(prop?.quoteTimestamp ?? prop?.quoteRetrievedAt ?? null, nowMs),
      quoteAt: prop?.quoteTimestamp ?? prop?.quoteRetrievedAt ?? null,
      live: false,
      experimental: true,
      note: `${e.reason} Experimental: not a recommended bet until tracked results confirm it.`,
      source: prop?.source ?? "model",
    };
  });
  const oddsSources = mergeCoverageSources(propline.sources);
  const coverage: SportCoverage = {
    sport: "basketball",
    generatedAt: now.toISOString(),
    playersProjected: players.length,
    linesFound: playersWithLines,
    linesMissed: players.length - playersWithLines,
    sources: oddsSources,
    playerCoverage: {
      projected: players.length,
      withLines: playersWithLines,
      withoutLines: players.length - playersWithLines,
      reasons: playerMissReasons,
    },
    matchCoverage: {
      games: games.length,
      withLines: gamesWithLines,
      withoutLines: games.length - gamesWithLines,
      reasons: matchMissReasons,
    },
  };

  const refresh = summariseRefresh(fetchedUrls, now);
  const board: BasketballBoard = {
    fetchedAt: refresh.lastSuccessAt ?? now.toISOString(),
    ratingsThrough: data.ratingsThrough,
    games, players, topPicks, lottery, gapEdges, connections,
    topGaps, experimentalGaps, buyTargets: topBuyTargets, coverage, oddsSources,
    live,
    source: `ESPN live NBA slate & DraftKings odds · FanDuel player game logs (through yesterday)${pregameMarkets.length ? ` · ${oddsSources.map((s) => s.source).filter((v, i, a) => a.indexOf(v) === i).join(" + ") || "bookmaker"} NBA player markets` : ""}`,
    league: { avgPoints: data.league.avgPoints, sigmaTotal: data.league.sigmaTotal, sigmaMargin: data.league.sigmaMargin },
    refresh,
  };
  const { archiveBasketballBoard } = await import("./day-archive");
  await archiveBasketballBoard(board).catch(() => {});
  return board;
}
