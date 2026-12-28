import { footballData } from "./data";
import { ESPN_BASE, espnCachedJson, espnJson, espnSnapshotTimes, istDateString, mapLimit, parseCompetitors, parseEspnOdds, type ParsedOdds } from "./espn";
import { FINISHED_WINDOW_MS, FOOTBALL_DURATION_MS } from "./tab-window";
import {
  availabilityWeight, buildSoccerIntel, emptyMatchIntel, parseRosterInjuries, summarizeAvailability,
  type AvailabilityPlayer, type MatchIntel, type TeamIntel,
} from "./intel";
import { clamp, poissonPmf } from "./math";
import { pct, type Verdict } from "./format";
import { powerNoVig } from "./odds";
import { competitionByEspn, fixtureCompetitions, predictionCompetitions } from "./competitions";
import { summariseRefresh, type BoardRefresh } from "./refresh";
import { loadProplineSoccerOdds, proplineSoccerKey, type ProplineFixtureOdds } from "./propline";
import { softnessWeight, staleLineSignal, footballCorrelatedPairs } from "./market-edges";
import { simulateFootball, hashSeed } from "./monte-carlo";
import { hasFreshRealPrice, requireFreshPriceForGreen } from "./pick-tiers";

// ESPN rate-limits bursts (HTTP 403) and Cloudflare caps subrequests per invocation (50), so
// each build fetches a capped slice of scoreboards and intel and serves the rest from snapshots.
const SCOREBOARD_FETCH_BUDGET = 32;
const INTEL_FETCH_BUDGET = 8;

