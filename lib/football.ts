import { footballData } from "./data";
import { ESPN_BASE, espnJson, istDateString, parseCompetitors, parseEspnOdds, type ParsedOdds } from "./espn";
import { FINISHED_WINDOW_MS, FOOTBALL_DURATION_MS } from "./tab-window";
import {
  availabilityWeight, buildSoccerIntel, emptyMatchIntel, parseRosterInjuries, summarizeAvailability,
  type AvailabilityPlayer, type MatchIntel, type TeamIntel,
} from "./intel";
import { clamp, poissonPmf } from "./math";
import { pct, type Verdict } from "./format";
import { powerNoVig } from "./odds";
import {
  DEFAULT_FOOTBALL_RULES, DEFAULT_SETTINGS, blendMarket, calibrateFootball, segmentSettings,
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
  /** Probability used for decisions: market no-vig anchor when a price exists, otherwise validated calibration. */
  calibratedProb: number;
  bestOdds: number | null;
  bestAmerican: string | null;
  bestProvider: string | null;
  bookCount: number;
  openingOdds: number | null;
  closingOdds: number | null;
  movementDelta: number | null;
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
}

export interface FootballBoard {
  fetchedAt: string;
  ratingsThrough: string;
  leagues: { espn: string; name: string; short: string; country: string }[];
  fixtures: Fixture[];
  live: boolean;
  source: string;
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

function scoreMatrix(lh: number, la: number, rho: number, maxG = 8): number[][] {
  const mat: number[][] = [];
  let sum = 0;
  for (let i = 0; i <= maxG; i++) {
    mat.push([]);
    for (let j = 0; j <= maxG; j++) {
      let p = poissonPmf(i, lh) * poissonPmf(j, la);
      if (i === 0 && j === 0) p *= Math.max(0, 1 - lh * la * rho);
      else if (i === 0 && j === 1) p *= Math.max(0, 1 + lh * rho);
      else if (i === 1 && j === 0) p *= Math.max(0, 1 + la * rho);
      else if (i === 1 && j === 1) p *= Math.max(0, 1 - rho);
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
    const p1 = poissonPmf(i, lh1) * poissonPmf(j, la1);
    if (i + j >= 1) htO05 += p1;
    if (i + j >= 2) htO15 += p1;
    const htr = i > j ? "H" : i === j ? "D" : "A";
    if (htr === "H") htHome += p1; else if (htr === "D") htDraw += p1; else htAway += p1;
    for (let k = 0; k <= 6; k++) for (let l = 0; l <= 6; l++) {
      const p2 = poissonPmf(k, lh2) * poissonPmf(l, la2);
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

const MARKET_ANCHOR_KEYS = new Set(["home", "draw", "away", "over25", "under25"]);

/** Calibration when no market price exists, fitted walk-forward on 2023-24/2024-25 and checked on 2025-26. */
export function calibratedFootballProb(key: string, rawProb: number, settings: ModelSettings = DEFAULT_SETTINGS): number {
  return calibrateFootball(rawProb, key, settings);
}

function setQuote(s: Selection, price: number | null, american: string | null, provider: string | null, fairProb: number | null, bookCount: number) {
  if (price === null || !Number.isFinite(price) || price <= 1) return;
  s.odds = price;
  s.bestOdds = price;
  s.american = american;
  s.bestAmerican = american;
  s.bestProvider = provider;
  s.bookCount = bookCount;
  if (fairProb !== null && MARKET_ANCHOR_KEYS.has(s.key)) {
    s.calibratedProb = fairProb;
    s.implied = fairProb;
    s.edge = s.calibratedProb - fairProb;
    s.ev = s.calibratedProb * price - 1;
  } else {
    s.implied = 1 / price;
    s.edge = s.calibratedProb - s.implied;
    s.ev = s.calibratedProb * price - 1;
  }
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
    setQuote(s, price, am, q?.provider ?? odds.provider, fair123[i], books);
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
        setQuote(o, qo?.odds ?? odds.overOdds, qo?.american ?? odds.overAmerican, qo?.provider ?? odds.provider, fairT[0], books);
        o.openingOdds = odds.opening?.overOdds ?? null;
        o.closingOdds = odds.closing?.overOdds ?? null;
        if (o.implied !== null && openT[0] !== null) o.movementDelta = o.implied - (openT[0] as number);
      }
      if (u) {
        setQuote(u, qu?.odds ?? odds.underOdds, qu?.american ?? odds.underAmerican, qu?.provider ?? odds.provider, fairT[1], books);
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
    if (h) setQuote(h, qh?.odds ?? odds.spreadHomeOdds, qh?.american ?? odds.spreadHomeAmerican, qh?.provider ?? odds.provider, null, books);
    if (a) setQuote(a, qa?.odds ?? odds.spreadAwayOdds, qa?.american ?? odds.spreadAwayAmerican, qa?.provider ?? odds.provider, null, books);
    if (h && fairS[0] !== null) { h.implied = fairS[0]; h.edge = h.calibratedProb - h.implied; h.ev = h.odds !== null ? h.calibratedProb * h.odds - 1 : null; }
    if (a && fairS[1] !== null) { a.implied = fairS[1]; a.edge = a.calibratedProb - a.implied; a.ev = a.odds !== null ? a.calibratedProb * a.odds - 1 : null; }
  }
}

function fallbackTeam(name: string, short: string, abbr: string): TeamLite {
  return {
    key: name, name, short, abbr, elo: 1500, att: 0, def: 0,
    season: { gp: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, ppg: 0 },
    form: [], rates: { over25: 0, btts: 0, scored2: 0, conceded2: 0 }, missing: true,
  };
}

export function pickScore(s: Selection): number {
  const histRate = s.hist?.rate ?? 0.5;
  const cons = s.hist?.consistency ?? 50;
  const edgeBoost = s.edge !== null ? clamp(s.edge * 2, -0.06, 0.08) : 0;
  return s.prob * 0.6 + histRate * 0.25 + (cons / 100) * 0.15 + edgeBoost;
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
    if (intel.restDays <= 2) drop += 0.02;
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
}): Fixture {
  const settings = args.settings ?? DEFAULT_SETTINGS;
  const { home, away, model, profiles } = args;
  const intel = args.intel ?? emptyMatchIntel(home.abbr, away.abbr);
  const homeImp = footballAvailabilityImpact(intel.home);
  const awayImp = footballAvailabilityImpact(intel.away);
  const homeRest = restPenalty(intel.home);
  const awayRest = restPenalty(intel.away);
  const rawLh = Math.exp(model.mu + model.homeAdv + home.att + away.def);
  const rawLa = Math.exp(model.mu + away.att + home.def);
  const lh = Math.max(0.2, rawLh * (1 - Math.min(0.18, homeImp.attackDrop + homeRest)) * (1 + awayImp.defenseDrop));
  const la = Math.max(0.2, rawLa * (1 - Math.min(0.18, awayImp.attackDrop + awayRest)) * (1 + homeImp.defenseDrop));
  const eloDiff = home.elo + 55 - away.elo;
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
      calibratedProb, bestOdds: null, bestAmerican: null, bestProvider: null, bookCount: 0,
      openingOdds: null, closingOdds: null, movementDelta: null,
    };
  });
  attachOdds(sels, args.odds);
  for (const s of sels) {
    const seg = segmentSettings(settings, `football:${s.group}`);
    if (seg?.marketWeight != null && s.implied != null && !MARKET_ANCHOR_KEYS.has(s.key)) {
      s.calibratedProb = blendMarket(s.calibratedProb, s.implied, seg.marketWeight);
      if (s.odds !== null) {
        s.edge = s.calibratedProb - s.implied;
        s.ev = s.calibratedProb * s.odds - 1;
      }
    }
    if (seg?.greenProb != null || seg?.leanProb != null) {
      const rules: FootballRuleSettings = {
        ...settings.football,
        greenProb: seg?.greenProb ?? settings.football.greenProb,
        leanProb: seg?.leanProb ?? settings.football.leanProb,
      };
      s.verdict = footballVerdict(s.calibratedProb, s.hist, rules);
    }
  }