function normalizeFixtureTeam(raw: string): string {
  return String(raw ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|afc|cd|sv|sk|fk|nk|if|bk|club|de|la|the)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

function fixtureTeamsMatch(a: string, b: string): boolean {
  const na = normalizeFixtureTeam(a);
  const nb = normalizeFixtureTeam(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  return (na.split(" ").pop() ?? "") === (nb.split(" ").pop() ?? "") && (na.split(" ").pop() ?? "").length >= 4;
}

function matchProplineFixtureOdds(
  fixtures: ProplineFixtureOdds[] | undefined,
  home: string,
  away: string,
  kickoff: string,
): { odds: ParsedOdds; eventId: string } | null {
  if (!fixtures?.length) return null;
  const t = Date.parse(kickoff);
  for (const fx of fixtures) {
    const ft = Date.parse(fx.commenceTime);
    if (Number.isFinite(t) && Number.isFinite(ft) && Math.abs(t - ft) > 6 * 3600 * 1000) continue;
    if (!fixtureTeamsMatch(home, fx.homeTeam) || !fixtureTeamsMatch(away, fx.awayTeam)) continue;
    const odds = { ...fx.odds, details: `PropLine event ${fx.id}` };
    return { odds, eventId: fx.id };
  }
  return null;
}
import {
  DEFAULT_FOOTBALL_RULES, DEFAULT_SETTINGS, calibrateFootball, segmentSettings,
  type FootballRuleSettings, type ModelSettings,
} from "./model-settings";

export interface HistStat {
  hit: number;
  n: number;
  rate: number;
  consistency: number;
  seasons: { season: string; n: number; hits: number; rate: number }[];
}

export interface Selection {
  key: string;
  group: string;
  label: string;
  shortLabel?: string;
  prob: number;
  hist: HistStat | null;
  verdict: Verdict;
  odds: number | null;
  american: string | null;
  implied: number | null;
  edge: number | null;
  ev: number | null;
  /** Independent model probability used for decisions and verdicts (never blended with bookmaker odds). */
  calibratedProb: number;
  bestOdds: number | null;
  bestAmerican: string | null;
  bestProvider: string | null;
  bestOriginal?: string | null;
  bestNoVigProb?: number | null;
  bookCount: number;
  openingOdds: number | null;
  closingOdds: number | null;
  movementDelta: number | null;
  /** True only when a bookmaker quote was matched to this exact selection and line. */
  marketVerified?: boolean;
  /** Provider-side price timestamp when the feed supplies one; otherwise null. */
  providerTimestamp?: string | null;
}

export interface TeamLite {
  key: string;
  name: string;
  short: string;
  abbr: string;
  elo: number;
  att: number;
  def: number;
  season: { gp: number; w: number; d: number; l: number; gf: number; ga: number; ppg: number };
  form: { date: string; opp: string; home: boolean; gf: number; ga: number; res: string }[];
  rates: { over25: number; btts: number; scored2: number; conceded2: number };
  missing?: boolean;
  /** Where these ratings came from: the team's own league, another modeled league, or the fallback rating. */
  ratingSource?: "league" | "shared" | "fallback";
}

/** Replace generic "Home"/"Away" words in a market label with the actual team names. */
export function labelWithTeams(label: string, homeShort: string, awayShort: string): string {
  return label.replace(/\bHome\b/g, homeShort).replace(/\bAway\b/g, awayShort);
}

export interface Fixture {
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  status: string;
  statusState: string;
  homeScore?: number | null;
  awayScore?: number | null;
  homeHtScore?: number | null;
  awayHtScore?: number | null;
  completedAt?: string | null;
  venue: string | null;
  home: TeamLite;
  away: TeamLite;
  headline: { home: number; draw: number; away: number };
  lambdaHome: number;
  lambdaAway: number;
  eloDiff: number;
  bucket: string;
  bucketLabel: string;
  bucketN: number;
  markets: Selection[];
  topPicks: Selection[];
  avoid: Selection[];
  dots: string[];
  risks: string[];
  odds: ParsedOdds | null;
  bestEdge: Selection | null;
  marketGap: Selection | null;
  intel: MatchIntel;
  live: boolean;
  /** False when a competition has no provider fixtures or no shared model available. */
  predictionSupported?: boolean;
  /** Strength of the rating evidence behind the forecast. */
  evidenceQuality?: "high" | "medium" | "low";
  /** True when ESPN or the competition format marks the venue as neutral. */
  neutralSite?: boolean;
  /** True for knockout ties where the forecast covers the 90-minute match only. */
  knockout?: boolean;
  /** Which shared model was used for this competition. */
  modelSource?: string;
  /** Knockout/leg context shown alongside a 90-minute forecast. */
  tieNote?: string | null;
  /** Strongest pre-match market that passes the recommendation qualification checks. */
  topMarket?: import("./decision").TopMarket | null;
  /** Seeded Monte Carlo simulation of the Dixon-Coles score distribution (diagnostic). */
  monteCarlo?: { samples: number; homeWin: number; draw: number; awayWin: number; over25: number; btts: number; meanHome: number; meanAway: number };
}

export interface FootballBoard {
  fetchedAt: string;
  ratingsThrough: string;
  leagues: { espn: string; name: string; short: string; country: string; predictionSupported?: boolean }[];
  fixtures: Fixture[];
  live: boolean;
  source: string;
  refresh?: BoardRefresh;
}

const BUCKET_LABELS: Record<string, string> = {
  even: "Evenly matched (Elo gap under 50)",
  home_50_150: "Home favourite, 50–150 Elo edge",
  home_150_300: "Home favourite, 150–300 Elo edge",
  home_300p: "Home strong favourite, 300+ Elo edge",
  away_50_150: "Away favourite, 50–150 Elo edge",
  away_150_300: "Away favourite, 150–300 Elo edge",
  away_300p: "Away strong favourite, 300+ Elo edge",
};

const BUCKET_SHORT: Record<string, string> = {
  even: "even matchups",
  home_50_150: "home favourites by 50–150 Elo",
  home_150_300: "home favourites by 150–300 Elo",
  home_300p: "home strong favourites (300+ Elo)",
  away_50_150: "away favourites by 50–150 Elo",
  away_150_300: "away favourites by 150–300 Elo",
  away_300p: "away strong favourites (300+ Elo)",
};

export function eloBucket(diff: number): string {
  const ad = Math.abs(diff);
  if (ad < 50) return "even";
  const side = diff > 0 ? "home" : "away";
  const tier = ad < 150 ? "50_150" : ad < 300 ? "150_300" : "300p";
  return `${side}_${tier}`;
}

function dixonColesWeight(i: number, j: number, lh: number, la: number, rho: number): number {
  if (i === 0 && j === 0) return Math.max(0, 1 - lh * la * rho);
  if (i === 0 && j === 1) return Math.max(0, 1 + lh * rho);
  if (i === 1 && j === 0) return Math.max(0, 1 + la * rho);
  if (i === 1 && j === 1) return Math.max(0, 1 - rho);
  return 1;
}

function scoreMatrix(lh: number, la: number, rho: number, maxG = 8): number[][] {
  const mat: number[][] = [];
  let sum = 0;
  for (let i = 0; i <= maxG; i++) {
    mat.push([]);
    for (let j = 0; j <= maxG; j++) {
      const p = poissonPmf(i, lh) * poissonPmf(j, la) * dixonColesWeight(i, j, lh, la, rho);
      mat[i][j] = p;
      sum += p;
    }
  }
  for (let i = 0; i <= maxG; i++) for (let j = 0; j <= maxG; j++) mat[i][j] /= sum;
  return mat;
}

type RawSel = { key: string; group: string; label: string; prob: number };

export function rawMarkets(lh: number, la: number, rho: number) {
  const mat = scoreMatrix(lh, la, rho, 8);
  let home = 0, draw = 0, away = 0, over15 = 0, over25 = 0, over35 = 0, btts = 0, odd = 0;
  let homeCs = 0, awayCs = 0, homeO05 = 0, homeO15 = 0, homeO25 = 0, awayO05 = 0, awayO15 = 0, awayO25 = 0;
  let homeWtn = 0, awayWtn = 0, homeBy1 = 0, homeBy2 = 0, homeBy3 = 0, awayBy1 = 0, awayBy2 = 0, awayBy3 = 0;
  const scores: { i: number; j: number; p: number }[] = [];
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const p = mat[i][j];
      const tot = i + j;
      if (i > j) {
        home += p;
        if (i - j === 1) homeBy1 += p;
        if (i - j >= 2) homeBy2 += p;
        if (i - j >= 3) homeBy3 += p;
        if (j === 0) homeWtn += p;
      } else if (i === j) draw += p;
      else {
        away += p;
        if (j - i === 1) awayBy1 += p;
        if (j - i >= 2) awayBy2 += p;
        if (j - i >= 3) awayBy3 += p;
        if (i === 0) awayWtn += p;
      }
      if (tot >= 2) over15 += p;
      if (tot >= 3) over25 += p;
      if (tot >= 4) over35 += p;
      if (i > 0 && j > 0) btts += p;
      if (tot % 2 === 1) odd += p;
      if (j === 0) homeCs += p;
      if (i === 0) awayCs += p;
      if (i >= 1) homeO05 += p;
      if (i >= 2) homeO15 += p;
      if (i >= 3) homeO25 += p;
      if (j >= 1) awayO05 += p;
      if (j >= 2) awayO15 += p;
      if (j >= 3) awayO25 += p;
      scores.push({ i, j, p });
    }
  }

  const sels: RawSel[] = [
    { key: "home", group: "Match result", label: "Home win", prob: home },
    { key: "draw", group: "Match result", label: "Draw", prob: draw },
    { key: "away", group: "Match result", label: "Away win", prob: away },
    { key: "dc_home", group: "Double chance", label: "Home or Draw (1X)", prob: home + draw },
    { key: "dc_12", group: "Double chance", label: "Home or Away (12)", prob: home + away },
    { key: "dc_away", group: "Double chance", label: "Draw or Away (X2)", prob: draw + away },
    { key: "dnb_home", group: "Draw no bet", label: "Home (DNB)", prob: home / Math.max(1e-9, home + away) },
    { key: "dnb_away", group: "Draw no bet", label: "Away (DNB)", prob: away / Math.max(1e-9, home + away) },
    { key: "hcap_home_-0.5", group: "Handicap", label: "Home -0.5", prob: home },
    { key: "hcap_home_-1.5", group: "Handicap", label: "Home -1.5", prob: homeBy2 },
    { key: "hcap_home_+1.5", group: "Handicap", label: "Home +1.5", prob: 1 - awayBy2 },
    { key: "hcap_away_-0.5", group: "Handicap", label: "Away -0.5", prob: away },
    { key: "hcap_away_-1.5", group: "Handicap", label: "Away -1.5", prob: awayBy2 },
    { key: "hcap_away_+1.5", group: "Handicap", label: "Away +1.5", prob: 1 - homeBy2 },
    { key: "over15", group: "Total goals", label: "Over 1.5 goals", prob: over15 },
    { key: "under15", group: "Total goals", label: "Under 1.5 goals", prob: 1 - over15 },
    { key: "over25", group: "Total goals", label: "Over 2.5 goals", prob: over25 },
    { key: "under25", group: "Total goals", label: "Under 2.5 goals", prob: 1 - over25 },
    { key: "over35", group: "Total goals", label: "Over 3.5 goals", prob: over35 },
    { key: "under35", group: "Total goals", label: "Under 3.5 goals", prob: 1 - over35 },
    { key: "btts", group: "Both teams to score", label: "BTTS — Yes", prob: btts },
    { key: "btts_no", group: "Both teams to score", label: "BTTS — No", prob: 1 - btts },
    { key: "home_over05", group: "Team totals", label: "Home Over 0.5", prob: homeO05 },
    { key: "home_over15", group: "Team totals", label: "Home Over 1.5", prob: homeO15 },
    { key: "home_over25", group: "Team totals", label: "Home Over 2.5", prob: homeO25 },
    { key: "away_over05", group: "Team totals", label: "Away Over 0.5", prob: awayO05 },
    { key: "away_over15", group: "Team totals", label: "Away Over 1.5", prob: awayO15 },
    { key: "away_over25", group: "Team totals", label: "Away Over 2.5", prob: awayO25 },
    { key: "home_cs", group: "Clean sheet", label: "Home clean sheet", prob: homeCs },
    { key: "away_cs", group: "Clean sheet", label: "Away clean sheet", prob: awayCs },
    { key: "home_win_to_nil", group: "Win to nil", label: "Home win to nil", prob: homeWtn },
    { key: "away_win_to_nil", group: "Win to nil", label: "Away win to nil", prob: awayWtn },
    { key: "odd", group: "Odd / Even", label: "Odd total goals", prob: odd },
    { key: "even", group: "Odd / Even", label: "Even total goals", prob: 1 - odd },
    { key: "margin_home_1", group: "Winning margin", label: "Home by 1", prob: homeBy1 },
    { key: "margin_home_2p", group: "Winning margin", label: "Home by 2+", prob: homeBy2 },
    { key: "margin_draw", group: "Winning margin", label: "Draw", prob: draw },
    { key: "margin_away_1", group: "Winning margin", label: "Away by 1", prob: awayBy1 },
    { key: "margin_away_2p", group: "Winning margin", label: "Away by 2+", prob: awayBy2 },
  ];

  // Half-time + HT/FT (independent halves, ~44% of goals before the break)
  const lh1 = lh * 0.44, la1 = la * 0.44, lh2 = lh * 0.56, la2 = la * 0.56;
  let htHome = 0, htDraw = 0, htAway = 0, htO05 = 0, htO15 = 0;
  const htft: Record<string, number> = {};
  for (const k of ["H", "D", "A"]) for (const v of ["H", "D", "A"]) htft[`htft_${k}_${v}`] = 0;
  for (let i = 0; i <= 5; i++) for (let j = 0; j <= 5; j++) {
    const p1 = poissonPmf(i, lh1) * poissonPmf(j, la1) * dixonColesWeight(i, j, lh1, la1, rho);
    if (i + j >= 1) htO05 += p1;
    if (i + j >= 2) htO15 += p1;
    const htr = i > j ? "H" : i === j ? "D" : "A";
    if (htr === "H") htHome += p1; else if (htr === "D") htDraw += p1; else htAway += p1;
    for (let k = 0; k <= 6; k++) for (let l = 0; l <= 6; l++) {
      const p2 = poissonPmf(k, lh2) * poissonPmf(l, la2) * dixonColesWeight(k, l, lh2, la2, rho);
      const fi = i + k, fj = j + l;
      const ftr = fi > fj ? "H" : fi === fj ? "D" : "A";
      htft[`htft_${htr}_${ftr}`] += p1 * p2;
    }
  }
  const htftLabels: Record<string, string> = {
    H_H: "Home / Home", D_H: "Draw / Home", A_H: "Away / Home",
    H_D: "Home / Draw", D_D: "Draw / Draw", A_D: "Away / Draw",
    H_A: "Home / Away", D_A: "Draw / Away", A_A: "Away / Away",
  };
  for (const k of Object.keys(htft)) {
    sels.push({ key: k, group: "Half-time / Full-time", label: htftLabels[k.replace("htft_", "")] ?? k, prob: htft[k] });
  }
  sels.push({ key: "ht_home", group: "Half-time", label: "HT: Home lead", prob: htHome });
  sels.push({ key: "ht_draw", group: "Half-time", label: "HT: Draw", prob: htDraw });
  sels.push({ key: "ht_away", group: "Half-time", label: "HT: Away lead", prob: htAway });
  sels.push({ key: "ht_over05", group: "Half-time", label: "HT Over 0.5 goals", prob: htO05 });
  sels.push({ key: "ht_over15", group: "Half-time", label: "HT Over 1.5 goals", prob: htO15 });

  scores.sort((a, b) => b.p - a.p);
  for (const s of scores) {
    if (s.p >= 0.003) {
      sels.push({ key: `cs_${s.i}_${s.j}`, group: "Correct score", label: `${s.i}-${s.j}`, prob: s.p });
    }
  }

  return { sels, home, draw, away, over25 };
}