  const pickPool = sels.filter((s) => s.group !== "Correct score" && s.group !== "Half-time / Full-time");
  const greens = pickPool.filter((s) => s.verdict === "green").sort((a, b) => pickScore(b) - pickScore(a));
  const leans = pickPool.filter((s) => s.verdict === "lean").sort((a, b) => pickScore(b) - pickScore(a));
  const topPicks = [...greens, ...leans].slice(0, 4);
  if (topPicks.length === 0) topPicks.push(...pickPool.sort((a, b) => pickScore(b) - pickScore(a)).slice(0, 2));
  const avoid = sels
    .filter((s) => ["Correct score", "Winning margin", "Half-time / Full-time"].includes(s.group))
    .sort((a, b) => a.prob - b.prob)
    .slice(0, 4);
  const bestEdge = sels
    .filter((s) => s.edge !== null && s.group !== "Correct score" && s.group !== "Half-time / Full-time")
    .sort((a, b) => (b.edge ?? 0) * Math.min(1, b.prob * 1.5) - (a.edge ?? 0) * Math.min(1, a.prob * 1.5))[0] ?? null;
  const marketGap = bestEdge && (bestEdge.edge ?? 0) >= 0.04 && bestEdge.prob >= 0.4 ? bestEdge : null;

  const leagueOverall = allProf;
  const dots: string[] = [];
  const top = topPicks[0];
  const bucketShort = BUCKET_SHORT[bucket] ?? "similar matchups";
  dots.push(`Model scoreline: ${home.short} ${lh.toFixed(2)} – ${la.toFixed(2)} ${away.short} expected goals, built from attack/defence ratings weighted to recent form.`);
  dots.push(`Elo: ${home.short} ${home.elo.toFixed(0)} vs ${away.short} ${away.elo.toFixed(0)} — a ${Math.abs(eloDiff).toFixed(0)}-point gap after home advantage (${bucketShort}).`);
  if (top) {
    if (top.hist) {
      const seasonStr = top.hist.seasons.map((s) => `${s.season.replace("20", "'")}: ${pct(s.rate)}`).join(" · ");
      dots.push(`History check: "${top.label}" landed ${pct(top.hist.rate)} of the time in ${bucketShort} over 3 seasons (${top.hist.n} matches; ${seasonStr}).`);
    }
    const over25Home = home.rates.over25, over25Away = away.rates.over25;
    dots.push(`Form: ${home.short} went Over 2.5 in ${pct(over25Home)} of their last 10 and scored 2+ in ${pct(home.rates.scored2)}; ${away.short} went Over 2.5 in ${pct(over25Away)} and scored 2+ in ${pct(away.rates.scored2)}.`);
    if (top.odds && top.implied !== null) {
      dots.push(`Price check: model gives ${pct(top.prob)} vs ${args.odds?.provider ?? "market"}-implied ${pct(top.implied)} → the model sits ${top.edge !== null && top.edge >= 0 ? "+" : ""}${((top.edge ?? 0) * 100).toFixed(1)} points ${(top.edge ?? 0) >= 0 ? "above" : "below"} the market price (a difference of opinion, not a proven edge; the market has been sharper on 1X2).`);
    } else {
      dots.push("No live bookmaker price on this selection right now — this call is based on the model and 3-season history only, with no value check.");
    }
  }
  if (leagueOverall?.n) {
    const lgKey = ["over25", "btts", "home"].includes(top?.key ?? "") ? top?.key : "over25";
    const lgHist = lgKey ? histFromProfile(leagueOverall, lgKey) : null;
    if (lgHist) dots.push(`League baseline: across all ${leagueOverall.n} matches in this league over 3 seasons, the same archetype (${lgKey}) hit ${pct(lgHist.rate)} of the time.`);
  }
  dots.push(`Availability: ${home.short} — ${summarizeAvailability(intel.home)}; ${away.short} — ${summarizeAvailability(intel.away)}.`);
  const lineups = (t: TeamIntel, short: string) => t.lineupStatus === "confirmed" ? `${short} XI confirmed (${t.lineup.length})` : `${short} XI not announced yet`;
  dots.push(`Lineups: ${lineups(intel.home, home.short)}; ${lineups(intel.away, away.short)}.`);
  dots.push(`Rest & rotation: ${home.short} ${intel.home.restLabel.toLowerCase()}; ${away.short} ${intel.away.restLabel.toLowerCase()}.`);
  if (Math.abs(lh - rawLh) > 0.01 || Math.abs(la - rawLa) > 0.01) {
    dots.push(`Availability & rest adjustment: expected goals moved from ${rawLh.toFixed(2)}–${rawLa.toFixed(2)} to ${lh.toFixed(2)}–${la.toFixed(2)}.`);
  }
  if (marketGap) {
    dots.push(`Model vs market: our adjusted model gives ${pct(marketGap.prob)} on "${marketGap.label}" while the no-vig market price implies ${pct(marketGap.implied)} — a ${((marketGap.edge ?? 0) * 100).toFixed(1)}-point disagreement. Backtests show this disagreement has lost to closing prices, so treat it as a difference of opinion, not an edge.`);
  }