type Counts = Record<string, number>;

function histBase(key: string, counts: Counts, n: number): { hit: number; n: number } | null {
  const c = (k: string) => counts[k] ?? 0;
  const direct = ["home", "draw", "away", "over15", "over25", "over35", "btts", "odd", "home_cs", "away_cs", "home_over05",
    "home_over15", "home_over25", "away_over05", "away_over15", "away_over25", "home_win_to_nil", "away_win_to_nil", "home_by2",
    "away_by2", "ht_home", "ht_draw", "ht_away", "ht_over05", "ht_over15"];
  if (direct.includes(key)) return { hit: c(key), n };
  switch (key) {
    case "dc_home": return { hit: c("home") + c("draw"), n };
    case "dc_12": return { hit: c("home") + c("away"), n };
    case "dc_away": return { hit: c("draw") + c("away"), n };
    case "dnb_home": return { hit: c("home"), n: c("home") + c("away") };
    case "dnb_away": return { hit: c("away"), n: c("home") + c("away") };
    case "hcap_home_-0.5": return { hit: c("home"), n };
    case "hcap_away_-0.5": return { hit: c("away"), n };
    case "hcap_home_+0.5": return { hit: n - c("away"), n };
    case "hcap_away_+0.5": return { hit: n - c("home"), n };
    case "hcap_home_-1.5": return { hit: c("home_by2"), n };
    case "hcap_home_+1.5": return { hit: n - c("away_by2"), n };
    case "hcap_away_-1.5": return { hit: c("away_by2"), n };
    case "hcap_away_+1.5": return { hit: n - c("home_by2"), n };
    case "under15": return { hit: n - c("over15"), n };
    case "under25": return { hit: n - c("over25"), n };
    case "under35": return { hit: n - c("over35"), n };
    case "btts_no": return { hit: n - c("btts"), n };
    case "even": return { hit: n - c("odd"), n };
    case "margin_home_1": return { hit: c("home") - c("home_by2"), n };
    case "margin_home_2p": return { hit: c("home_by2"), n };
    case "margin_draw": return { hit: c("draw"), n };
    case "margin_away_1": return { hit: c("away") - c("away_by2"), n };
    case "margin_away_2p": return { hit: c("away_by2"), n };
    default: return null; // exact scores & HT/FT have no 3-season profile
  }
}

function consistencyOf(hit: number, n: number, seasons: { season: string; n: number; hits: number; rate: number }[]): number {
  const shrunk = (hit + 4) / (n + 8);
  const rates = seasons.map((s) => s.rate);
  let sd = 0;
  if (rates.length > 1) {
    const m = rates.reduce((a, b) => a + b, 0) / rates.length;
    sd = Math.sqrt(rates.reduce((a, b) => a + (b - m) * (b - m), 0) / (rates.length - 1));
  }
  const stability = clamp(1 - sd * 3.2, 0, 1);
  const sampleFactor = Math.min(1, n / 220);
  return Math.round(100 * (0.66 * shrunk + 0.34 * shrunk * stability) * (0.88 + 0.12 * sampleFactor) * 10) / 10;
}

export function histFromProfile(profile: any, key: string): HistStat | null {
  if (!profile) return null;
  const base = histBase(key, profile.totals ?? {}, profile.n ?? 0);
  if (!base || base.n <= 0) return null;
  const seasons = Object.keys(profile.seasons ?? {}).sort().map((season) => {
    const s = profile.seasons[season];
    const sb = histBase(key, s.counts ?? {}, s.n ?? 0);
    if (!sb || sb.n <= 0) return { season, n: 0, hits: 0, rate: 0 };
    return { season, n: sb.n, hits: sb.hit, rate: sb.hit / sb.n };
  }).filter((s) => s.n > 0);
  return {
    hit: base.hit,
    n: base.n,
    rate: base.hit / base.n,
    consistency: consistencyOf(base.hit, base.n, seasons),
    seasons,
  };
}

export function footballVerdict(prob: number, hist: HistStat | null, s: FootballRuleSettings = DEFAULT_FOOTBALL_RULES): Verdict {
  if (prob <= s.avoidProb) return "avoid";
  if (hist && hist.n >= 40) {
    if (prob >= s.greenProb && hist.rate >= s.greenHistRate && hist.consistency >= s.greenConsistency && prob - hist.rate <= s.greenGapMax) return "green";
    if (prob - hist.rate >= s.trapGap) return "trap";
  }
  if (prob >= s.leanProb) return "lean";
  return "neutral";
}

const TOTAL_KEY_FROM_LINE: Record<string, { over: string; under: string }> = {
  "1.5": { over: "over15", under: "under15" },
  "2.5": { over: "over25", under: "under25" },
  "3.5": { over: "over35", under: "under35" },
};

/** Calibration when no market price exists, fitted walk-forward on 2023-24/2024-25 and checked on 2025-26. */
export function calibratedFootballProb(key: string, rawProb: number, settings: ModelSettings = DEFAULT_SETTINGS): number {
  return calibrateFootball(rawProb, key, settings);
}

function setQuote(s: Selection, price: number | null, american: string | null, provider: string | null, fairProb: number | null, bookCount: number, noVigProb: number | null = null, original: string | null = null) {
  if (price === null || !Number.isFinite(price) || price <= 1) return;
  s.odds = price;
  s.bestOdds = price;
  s.american = american;
  s.bestAmerican = american;
  s.bestProvider = provider;
  s.bestOriginal = original;
  const marketNoVig = noVigProb ?? fairProb ?? null;
  s.bestNoVigProb = marketNoVig;
  s.bookCount = bookCount;
  s.marketVerified = true;
  // Bookmaker comparison only: edge is model % minus the no-vig market %, never the vig-inclusive 1 / price.
  s.implied = marketNoVig;
  s.edge = marketNoVig !== null ? s.calibratedProb - marketNoVig : null;
  s.ev = s.calibratedProb * price - 1;
}

function attachOdds(sels: Selection[], odds: ParsedOdds | null) {
  if (!odds) return;
  const best = odds.best;
  const books = odds.bookCount || 1;
  // 1X2: remove vig across all three
  const fair123 = powerNoVig([odds.home, odds.draw, odds.away]);
  const open123 = odds.opening ? powerNoVig([odds.opening.home, odds.opening.draw, odds.opening.away]) : [null, null, null];
  const keys = ["home", "draw", "away"] as const;
  keys.forEach((key, i) => {
    const s = sels.find((x) => x.key === key);
    if (!s) return;
    const q = best?.[key] ?? null;
    const price = q?.odds ?? odds[key];
    const am = q?.american ?? odds[`${key}American` as const];
    setQuote(s, price, am, q?.provider ?? odds.provider, q?.noVigProb ?? fair123[i], books, q?.noVigProb ?? fair123[i], q?.original ?? null);
    s.openingOdds = odds.opening?.[key] ?? null;
    s.closingOdds = odds.closing?.[key] ?? null;
    if (s.implied !== null && open123[i] !== null) s.movementDelta = s.implied - (open123[i] as number);
  });
  // Totals
  if (odds.totalLine !== null && odds.overOdds && odds.underOdds) {
    const pair = TOTAL_KEY_FROM_LINE[String(odds.totalLine)];
    if (pair) {
      const fairT = powerNoVig([odds.overOdds, odds.underOdds]);
      const openT = odds.opening ? powerNoVig([odds.opening.overOdds, odds.opening.underOdds]) : [null, null];
      const o = sels.find((x) => x.key === pair.over);
      const u = sels.find((x) => x.key === pair.under);
      const qo = best?.overOdds ?? null;
      const qu = best?.underOdds ?? null;
      if (o) {
        setQuote(o, qo?.odds ?? odds.overOdds, qo?.american ?? odds.overAmerican, qo?.provider ?? odds.provider, qo?.noVigProb ?? fairT[0], books, qo?.noVigProb ?? fairT[0], qo?.original ?? null);
        o.openingOdds = odds.opening?.overOdds ?? null;
        o.closingOdds = odds.closing?.overOdds ?? null;
        if (o.implied !== null && openT[0] !== null) o.movementDelta = o.implied - (openT[0] as number);
      }
      if (u) {
        setQuote(u, qu?.odds ?? odds.underOdds, qu?.american ?? odds.underAmerican, qu?.provider ?? odds.provider, qu?.noVigProb ?? fairT[1], books, qu?.noVigProb ?? fairT[1], qu?.original ?? null);
        u.openingOdds = odds.opening?.underOdds ?? null;
        u.closingOdds = odds.closing?.underOdds ?? null;
        if (u.implied !== null && openT[1] !== null) u.movementDelta = u.implied - (openT[1] as number);
      }
    }
  }
  // Spreads
  if (odds.spreadHomeLine !== null && odds.spreadHomeOdds && odds.spreadAwayOdds) {
    const hl = odds.spreadHomeLine;
    const hk = `hcap_home_${hl > 0 ? "+" : ""}${hl}`;
    const ak = `hcap_away_${-hl > 0 ? "+" : ""}${-hl}`;
    const h = sels.find((x) => x.key === hk);
    const a = sels.find((x) => x.key === ak);
    const fairS = powerNoVig([odds.spreadHomeOdds, odds.spreadAwayOdds]);
    const qh = best?.spreadHomeOdds ?? null;
    const qa = best?.spreadAwayOdds ?? null;
    const fairH = qh?.noVigProb ?? fairS[0];
    const fairA = qa?.noVigProb ?? fairS[1];
    if (h) setQuote(h, qh?.odds ?? odds.spreadHomeOdds, qh?.american ?? odds.spreadHomeAmerican, qh?.provider ?? odds.provider, fairH, books, fairH, qh?.original ?? null);
    if (a) setQuote(a, qa?.odds ?? odds.spreadAwayOdds, qa?.american ?? odds.spreadAwayAmerican, qa?.provider ?? odds.provider, fairA, books, fairA, qa?.original ?? null);
    if (h && fairH !== null) { h.implied = fairH; h.edge = h.calibratedProb - h.implied; h.ev = h.odds !== null ? h.calibratedProb * h.odds - 1 : null; }
    if (a && fairA !== null) { a.implied = fairA; a.edge = a.calibratedProb - a.implied; a.ev = a.odds !== null ? a.calibratedProb * a.odds - 1 : null; }
  }
  const quotedAt = odds.quotedAt ?? new Date().toISOString();
  for (const s of sels) if (s.marketVerified) s.providerTimestamp = quotedAt;
}

function fallbackTeam(name: string, short: string, abbr: string): TeamLite {
  return {
    key: name, name, short, abbr, elo: 1500, att: 0, def: 0,
    season: { gp: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, ppg: 0 },
    form: [], rates: { over25: 0, btts: 0, scored2: 0, conceded2: 0 }, missing: true, ratingSource: "fallback",
  };
}

export function normalizeTeamName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(fc|cf|sc|ac|afc|cd|sv|sk|fk|nk|if|bk|club)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

type FootballTeamIndex = { byId: Map<string, any>; byName: Map<string, any> };
const teamIndexCache = new WeakMap<object, FootballTeamIndex>();

function footballTeamIndex(data: any): FootballTeamIndex {
  const cached = teamIndexCache.get(data);
  if (cached) return cached;
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  const addName = (name: string | null | undefined, team: any) => {
    if (!name || !team) return;
    const norm = normalizeTeamName(name);
    if (norm && !byName.has(norm)) byName.set(norm, team);
  };
  for (const [fullKey, team] of Object.entries<any>(data.teams ?? {})) {
    if (team?.id != null) byId.set(String(team.id), team);
    const key = fullKey.split(":").slice(1).join(":");
    if (key) addName(key, team);
    addName(team?.name, team);
    addName(team?.short, team);
    addName(team?.abbr, team);
  }
  for (const [league, map] of Object.entries<any>(data.espnMaps ?? {})) {
    for (const [espnName, key] of Object.entries<any>(map?.espnToKey ?? {})) {
      const team = data.teams?.[`${league}:${key}`];
      if (team) addName(espnName, team);
    }
  }
  const index = { byId, byName };
  teamIndexCache.set(data, index);
  return index;
}

/** Resolve a team across every modeled league by ESPN id/name before using the fallback rating. */
export function resolveFootballTeam(
  data: any,
  leagueEspn: string,
  espnTeam: any,
  name: string,
  short: string,
  abbr: string,
): TeamLite {
  const leagueMap = data.espnMaps?.[leagueEspn]?.espnToKey;
  const directKey = leagueMap?.[name];
  if (directKey) {
    const direct = data.teams?.[`${leagueEspn}:${directKey}`];
    if (direct) return { ...direct, name, short, abbr, key: directKey, ratingSource: "league" };
  }
  const index = footballTeamIndex(data);
  const idHit = espnTeam?.id != null ? index.byId.get(String(espnTeam.id)) : null;
  const hit = idHit ?? [name, short, espnTeam?.displayName, espnTeam?.shortDisplayName, espnTeam?.name, abbr]
    .map((candidate) => (candidate ? index.byName.get(normalizeTeamName(String(candidate))) : null))
    .find(Boolean);
  if (hit) return { ...hit, name, short, abbr, ratingSource: "shared" };
  return fallbackTeam(name, short, abbr);
}

function mergeFootballProfiles(profiles: any[]): any {
  const mergeOne = (target: any, source: any) => {
    if (!source) return;
    target.n = (target.n ?? 0) + (source.n ?? 0);
    target.totals = target.totals ?? {};
    for (const [k, v] of Object.entries<number>(source.totals ?? {})) {
      target.totals[k] = (target.totals[k] ?? 0) + (v ?? 0);
    }
    target.seasons = target.seasons ?? {};
    for (const [season, s] of Object.entries<any>(source.seasons ?? {})) {
      const out = target.seasons[season] ?? (target.seasons[season] = { n: 0, counts: {} });
      out.n = (out.n ?? 0) + (s?.n ?? 0);
      out.counts = out.counts ?? {};
      for (const [k, v] of Object.entries<number>(s?.counts ?? {})) {
        out.counts[k] = (out.counts[k] ?? 0) + (v ?? 0);
      }
    }
  };
  const out: any = { all: { n: 0, totals: {}, seasons: {} }, buckets: {} };
  for (const profile of profiles) {
    if (!profile) continue;
    mergeOne(out.all, profile.all);
    for (const [bucket, b] of Object.entries<any>(profile.buckets ?? {})) {
      const target = out.buckets[bucket] ?? (out.buckets[bucket] = { n: 0, totals: {}, seasons: {} });
      mergeOne(target, b);
    }
  }
  return out;
}

const COUNTRY_LEAGUE_ESPN: Record<string, string> = {
  england: "eng.1", spain: "esp.1", italy: "ita.1", germany: "ger.1",
  france: "fra.1", netherlands: "ned.1", portugal: "por.1",
};

type CompetitionModel = { model: any; profiles: any; modelSource: string; baseLeague: string };