  const risks: string[] = [];
  if (top?.verdict === "trap") risks.push(`Model is ${((top.prob - (top.hist?.rate ?? 0)) * 100).toFixed(0)} points more optimistic than 3-season history — the market may be pricing that gap.`);
  if (top?.hist && top.hist.n < 90) risks.push(`Only ${top.hist.n} similar matches in the Elo band — history is thin, so lean more on the model.`);
  if (!args.odds) risks.push("No market price is attached to this fixture, so there is no odds/EV check and no live line to compare against.");
  if (intel.home.lineupStatus !== "confirmed" || intel.away.lineupStatus !== "confirmed") risks.push("Confirmed lineups are not published yet for at least one side; team news can move the model closer to kickoff.");
  risks.push("Injury and rest adjustments are estimates based on ESPN's published flags and recent match dates, not a full lineup simulation.");
  if (home.missing || away.missing) risks.push("One team has no rating history in the dataset (newly promoted or renamed) — ratings use league-average defaults.");
  risks.push("Football is low-scoring: a red card, penalty or early goal can flip a narrow probability more than the model's long-run rates suggest.");

  return {
    id: args.id, league: args.league, leagueName: args.leagueName, leagueShort: args.leagueShort,
    kickoff: args.kickoff, status: args.status, statusState: args.statusState, venue: args.venue ?? null,
    home, away,
    headline: { home: ph, draw: pd, away: pa },
    lambdaHome: lh, lambdaAway: la, eloDiff, bucket,
    bucketLabel: BUCKET_LABELS[bucket] ?? bucket, bucketN: bucketProf?.n ?? 0,
    markets: sels, topPicks, avoid, dots, risks, odds: args.odds, bestEdge, marketGap, intel, live: args.live,
  };
}