export function resolveCompetitionModel(data: any, competition: any): CompetitionModel | null {
  const models = data.models ?? {};
  const profiles = data.profiles ?? {};
  const espn = String(competition?.espn ?? competition?.id ?? "");
  if (models[espn] && profiles[espn]) {
    return { model: models[espn], profiles: profiles[espn], modelSource: "competition", baseLeague: espn };
  }
  const country = String(competition?.country ?? "").toLowerCase();
  const mapped = COUNTRY_LEAGUE_ESPN[country];
  if (mapped && models[mapped] && profiles[mapped]) {
    return { model: models[mapped], profiles: profiles[mapped], modelSource: "domestic-league", baseLeague: mapped };
  }
  const keys = Object.keys(models).filter((k) => profiles[k]);
  if (keys.length === 0) return null;
  const pooledModel = {
    mu: keys.reduce((sum, k) => sum + (models[k]?.mu ?? 0), 0) / keys.length,
    homeAdv: keys.reduce((sum, k) => sum + (models[k]?.homeAdv ?? 0), 0) / keys.length,
    rho: keys.reduce((sum, k) => sum + (models[k]?.rho ?? 0), 0) / keys.length,
  };
  return {
    model: pooledModel,
    profiles: mergeFootballProfiles(keys.map((k) => profiles[k])),
    modelSource: "shared-league-average",
    baseLeague: "pooled",
  };
}

export function competitionEventContext(competition: any, comp: any): {
  neutralSite: boolean; knockout: boolean; leg: number | null; tieNote: string | null;
} {
  const noteText = (comp?.notes ?? [])
    .map((n: any) => [n?.headline, n?.text].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" · ");
  const statusText = String(comp?.status?.type?.detail ?? comp?.status?.type?.description ?? "");
  const leg = typeof comp?.leg?.value === "number" ? comp.leg.value
    : typeof comp?.leg === "number" ? comp.leg : null;
  const notesSayNeutral = /neutral\s+venue/i.test(noteText);
  const majorNeutralTournament = competition?.kind === "international" && /^(fifa\.world|uefa\.euro|conmebol\.america)$/.test(String(competition?.espn ?? ""));
  const knownDomesticCountry = Boolean(COUNTRY_LEAGUE_ESPN[String(competition?.country ?? "").toLowerCase()]);
  const venueCountry = normalizeTeamName(String(comp?.venue?.address?.country ?? ""));
  const competitionCountry = normalizeTeamName(String(competition?.country ?? ""));
  const venueOutsideCountry = knownDomesticCountry && Boolean(venueCountry) && Boolean(competitionCountry)
    && !venueCountry.includes(competitionCountry) && !competitionCountry.includes(venueCountry);
  const neutralSite = comp?.neutralSite === true || comp?.venue?.neutralSite === true || notesSayNeutral || majorNeutralTournament || venueOutsideCountry;
  const knockout = Boolean(
    comp?.playoff || leg != null || /aggregate|\b(?:1st|2nd|first|second)\s+leg\b|extra\s+time|penalt|shootout|knockout|round\s+of|quarter[- ]?final|semi[- ]?final/i.test(`${noteText} ${statusText}`)
    || (competition?.kind === "cup" && !/group/i.test(noteText)),
  );
  const tieNote = [leg != null ? (leg === 1 ? "1st leg" : leg === 2 ? "2nd leg" : `leg ${leg}`) : null, noteText || null]
    .filter(Boolean)
    .join(" — ") || null;
  return { neutralSite, knockout, leg, tieNote };
}

/** Correlated football outcomes priced separately by bookmakers, from the model's own score matrix. */
export function footballFixtureCorrelations(lh: number, la: number) {
  return footballCorrelatedPairs(lh, la);
}

/** Edge signal when a model edge combines with quote freshness and line movement. */
export function footballStaleLineFlags(args: { quoteAgeMin: number | null; availabilityAdjusted: boolean; modelEdge: number | null; movementDelta: number | null }) {
  return staleLineSignal({ quoteAgeMin: args.quoteAgeMin, gapApplied: args.availabilityAdjusted, modelEdge: args.modelEdge, movementDelta: args.movementDelta });
}

export function pickScore(s: Selection): number {
  const histRate = s.hist?.rate ?? 0.5;
  const cons = s.hist?.consistency ?? 50;
  const edgeBoost = s.edge !== null ? clamp(s.edge * 2, -0.06, 0.08) : 0;
  return (s.prob * 0.6 + histRate * 0.25 + (cons / 100) * 0.15 + edgeBoost) * softnessWeight(s.key);
}

export function footballAvailabilityImpact(intel: TeamIntel): { attackDrop: number; defenseDrop: number } {
  let attack = 0;
  let defense = 0;
  for (const inj of intel.injuries) {
    const w = availabilityWeight(inj.status);
    const pos = inj.pos.toUpperCase();
    const isGk = pos === "G" || pos === "GK" || pos.includes("GOAL");
    const isDef = !isGk && (pos === "D" || pos === "DF" || pos === "DEF" || pos === "CB" || pos === "LB" || pos === "RB");
    const isMid = pos === "M" || pos === "MF" || pos === "MID" || pos === "CM" || pos === "AM" || pos === "DM";
    const isFwd = pos === "F" || pos === "FW" || pos === "ST" || pos === "CF" || pos === "W" || pos === "LW" || pos === "RW";
    if (isFwd) attack += 0.025 * w;
    else if (isMid) attack += 0.012 * w;
    else if (isDef) { defense += 0.015 * w; attack += 0.003 * w; }
    else if (isGk) defense += 0.03 * w;
  }
  return { attackDrop: Math.min(0.15, attack), defenseDrop: Math.min(0.12, defense) };
}

export function restPenalty(intel: TeamIntel): number {
  let drop = 0;
  if (intel.restDays !== null) {
    if (intel.restDays === 0) drop += 0.035;
    else if (intel.restDays <= 2) drop += 0.02;
    else if (intel.restDays === 3) drop += 0.01;
  }
  if (intel.congestion === "very_busy") drop += 0.02;
  else if (intel.congestion === "busy") drop += 0.01;
  return Math.min(0.05, drop);
}