const soccerInjuryCache = new Map<string, { at: number; players: AvailabilityPlayer[] }>();

async function fetchSoccerTeamInjuries(league: string, teamId: string, force?: boolean): Promise<AvailabilityPlayer[]> {
  const key = `${league}:${teamId}`;
  const hit = soccerInjuryCache.get(key);
  if (!force && hit && Date.now() - hit.at < 6 * 3600_000) return hit.players;
  const json = await espnJson(`${ESPN_BASE}/soccer/${league}/teams/${teamId}/roster`, force).catch(() => null);
  if (!json) return [];
  const players = parseRosterInjuries(json);
  soccerInjuryCache.set(key, { at: Date.now(), players });
  return players;
}

export async function getFootballBoard(opts: { force?: boolean; league?: string; days?: number; now?: Date; settings?: ModelSettings } = {}): Promise<FootballBoard> {
  const data = footballData();
  const settings = opts.settings ?? DEFAULT_SETTINGS;
  const days = opts.days ?? 5;
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const leagues = (data.leagues as any[]).filter((l) => !opts.league || opts.league === "all" || l.espn === opts.league);
  const fixtures: Fixture[] = [];
  let anyOk = false;

  await Promise.all(leagues.map(async (lg) => {
    const events: any[] = [];
    const seen = new Set<string>();
    // Start at yesterday's IST date so matches finishing inside the previous 24 hours are picked up.
    const dayOffsets = Array.from({ length: days + 1 }, (_, i) => i - 1);
    const slates = await Promise.all(
      dayOffsets.map((d) =>
        espnJson(`${ESPN_BASE}/soccer/${lg.espn}/scoreboard?dates=${istDateString(d, now)}`, opts.force),
      ),
    );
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
    const maps = data.espnMaps?.[lg.espn] ?? { espnToKey: {}, openToKey: {} };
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
      const hKey: string | undefined = maps.espnToKey?.[hName];
      const aKey: string | undefined = maps.espnToKey?.[aName];
      const ht = hKey ? data.teams?.[`${lg.espn}:${hKey}`] : null;
      const at = aKey ? data.teams?.[`${lg.espn}:${aKey}`] : null;
      const hLite: TeamLite = ht ? { ...ht } : fallbackTeam(hName, home.team?.shortDisplayName ?? hName, home.team?.abbreviation ?? "HOM");
      const aLite: TeamLite = at ? { ...at } : fallbackTeam(aName, away.team?.shortDisplayName ?? aName, away.team?.abbreviation ?? "AWY");
      const odds = parseEspnOdds(comp);
      const venue = comp.venue?.fullName ?? null;
      const kickoff = ev.date ?? new Date().toISOString();
      const hId = home.team?.id ? String(home.team.id) : null;
      const aId = away.team?.id ? String(away.team.id) : null;
      let intel;
      if (state === "pre") {
        const [summary, homeInjuries, awayInjuries] = await Promise.all([
          espnJson(`${ESPN_BASE}/soccer/${lg.espn}/summary?event=${ev.id}`, opts.force).catch(() => null),
          hId ? fetchSoccerTeamInjuries(lg.espn, hId, opts.force) : Promise.resolve([]),
          aId ? fetchSoccerTeamInjuries(lg.espn, aId, opts.force) : Promise.resolve([]),
        ]);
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

  fixtures.sort((a, b) => +new Date(a.kickoff) - +new Date(b.kickoff));
  const board: FootballBoard = {
    fetchedAt: now.toISOString(),
    ratingsThrough: data.ratingsThrough,
    leagues: (data.leagues as any[]).map((l) => ({ espn: l.espn, name: l.name, short: l.short, country: l.country })),
    fixtures,
    live: anyOk,
    source: "ESPN live fixtures & DraftKings odds · openfootball results · EPL closing-odds archive",
  };
  const { archiveFootballBoard } = await import("./day-archive");
  await archiveFootballBoard(board).catch(() => {});
  return board;
}