export function buildFixture(args: {
  id: string; league: string; leagueName: string; leagueShort: string; kickoff: string; status: string; statusState: string;
  venue?: string | null; home: TeamLite; away: TeamLite; model: any; profiles: any; odds: ParsedOdds | null; live: boolean;
  intel?: MatchIntel; settings?: ModelSettings;
  neutralSite?: boolean; knockout?: boolean; leg?: number | null; tieNote?: string | null;
  modelSource?: string; evidenceQuality?: "high" | "medium" | "low";
  nowMs?: number;
}): Fixture {
  const settings = args.settings ?? DEFAULT_SETTINGS;
  const nowMs = args.nowMs ?? Date.now();
  const { home, away, model, profiles } = args;
  const intel = args.intel ?? emptyMatchIntel(home.abbr, away.abbr);
  const homeImp = footballAvailabilityImpact(intel.home);
  const awayImp = footballAvailabilityImpact(intel.away);
  const homeRest = restPenalty(intel.home);
  const awayRest = restPenalty(intel.away);
  const neutralSite = Boolean(args.neutralSite);
  const rawLh = Math.exp(model.mu + (neutralSite ? 0 : model.homeAdv) + home.att + away.def);
  const rawLa = Math.exp(model.mu + away.att + home.def);
  const lh = Math.max(0.2, rawLh * (1 - Math.min(0.18, homeImp.attackDrop + homeRest)) * (1 + awayImp.defenseDrop));
  const la = Math.max(0.2, rawLa * (1 - Math.min(0.18, awayImp.attackDrop + awayRest)) * (1 + homeImp.defenseDrop));
  const eloDiff = home.elo + (neutralSite ? 0 : 55) - away.elo;
  const evidenceQuality = args.evidenceQuality ?? (home.missing && away.missing ? "low" : home.missing || away.missing ? "medium" : "high");
  const bucket = eloBucket(eloDiff);
  const allProf = profiles?.all;
  const bucketProf = profiles?.buckets?.[bucket] ?? profiles?.all;

  const { sels: raw, home: ph, draw: pd, away: pa } = rawMarkets(lh, la, model.rho ?? 0);
  const sels: Selection[] = raw.map((s) => {
    const hist = histFromProfile(bucketProf, s.key);
    const calibratedProb = calibrateFootball(s.prob, s.key, settings, `football:${s.group}`);
    return {
      ...s, hist, verdict: footballVerdict(calibratedProb, hist, settings.football),
      odds: null, american: null, implied: null, edge: null, ev: null,
      calibratedProb, bestOdds: null, bestAmerican: null, bestProvider: null, bestOriginal: null, bestNoVigProb: null, bookCount: 0,
      openingOdds: null, closingOdds: null, movementDelta: null,
    };
  });
  attachOdds(sels, args.odds);
  for (const s of sels) {
    const seg = segmentSettings(settings, `football:${s.group}`);
    if (seg?.greenProb != null || seg?.leanProb != null) {
      const rules: FootballRuleSettings = {
        ...settings.football,
        greenProb: seg?.greenProb ?? settings.football.greenProb,
        leanProb: seg?.leanProb ?? settings.football.leanProb,
      };
      s.verdict = footballVerdict(s.calibratedProb, s.hist, rules);
    }
  }

  // Only selections with a verified bookmaker quote can be recommended; model-only lines stay in the analysis tables.
  for (const s of sels) {
    s.verdict = requireFreshPriceForGreen(s.verdict, {
      odds: s.odds,
      verified: s.marketVerified === true,
      quotedAt: s.providerTimestamp ?? null,
      nowMs,
    });
  }
  // Total goals runs well below every other football market; keep it in the analysis tables, not as a pick.
  for (const s of sels) {
    if (s.group === "Total goals" && (s.verdict === "green" || s.verdict === "lean")) s.verdict = "neutral";
  }
  const pickPool = sels.filter((s) => s.group !== "Correct score" && s.group !== "Half-time / Full-time" && s.odds !== null && s.marketVerified === true);
  const greens = pickPool
    .filter((s) => s.verdict === "green")
    .sort((a, b) => (b.edge ?? -Infinity) - (a.edge ?? -Infinity) || pickScore(b) - pickScore(a));
  const topPicks = greens.slice(0, 4);
  const avoid = sels
    .filter((s) => ["Correct score", "Winning margin", "Half-time / Full-time"].includes(s.group))
    .sort((a, b) => a.prob - b.prob)
    .slice(0, 4);
  const bestEdge = sels
    .filter((s) => s.edge !== null && s.group !== "Correct score" && s.group !== "Half-time / Full-time")
    .sort((a, b) => (b.edge ?? 0) * Math.min(1, b.prob * 1.5) - (a.edge ?? 0) * Math.min(1, a.prob * 1.5))[0] ?? null;
  const marketGap = bestEdge && (bestEdge.edge ?? 0) >= 0.04 && bestEdge.prob >= 0.4
    && hasFreshRealPrice({ odds: bestEdge.odds, verified: bestEdge.marketVerified === true, quotedAt: bestEdge.providerTimestamp ?? null, nowMs })
    ? bestEdge : null;

  const leagueOverall = allProf;
  const dots: string[] = [];
  const top = topPicks[0];
  const bucketShort = BUCKET_SHORT[bucket] ?? "similar matchups";
  dots.push(`Our predicted score: ${home.short} ${lh.toFixed(2)} – ${la.toFixed(2)} ${away.short}. This comes from how well each team attacks and defends, with recent games counting more.`);
  dots.push(`Team strength: ${home.short} ${home.elo.toFixed(0)}${home.missing ? " (fallback)" : ""} vs ${away.short} ${away.elo.toFixed(0)}${away.missing ? " (fallback)" : ""} — a ${Math.abs(eloDiff).toFixed(0)}-point gap ${neutralSite ? "at a neutral venue" : "after home advantage"} (${bucketShort}).`);
  if (neutralSite) dots.push("Neutral venue: home advantage is removed for both teams because this match is not at either team's usual home ground.");
  if (home.missing || away.missing) {
    const fallbackNames = [home.missing ? home.short : null, away.missing ? away.short : null].filter(Boolean).join(" and ");
    dots.push(`Rating evidence: ${fallbackNames} ${home.missing && away.missing ? "have" : "has"} no stored match history, so ${home.missing && away.missing ? "they use" : "it uses"} the explicit fallback rating (Elo 1500, average attack and defence).`);
  } else {
    const over25Home = home.rates.over25, over25Away = away.rates.over25;
    dots.push(`Recent form: ${home.short} had 3+ goals in ${pct(over25Home)} of their last 10 and scored 2+ in ${pct(home.rates.scored2)}; ${away.short} had 3+ goals in ${pct(over25Away)} and scored 2+ in ${pct(away.rates.scored2)}.`);
  }
  if (top) {
    if (top.hist) {
      const seasonStr = top.hist.seasons.map((s) => `${s.season.replace("20", "'")}: ${pct(s.rate)}`).join(" · ");
      dots.push(`Past results: "${top.label}" happened ${pct(top.hist.rate)} of the time in ${bucketShort} over 3 seasons (${top.hist.n} matches; ${seasonStr}).`);
    }
    if (top.odds && top.implied !== null) {
      dots.push(`Odds check: our chance is ${pct(top.prob)} vs ${pct(top.implied)} implied by the ${args.odds?.provider ?? "market"} odds → we are ${top.edge !== null && top.edge >= 0 ? "+" : ""}${((top.edge ?? 0) * 100).toFixed(1)} points ${(top.edge ?? 0) >= 0 ? "above" : "below"} the odds (a difference of opinion, not a proven advantage; the odds are usually a bit sharper on match results).`);
    } else {
      dots.push("No odds are listed for this pick right now — this call is based on our model and 3-season history only.");
    }
  }
  if (leagueOverall?.n) {
    const lgKey = ["over25", "btts", "home"].includes(top?.key ?? "") ? top?.key : "over25";
    const lgHist = lgKey ? histFromProfile(leagueOverall, lgKey) : null;
    if (lgHist) dots.push(`League average: across all ${leagueOverall.n} matches in this league over 3 seasons, a pick like this landed ${pct(lgHist.rate)} of the time.`);
  }
  dots.push(`Availability: ${home.short} — ${summarizeAvailability(intel.home)}; ${away.short} — ${summarizeAvailability(intel.away)}.`);
  const lineups = (t: TeamIntel, short: string) => t.lineupStatus === "confirmed" ? `${short} XI confirmed (${t.lineup.length})` : `${short} XI not announced yet`;
  dots.push(`Lineups: ${lineups(intel.home, home.short)}; ${lineups(intel.away, away.short)}.`);
  dots.push(`Rest and rotation: ${home.short} ${intel.home.restLabel.toLowerCase()}; ${away.short} ${intel.away.restLabel.toLowerCase()}.`);
  if (Math.abs(lh - rawLh) > 0.01 || Math.abs(la - rawLa) > 0.01) {
    dots.push(`Availability and rest adjustment: predicted goals changed from ${rawLh.toFixed(2)}–${rawLa.toFixed(2)} to ${lh.toFixed(2)}–${la.toFixed(2)}.`);
  }
  if (marketGap) {
    dots.push(`Us vs the odds: our adjusted model gives ${pct(marketGap.prob)} on "${marketGap.label}" while the odds (without the bookmaker's cut) imply ${pct(marketGap.implied)} — a ${((marketGap.edge ?? 0) * 100).toFixed(1)}-point disagreement. Past tests show these disagreements have not beaten the closing odds, so treat it as a difference of opinion, not an advantage.`);
  }

  const risks: string[] = [];
  if (top?.verdict === "trap") risks.push(`Our model is ${((top.prob - (top.hist?.rate ?? 0)) * 100).toFixed(0)} points more hopeful than the last 3 seasons — the odds may already account for that.`);
  if (top?.hist && top.hist.n < 90) risks.push(`Only ${top.hist.n} similar matches in this strength range — past results are thin, so trust the history less.`);
  if (!args.odds) risks.push("No odds are listed for this match, so we cannot compare our pick with the odds.");
  if (intel.home.lineupStatus !== "confirmed" || intel.away.lineupStatus !== "confirmed") risks.push("Confirmed lineups are not published yet for at least one side; team news can move the model closer to kickoff.");
  risks.push("Injury and rest adjustments are estimates based on ESPN's published flags and recent match dates, not a full lineup simulation.");
  if (home.missing || away.missing) {
    const missingNames = [home.missing ? home.short : null, away.missing ? away.short : null].filter(Boolean).join(" and ");
    risks.push(`Evidence quality: ${evidenceQuality} — ${missingNames} ${home.missing && away.missing ? "have" : "has"} no rating history in the dataset, so ${home.missing && away.missing ? "both use" : "one side uses"} the explicit fallback rating (Elo 1500, average attack and defence).`);
  } else if (args.evidenceQuality && args.evidenceQuality !== "high") {
    risks.push(`Evidence quality: ${args.evidenceQuality}.`);
  }
  if (neutralSite) risks.push("Neutral venue: home advantage is not included because ESPN or the competition format marks this match as neutral.");
  if (args.knockout || args.leg != null || args.tieNote) {
    const detail = args.tieNote ? ` (${args.tieNote})` : "";
    risks.push(`Knockout context${detail}: this forecast covers 90 minutes of this match only; aggregate score, extra time and penalties are not included.`);
  }
  risks.push("Football is low-scoring: a red card, penalty or early goal can flip a narrow probability more than the model's long-run rates suggest.");

  const ALTERNATE_LINE_PATTERN = /^(?:over|under)(?:15|25|35)$|^(?:home|away)_over(?:05|15|25)$|^hcap_|^ht_over/;
  const visibleMarkets = sels.filter((s) => !ALTERNATE_LINE_PATTERN.test(s.key) || s.odds !== null);

  return {
    id: args.id, league: args.league, leagueName: args.leagueName, leagueShort: args.leagueShort,
    kickoff: args.kickoff, status: args.status, statusState: args.statusState, venue: args.venue ?? null,
    home, away,
    headline: { home: ph, draw: pd, away: pa },
    lambdaHome: lh, lambdaAway: la, eloDiff, bucket,
    bucketLabel: BUCKET_LABELS[bucket] ?? bucket, bucketN: bucketProf?.n ?? 0,
    markets: visibleMarkets, topPicks, avoid, dots, risks, odds: args.odds, bestEdge, marketGap, intel, live: args.live,
    predictionSupported: true, evidenceQuality, neutralSite, knockout: Boolean(args.knockout), modelSource: args.modelSource, tieNote: args.tieNote ?? null,
    monteCarlo: simulateFootball(lh, la, model.rho ?? 0, 1200, hashSeed(`${args.id}|${home.short}|${away.short}`)),
  };
}

const soccerInjuryCache = new Map<string, { at: number; players: AvailabilityPlayer[] }>();

async function fetchSoccerTeamInjuries(
  league: string, teamId: string, force?: boolean, budget?: { remaining: number },
): Promise<AvailabilityPlayer[]> {
  const key = `${league}:${teamId}`;
  const hit = soccerInjuryCache.get(key);
  if (!force && hit && Date.now() - hit.at < 6 * 3600_000) return hit.players;
  const json = await espnJson(`${ESPN_BASE}/soccer/${league}/teams/${teamId}/roster`, force, budget).catch(() => null);
  if (!json) return [];
  const players = parseRosterInjuries(json);
  soccerInjuryCache.set(key, { at: Date.now(), players });
  return players;
}

export async function getFootballBoard(opts: { force?: boolean; league?: string; days?: number; now?: Date; settings?: ModelSettings; scoreboardBudget?: number; intelBudget?: number } = {}): Promise<FootballBoard> {
  const data = footballData();
  const settings = opts.settings ?? DEFAULT_SETTINGS;
  const days = opts.days ?? 5;
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const modelLeagues = (data.leagues as any[]).filter((l) => !opts.league || opts.league === "all" || l.espn === opts.league);
  const modelEspn = new Set((data.leagues as any[]).map((l) => String(l.espn)));
  const extraComps = fixtureCompetitions().filter(
    (c) => c.espn && !modelEspn.has(c.espn) && (!opts.league || opts.league === "all" || c.espn === opts.league || c.id === opts.league),
  );
  const leagues = modelLeagues;
  const fixtures: Fixture[] = [];
  const fetchedUrls: string[] = [];
  let anyOk = false;
  let usedProplineOdds = false;
  // Yesterday, today and tomorrow in IST cover every dashboard window (−24h … +24h).
  const dayOffsets = Array.from({ length: Math.min(days, 2) + 1 }, (_, i) => i - 1);
  const proplineByLeague = new Map<string, ProplineFixtureOdds[]>();
  const proplineSlugs = [...new Set(leagues.map((l) => String(l.espn)))].filter((slug) => proplineSoccerKey(slug));
  await Promise.resolve(mapLimit(proplineSlugs, 3, async (slug) => {
    const snap = await loadProplineSoccerOdds(slug, opts.force).catch(() => null);
    if (snap?.fixtures.length) proplineByLeague.set(slug, snap.fixtures);
  }));

  const snapshotTimes = await espnSnapshotTimes(`${ESPN_BASE}/soccer/%/scoreboard%`);
  const stalestSnapshot = (espn: string | null) => Math.min(
    ...dayOffsets.map((d) => snapshotTimes.get(`${ESPN_BASE}/soccer/${espn}/scoreboard?dates=${istDateString(d, now)}`) ?? 0),
  );
  const extraOrder = [...extraComps].sort((a, b) => stalestSnapshot(a.espn) - stalestSnapshot(b.espn));
  const scoreboardBudget: { remaining: number; skipped: Set<string> } = { remaining: opts.scoreboardBudget ?? SCOREBOARD_FETCH_BUDGET, skipped: new Set() };
  const intelBudget = { remaining: opts.intelBudget ?? INTEL_FETCH_BUDGET };

  const fetchExtraComps = () => Promise.resolve(mapLimit(extraOrder, 2, async (competition) => {
    const slug = competition.espn as string;
    const resolvedModel = resolveCompetitionModel(data, competition);
    const urls = dayOffsets.map((d) => `${ESPN_BASE}/soccer/${slug}/scoreboard?dates=${istDateString(d, now)}`);
    fetchedUrls.push(...urls);
    const slates = await mapLimit(urls, 2, (url) => espnJson(url, opts.force, scoreboardBudget).catch(() => null));
    const seen = new Set<string>();
    for (const json of slates) {
      if (!json) continue;
      anyOk = true;
      for (const ev of json.events ?? []) {
        if (seen.has(ev.id)) continue;
        seen.add(ev.id);
        const comp = ev.competitions?.[0];
        if (!comp) continue;
        const st = ev.status?.type ?? comp.status?.type ?? {};
        const state = String(st.state ?? "pre");
        const kickoffMs = Date.parse(ev.date ?? "");
        if (!Number.isFinite(kickoffMs)) continue;
        if (state === "post") {
          if (kickoffMs + FOOTBALL_DURATION_MS < nowMs - FINISHED_WINDOW_MS) continue;
          if (kickoffMs > nowMs + 5 * 60 * 1000) continue;
        } else if (state === "in") {
          if (kickoffMs < nowMs - 8 * 3600 * 1000) continue;
        } else if (kickoffMs <= nowMs || kickoffMs > nowMs + 2 * 24 * 3600 * 1000) {
          continue;
        }
        const { home, away } = parseCompetitors(comp);
        if (!home || !away) continue;
        const hName: string = home.team?.displayName ?? "Home";
        const aName: string = away.team?.displayName ?? "Away";
        const hShort = home.team?.shortDisplayName ?? hName;
        const aShort = away.team?.shortDisplayName ?? aName;
        const hAbbr = home.team?.abbreviation ?? "HOM";
        const aAbbr = away.team?.abbreviation ?? "AWY";
        const hLite = resolveFootballTeam(data, slug, home.team, hName, hShort, hAbbr);
        const aLite = resolveFootballTeam(data, slug, away.team, aName, aShort, aAbbr);
        const proplineMatch = matchProplineFixtureOdds(proplineByLeague.get(slug), hName, aName, ev.date ?? "");
        if (proplineMatch) usedProplineOdds = true;
        const odds = proplineMatch?.odds ?? parseEspnOdds(comp);
        const kickoff = ev.date ?? new Date().toISOString();
        const venue = comp.venue?.fullName ?? null;
        let fx: Fixture;
        if (resolvedModel) {
          const hId = home.team?.id ? String(home.team.id) : null;
          const aId = away.team?.id ? String(away.team.id) : null;
          let intel: MatchIntel;
          if (state === "pre") {
            const [summary, homeInjuries, awayInjuries] = await mapLimit(
              [
                () => espnJson(`${ESPN_BASE}/soccer/${slug}/summary?event=${ev.id}`, opts.force, intelBudget).catch(() => null),
                () => (hId ? fetchSoccerTeamInjuries(slug, hId, opts.force, intelBudget) : Promise.resolve([])),
                () => (aId ? fetchSoccerTeamInjuries(slug, aId, opts.force, intelBudget) : Promise.resolve([])),
              ],
              2,
              (task) => task(),
            );
            intel = buildSoccerIntel({
              summary,
              home: { abbr: hAbbr, teamId: hId },
              away: { abbr: aAbbr, teamId: aId },
              kickoff,
              homeDates: hLite.form.map((f) => f.date),
              awayDates: aLite.form.map((f) => f.date),
              homeInjuries,
              awayInjuries,
            });
          } else {
            intel = emptyMatchIntel(hLite.name, aLite.name);
          }
          const context = competitionEventContext(competition, comp);
          fx = buildFixture({
            id: String(ev.id), league: slug, leagueName: competition.name, leagueShort: competition.short,
            kickoff, status: String(st.detail ?? st.description ?? ""), statusState: state,
            venue, home: hLite, away: aLite,
            model: resolvedModel.model, profiles: resolvedModel.profiles, odds, live: state === "in", intel, settings,
            neutralSite: context.neutralSite, knockout: context.knockout, leg: context.leg, tieNote: context.tieNote,
            modelSource: resolvedModel.modelSource,
          });
        } else {
          fx = {
            id: String(ev.id), league: slug, leagueName: competition.name, leagueShort: competition.short,
            kickoff, status: String(st.detail ?? st.description ?? ""), statusState: state,
            venue, home: hLite, away: aLite,
            headline: { home: 0, draw: 0, away: 0 }, lambdaHome: 0, lambdaAway: 0, eloDiff: 0,
            bucket: "unrated", bucketLabel: "No shared prediction model available", bucketN: 0,
            markets: [], topPicks: [], avoid: [],
            dots: [`${competition.name}: fixture details only. No shared football prediction model is available, so no forecast or pick is shown.`],
            risks: [], odds, bestEdge: null, marketGap: null,
            intel: emptyMatchIntel(hLite.name, aLite.name), live: state === "in", predictionSupported: false,
          };
        }
        if (state === "in" || state === "post") {
          const hs = Number(home.score);
          const as = Number(away.score);
          if (Number.isFinite(hs) && Number.isFinite(as) && home.score !== undefined && away.score !== undefined) {
            fx.homeScore = hs;
            fx.awayScore = as;
            fx.status = state === "in" ? `LIVE ${hs}-${as}` : `FT ${hs}-${as}`;
          }
        }
        if (state === "post") {
          fx.completedAt = new Date(Math.min(nowMs, kickoffMs + FOOTBALL_DURATION_MS)).toISOString();
        }
        fixtures.push(fx);
      }
    }
  }));

  await Promise.resolve(mapLimit(leagues, 2, async (lg) => {
    const events: any[] = [];
    const seen = new Set<string>();
    // Start at yesterday's IST date so matches finishing inside the previous 24 hours are picked up.
    const urls = dayOffsets.map((d) => `${ESPN_BASE}/soccer/${lg.espn}/scoreboard?dates=${istDateString(d, now)}`);
    fetchedUrls.push(...urls);
    const slates = await mapLimit(urls, 2, (url) => espnJson(url, opts.force, scoreboardBudget).catch(() => null));
    for (const json of slates) {
      if (!json) continue;
      anyOk = true;
      for (const ev of json.events ?? []) {
        if (!seen.has(ev.id)) {
          seen.add(ev.id);
          events.push(ev);
        }
      }
    }
    const model = data.models?.[lg.espn];
    const profiles = data.profiles?.[lg.espn];
    for (const ev of events) {
      const comp = ev.competitions?.[0];
      if (!comp || !model) continue;
      const st = ev.status?.type ?? comp.status?.type ?? {};
      const state = String(st.state ?? "pre");
      const kickoffMs = Date.parse(ev.date ?? "");
      if (!Number.isFinite(kickoffMs)) continue;
      if (state === "post") {
        if (kickoffMs + FOOTBALL_DURATION_MS < nowMs - FINISHED_WINDOW_MS) continue;
        if (kickoffMs > nowMs + 5 * 60 * 1000) continue;
      } else if (state === "in") {
        if (kickoffMs < nowMs - 8 * 3600 * 1000) continue;
      } else if (kickoffMs <= nowMs || kickoffMs > nowMs + 2 * 24 * 3600 * 1000) {
        continue;
      }
      const { home, away } = parseCompetitors(comp);
      if (!home || !away) continue;
      const hName: string = home.team?.displayName ?? "Home";
      const aName: string = away.team?.displayName ?? "Away";
      const hShort = home.team?.shortDisplayName ?? hName;
      const aShort = away.team?.shortDisplayName ?? aName;
      const hAbbr = home.team?.abbreviation ?? "HOM";
      const aAbbr = away.team?.abbreviation ?? "AWY";
      const hLite = resolveFootballTeam(data, lg.espn, home.team, hName, hShort, hAbbr);
      const aLite = resolveFootballTeam(data, lg.espn, away.team, aName, aShort, aAbbr);
      const proplineMatch = matchProplineFixtureOdds(proplineByLeague.get(String(lg.espn)), hName, aName, ev.date ?? "");
      if (proplineMatch) usedProplineOdds = true;
      const odds = proplineMatch?.odds ?? parseEspnOdds(comp);
      const venue = comp.venue?.fullName ?? null;
      const kickoff = ev.date ?? new Date().toISOString();
      const hId = home.team?.id ? String(home.team.id) : null;
      const aId = away.team?.id ? String(away.team.id) : null;
      let intel;
      if (state === "pre") {
        const [summary, homeInjuries, awayInjuries] = await mapLimit(
          [
            () => espnJson(`${ESPN_BASE}/soccer/${lg.espn}/summary?event=${ev.id}`, opts.force, intelBudget).catch(() => null),
            () => (hId ? fetchSoccerTeamInjuries(lg.espn, hId, opts.force, intelBudget) : Promise.resolve([])),
            () => (aId ? fetchSoccerTeamInjuries(lg.espn, aId, opts.force, intelBudget) : Promise.resolve([])),
          ],
          2,
          (task) => task(),
        );
        intel = buildSoccerIntel({
          summary,
          home: { abbr: home.team?.abbreviation ?? hLite.abbr, teamId: hId },
          away: { abbr: away.team?.abbreviation ?? aLite.abbr, teamId: aId },
          kickoff,
          homeDates: hLite.form.map((f) => f.date),
          awayDates: aLite.form.map((f) => f.date),
          homeInjuries,
          awayInjuries,
        });
      } else {
        intel = emptyMatchIntel(hLite.name, aLite.name);
      }
      const fx = buildFixture({
        id: String(ev.id), league: lg.espn, leagueName: lg.name, leagueShort: lg.short,
        kickoff, status: String(st.detail ?? st.description ?? ""), statusState: state,
        venue, home: hLite, away: aLite, model, profiles, odds, live: state === "in", intel, settings,
      });
      if (state === "in" || state === "post") {
        const hs = Number(home.score);
        const as = Number(away.score);
        if (Number.isFinite(hs) && Number.isFinite(as) && home.score !== undefined && away.score !== undefined) {
          fx.homeScore = hs;
          fx.awayScore = as;
          fx.status = state === "in" ? `LIVE ${hs}-${as}` : `FT ${hs}-${as}`;
        }
      }
      if (state === "post") {
        fx.completedAt = new Date(Math.min(nowMs, kickoffMs + FOOTBALL_DURATION_MS)).toISOString();
      }
      fixtures.push(fx);
    }
  }));

  await fetchExtraComps();

  fixtures.sort((a, b) => +new Date(a.kickoff) - +new Date(b.kickoff));
  const refresh = summariseRefresh(fetchedUrls, now, undefined, scoreboardBudget.skipped);
  const leagueList = [
    ...(data.leagues as any[]).map((l) => ({
      espn: String(l.espn), name: l.name, short: l.short, country: l.country,
      predictionSupported: competitionByEspn(l.espn)?.predictionSupported ?? true,
    })),
    ...extraComps.map((c) => ({
      espn: c.espn as string, name: c.name, short: c.short, country: c.country, predictionSupported: c.predictionSupported,
    })),
  ];
  const board: FootballBoard = {
    fetchedAt: refresh.lastSuccessAt ?? now.toISOString(),
    ratingsThrough: data.ratingsThrough,
    leagues: leagueList,
    fixtures,
    live: anyOk,
    source: usedProplineOdds
      ? "ESPN live fixtures · PropLine soccer odds (DraftKings / FanDuel / BetMGM) · openfootball results · EPL closing-odds archive"
      : "ESPN live fixtures & DraftKings odds · openfootball results · EPL closing-odds archive",
    refresh,
  };
  const { archiveFootballBoard } = await import("./day-archive");
  await archiveFootballBoard(board).catch(() => {});
  return board;
}
