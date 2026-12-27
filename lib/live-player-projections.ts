import { clamp } from "./math";
import type { NormalizedMatch, PlayerBox } from "./live-data";
import type { PlayerMarket } from "./basketball";
import { LIVE_QUOTE_MAX_AGE_MS, playerNamesMatch, quoteAgeSec } from "./market-matching";
import { buildBuyTarget, marketPairNoVig } from "./value-gaps";

export type PropStat = "pts" | "reb" | "ast" | "pra";
export type ClosingStat = PropStat | "tpm";

export interface ClosingPropLine {
  line: number;
  overOdds?: number | null;
  underOdds?: number | null;
  bookmaker?: string | null;
  capturedAt?: string | null;
}

/** Keyed by normalized player name (and player id when known) -> stat -> real closing book line. */
export type ClosingLinesMap = Record<string, Partial<Record<ClosingStat, ClosingPropLine>>>;

export interface PropLine {
  line: number;
  over: number;
  under: number;
  /** live_book: real in-play quote; buy_target: no live line, watch these odds; skip: no clear gap. */
  source?: "bookmaker" | "model" | "live_book" | "buy_target" | "skip";
  decision?: "live_line" | "buy_target" | "skip";
  buyTarget?: string | null;
  live?: boolean;
  quoteAgeSec?: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  fairLine?: number;
  /** Probability edge vs the de-vigged/live price (only when a real live quote exists). */
  overEdge?: number | null;
  underEdge?: number | null;
  bookmaker?: string | null;
}

export interface StatRange {
  floor: number;
  ceiling: number;
}

export interface PlayerProjection {
  id: string;
  name: string;
  teamAbbr: string;
  side: "home" | "away";
  starter: boolean;
  position?: string;
  current: { min: number; pts: number; reb: number; ast: number; pra: number; pf: number; fgm: number; fga: number; tpm: number };
  projectedMinutes: { played: number; remaining: number; final: number };
  projection: { pts: number; reb: number; ast: number; pra: number };
  /** Expected final total under the current game script (same as projection). */
  expected: { pts: number; reb: number; ast: number; pra: number };
  remaining: { pts: number; reb: number; ast: number; pra: number };
  interval80: { pts: [number, number]; reb: [number, number]; ast: [number, number]; pra: [number, number] };
  /** Realistic 10th percentile: he is projected to reach at least this ~90% of the time. */
  floor: { pts: number; reb: number; ast: number; pra: number };
  /** Realistic 90th percentile: he is projected to stay at or below this ~90% of the time. */
  ceiling: { pts: number; reb: number; ast: number; pra: number };
  /** Model fair half-line (from current live pace + remaining minutes), independent of any book. */
  fairLines: { pts: number; reb: number; ast: number; pra: number };
  /** Real bookmaker closing line where captured before tip-off, otherwise null. */
  bookLines: { pts: number | null; reb: number | null; ast: number | null; pra: number | null };
  lines: { pts: PropLine; reb: PropLine; ast: PropLine; pra: PropLine };
  ratePrior: { pts: number; reb: number; ast: number };
  rateLive: { pts: number; reb: number; ast: number };
  /** Plain-language live game-flow signals used in the projection. */
  gameFlow: string[];
  adjustments: string[];
  confidence: "high" | "medium" | "low";
  confidenceScore: number;
  sampleGames: number;
}

export interface PlayerProjectionContext {
  remainingMin: number;
  elapsedMin: number;
  otProb: number;
  projectedMargin: number;
  paceFactor: { home: number; away: number };
  storedPlayers: Record<string, any>;
  logs25?: Record<string, any>;
  /** Kept for CLV/back-end reference only; never shown as a live line. */
  closingLines?: ClosingLinesMap;
  /** Player-prop markets from odds sources; only fresh isLive===true quotes are used as live lines. */
  liveMarkets?: PlayerMarket[];
  nowMs?: number;
}

const STAT_KEYS: PropStat[] = ["pts", "reb", "ast", "pra"];
const PRIOR_STRENGTH_MIN: Record<PropStat, number> = { pts: 190, reb: 150, ast: 170, pra: 220 };
const RATE_FLOOR: Record<PropStat, number> = { pts: 0.08, reb: 0.04, ast: 0.03, pra: 0.16 };

function normName(raw: string): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function storedByName(storedPlayers: Record<string, any>): Map<string, any> {
  const index = new Map<string, any>();
  for (const p of Object.values(storedPlayers)) {
    if (p?.name) index.set(normName(String(p.name)), p);
  }
  return index;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function gammaSample(shape: number, rand: () => number): number {
  if (shape < 1) return gammaSample(shape + 1, rand) * Math.pow(rand(), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = gaussian(rand);
    const v = Math.pow(1 + c * x, 3);
    if (v <= 0) continue;
    const u = rand();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function poissonSample(lambda: number, rand: () => number): number {
  if (!(lambda > 0)) return 0;
  if (lambda > 26) {
    const n = Math.round(lambda + Math.sqrt(lambda) * gaussian(rand));
    return Math.max(0, n);
  }
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > L);
  return k - 1;
}

function weightedLogSummary(logs: any[][]): { games: number; min: number; pts: number; reb: number; ast: number; logsMin: number } | null {
  const rows = (logs ?? []).filter((r) => Array.isArray(r) && Number(r[2]) > 0);
  if (!rows.length) return null;
  const recent = rows.slice(-20);
  let sw = 0;
  let sm = 0;
  let sp = 0;
  let sr = 0;
  let sa = 0;
  const n = recent.length;
  for (let i = 0; i < n; i++) {
    const r = recent[i];
    const w = Math.exp(-(n - 1 - i) / 8);
    const min = Number(r[2]) || 0;
    sw += w;
    sm += w * min;
    sp += w * (Number(r[3]) || 0);
    sr += w * (Number(r[4]) || 0);
    sa += w * (Number(r[5]) || 0);
  }
  return {
    games: rows.length,
    min: sw > 0 ? sm / sw : 0,
    pts: sw > 0 ? sp / sw : 0,
    reb: sw > 0 ? sr / sw : 0,
    ast: sw > 0 ? sa / sw : 0,
    logsMin: rows.length,
  };
}

function correlationFromLogs(logs: any[][]): [number, number, number] {
  const rows = (logs ?? []).filter((r) => Array.isArray(r) && Number(r[2]) > 0).slice(-25);
  if (rows.length < 8) return [0.15, 0.22, 0.1];
  const cols = [3, 4, 5].map((idx) => rows.map((r) => Number(r[idx]) || 0));
  const means = cols.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
  const corr = (i: number, j: number) => {
    let num = 0;
    let di = 0;
    let dj = 0;
    for (let k = 0; k < rows.length; k++) {
      const a = cols[i][k] - means[i];
      const b = cols[j][k] - means[j];
      num += a * b;
      di += a * a;
      dj += b * b;
    }
    const r = di > 0 && dj > 0 ? num / Math.sqrt(di * dj) : 0;
    return clamp(r, -0.15, 0.55);
  };
  return [corr(0, 1), corr(0, 2), corr(1, 2)];
}

function accumulatePlayer(
  p: PlayerBox,
  side: "home" | "away",
  roster: PlayerBox[],
  stored: any,
  ctx: PlayerProjectionContext,
): PlayerProjection | null {
  const currentMin = Math.max(0, p.min);
  if (p.didNotPlay && currentMin === 0) return null;
  const summary = weightedLogSummary(stored?.logs26);
  const sampleGames = summary?.games ?? 0;
  const seasonMin = Number(stored?.min) || 0;
  const seasonPpg = Number(stored?.ppg) || 0;
  const seasonRpg = Number(stored?.rpg) || 0;
  const seasonApg = Number(stored?.apg) || 0;
  const pos = String(stored?.pos ?? "");

  const priorMin = clamp(
    summary && seasonMin > 0 ? summary.min * 0.6 + seasonMin * 0.4 : seasonMin || summary?.min || (p.starter ? 24 : 13),
    4,
    38,
  );
  const logRate = (stat: "pts" | "reb" | "ast"): number => {
    if (summary && summary.min > 0) {
      const v = stat === "pts" ? summary.pts : stat === "reb" ? summary.reb : summary.ast;
      return v / summary.min;
    }
    return 0;
  };
  const seasonRate = (stat: "pts" | "reb" | "ast"): number => {
    if (seasonMin <= 0) return 0;
    if (stat === "pts") return seasonPpg / seasonMin;
    if (stat === "reb") return seasonRpg / seasonMin;
    return seasonApg / seasonMin;
  };
  const logWeight = clamp(sampleGames / 12, 0, 1);
  const priorRate = (stat: "pts" | "reb" | "ast"): number => {
    const r = logWeight * logRate(stat) + (1 - logWeight) * seasonRate(stat);
    if (r > 0) return Math.max(RATE_FLOOR[stat], r);
    const fallback = { pts: p.starter ? 0.48 : 0.38, reb: p.starter ? 0.24 : 0.18, ast: p.starter ? 0.2 : 0.14 }[stat];
    return fallback;
  };

  const rolePriorMin = p.starter ? clamp(priorMin * 1.07 + 2, 8, 38) : clamp(priorMin * 0.9 - 1, 4, 30);
  const activeRoster = roster.filter((r) => !r.didNotPlay || r.min > 0);
  const missing = roster.filter((r) => r.didNotPlay && r.min === 0);
  const rosterPriorMin = (r: PlayerBox) => {
    const s = stored?.id === r.id ? stored : null;
    const m = Number(s?.min) || (r.starter ? 25 : 14);
    return r.starter ? clamp(m * 1.07 + 2, 8, 38) : clamp(m * 0.9 - 1, 4, 30);
  };
  const totalPriorMin = roster.reduce((a, r) => a + rosterPriorMin(r), 0);
  const activePriorMin = Math.max(1, activeRoster.reduce((a, r) => a + rosterPriorMin(r), 0));
  const availabilityFactor = clamp(totalPriorMin / activePriorMin, 1, 1.35);

  const rawRemaining = Math.max(0, rolePriorMin * availabilityFactor - currentMin);
  const remainingGameMin = Math.max(0, ctx.remainingMin);
  const gameMinutesLeftCap = remainingGameMin + 5 * ctx.otProb;

  const priorFoulRate = pos === "C" || pos === "PF" ? 0.105 : 0.075;
  const posteriorFoulsPerMin = (priorFoulRate * 30 + p.pf) / (30 + currentMin);
  let foulFactor = 1;
  if (p.pf >= 6) foulFactor = 0;
  else if (p.pf >= 4 && rawRemaining > 0) {
    const expectedExtraFouls = posteriorFoulsPerMin * rawRemaining;
    if (p.pf + expectedExtraFouls > 5.1) {
      foulFactor = clamp((5.6 - p.pf) / Math.max(0.1, expectedExtraFouls), 0.2, 1);
    }
  }

  let blowoutFactor = 1;
  if (Math.abs(ctx.projectedMargin) >= 12 && remainingGameMin <= 20) {
    const severity = clamp((Math.abs(ctx.projectedMargin) - 10) / 18, 0, 1);
    const late = clamp(1 - remainingGameMin / 24, 0, 1);
    blowoutFactor = p.starter ? clamp(1 - severity * late * 0.55, 0.45, 1) : clamp(1 + severity * late * 0.12, 1, 1.12);
  }

  const teammateUsageShare = (() => {
    if (!missing.length || totalPriorMin <= 0) return 0;
    return clamp(missing.length / Math.max(5, roster.length), 0, 0.35);
  })();
  const usageBoost = 1 + 0.55 * teammateUsageShare;
  const reboundBoost = 1 + 0.25 * teammateUsageShare;
  const paceFactor = clamp(ctx.paceFactor[side] || 1, 0.85, 1.15);

  const adjusted = (stat: "pts" | "reb" | "ast"): number => {
    const r0 = priorRate(stat);
    const liveMin = currentMin;
    const liveStat = stat === "pts" ? p.pts : stat === "reb" ? p.reb : p.ast;
    const k = PRIOR_STRENGTH_MIN[stat];
    const blended = liveMin > 0 ? (r0 * k + liveStat) / (k + liveMin) : r0;
    const boost = stat === "pts" ? usageBoost * paceFactor : stat === "reb" ? reboundBoost * Math.sqrt(paceFactor) : usageBoost * paceFactor;
    return Math.max(RATE_FLOOR[stat], blended * boost);
  };
  const rateAdj = { pts: adjusted("pts"), reb: adjusted("reb"), ast: adjusted("ast") };

  // Allocate team remaining minutes: scale raw remaining needs to the team budget.
  const capped = Math.min(rawRemaining, gameMinutesLeftCap);
  const scaled = capped * foulFactor * blowoutFactor;
  return {
    id: p.id,
    name: p.name,
    teamAbbr: p.teamAbbr,
    side,
    starter: p.starter,
    position: pos || undefined,
    current: {
      min: currentMin,
      pts: p.pts,
      reb: p.reb,
      ast: p.ast,
      pra: p.pts + p.reb + p.ast,
      pf: p.pf,
      fgm: p.fgm,
      fga: p.fga,
      tpm: p.tpm,
    },
    projectedMinutes: { played: currentMin, remaining: scaled, final: currentMin + scaled },
    projection: { pts: 0, reb: 0, ast: 0, pra: 0 },
    remaining: { pts: 0, reb: 0, ast: 0, pra: 0 },
    interval80: { pts: [0, 0], reb: [0, 0], ast: [0, 0], pra: [0, 0] },
    lines: {
      pts: { line: 0, over: 0, under: 0 },
      reb: { line: 0, over: 0, under: 0 },
      ast: { line: 0, over: 0, under: 0 },
      pra: { line: 0, over: 0, under: 0 },
    },
    ratePrior: { pts: priorRate("pts"), reb: priorRate("reb"), ast: priorRate("ast") },
    rateLive: rateAdj,
    adjustments: [],
    confidence: "low",
    confidenceScore: 0,
    sampleGames,
    // internal hints carried temporarily
    ...({ __scale: scaled, __rawRemaining: rawRemaining, __foulFactor: foulFactor, __blowoutFactor: blowoutFactor, __usageBoost: usageBoost, __availabilityFactor: availabilityFactor, __paceFactor: paceFactor, __later: true } as any),
  } as any;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const idx = clamp(q * (sorted.length - 1), 0, sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function halfLine(mean: number): number {
  return Math.max(0.5, Math.floor(mean) + 0.5);
}

export function projectGamePlayers(match: NormalizedMatch, ctx: PlayerProjectionContext): PlayerProjection[] {
  if (!match.players.length) return [];
  const homeRoster = match.players.filter((p) => p.side === "home");
  const awayRoster = match.players.filter((p) => p.side === "away");
  const byName = storedByName(ctx.storedPlayers);
  const drafts: any[] = [];
  for (const side of ["home", "away"] as const) {
    const roster = side === "home" ? homeRoster : awayRoster;
    for (const p of roster) {
      const stored = ctx.storedPlayers[String(p.id)] ?? byName.get(normName(p.name));
      const d = accumulatePlayer(p, side, roster, stored, ctx);
      if (d) drafts.push({ d, stored });
    }
  }

  // Team budget for remaining minutes: 5 players on court, plus expected OT.
  for (const side of ["home", "away"] as const) {
    const team = drafts.filter((x) => x.d.side === side);
    if (!team.length) continue;
    const budget = 5 * Math.max(0, ctx.remainingMin) + 5 * 5 * ctx.otProb;
    const sumScaled = team.reduce((a, x) => a + x.d.__scale, 0);
    const teamScale = sumScaled > budget && sumScaled > 0 ? budget / sumScaled : 1;
    for (const x of team) {
      const rem = x.d.__scale * teamScale;
      x.d.projectedMinutes.remaining = rem;
      x.d.projectedMinutes.final = x.d.current.min + rem;
    }
  }

  const out: PlayerProjection[] = drafts.map(({ d, stored }) => {
    const remMin = d.projectedMinutes.remaining;
    const current = d.current;
    const rate = d.rateLive;
    const logs: any[][] = stored?.logs26 ?? [];
    const [r12, r13, r23] = correlationFromLogs(logs);
    const L22 = Math.sqrt(Math.max(0.01, 1 - r12 * r12));
    const L32 = (r23 - r12 * r13) / L22;
    const L33 = Math.sqrt(Math.max(0.01, 1 - r13 * r13 - L32 * L32));
    const seedBase = Array.from(String(d.id) + match.id).reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
    const rand = mulberry32(seedBase);
    const draws = 2200;
    const sdMin = d.starter ? 3.2 : 2.7;
    const maxRem = Math.max(0, ctx.remainingMin + 5);
    const arrPts: number[] = [];
    const arrReb: number[] = [];
    const arrAst: number[] = [];
    const arrPra: number[] = [];
    let sumPts = 0;
    let sumReb = 0;
    let sumAst = 0;
    const fairLines = {
      pts: halfLine(current.pts + rate.pts * remMin),
      reb: halfLine(current.reb + rate.reb * remMin),
      ast: halfLine(current.ast + rate.ast * remMin),
      pra: halfLine(current.pra + (rate.pts + rate.reb + rate.ast) * remMin),
    };
    const nowMs = ctx.nowMs ?? Date.now();
    const liveFor = (stat: PropStat): PlayerMarket | null => {
      const candidates = (ctx.liveMarkets ?? []).filter((m) => {
        if (m.isLive !== true || m.stat !== stat) return false;
        if (!playerNamesMatch(m.playerName, d.name)) return false;
        const age = quoteAgeSec(m.providerTimestamp ?? m.retrievedAt, nowMs);
        return age !== null && age * 1000 <= LIVE_QUOTE_MAX_AGE_MS;
      });
      if (!candidates.length) return null;
      return candidates.sort(
        (a, b) => Math.abs(a.line - fairLines[stat]) - Math.abs(b.line - fairLines[stat]) || Math.max(b.overOdds, b.underOdds) - Math.max(a.overOdds, a.underOdds),
      )[0];
    };
    const bookFor = {
      pts: liveFor("pts"),
      reb: liveFor("reb"),
      ast: liveFor("ast"),
      pra: liveFor("pra"),
    };
    const bookLines = {
      pts: bookFor.pts?.line ?? null,
      reb: bookFor.reb?.line ?? null,
      ast: bookFor.ast?.line ?? null,
      pra: bookFor.pra?.line ?? null,
    };
    const sigmaMult = { pts: 0.14, reb: 0.16, ast: 0.19 };
    for (let s = 0; s < draws; s++) {
      const minutesDraw = clamp(remMin + sdMin * gaussian(rand) * (remMin > 0.5 ? 1 : 0), 0, Math.min(maxRem, remMin + 2 * sdMin + 0.01));
      const z1 = gaussian(rand);
      const z2 = gaussian(rand);
      const z3 = gaussian(rand);
      const zr = gaussian(rand);
      const zPts = z1;
      const zReb = r12 * z1 + L22 * z2;
      const zAst = r13 * z1 + L32 * z2 + L33 * z3;
      const mPts = Math.exp(sigmaMult.pts * zPts - 0.5 * sigmaMult.pts * sigmaMult.pts);
      const mReb = Math.exp(sigmaMult.reb * zReb - 0.5 * sigmaMult.reb * sigmaMult.reb);
      const mAst = Math.exp(sigmaMult.ast * zAst - 0.5 * sigmaMult.ast * sigmaMult.ast);
      const minuteMult = Math.exp(0.12 * zr - 0.5 * 0.0144);
      const mp = minutesDraw * minuteMult;
      const pPts = poissonSample(rate.pts * mp * mPts, rand);
      const pReb = poissonSample(rate.reb * mp * mReb, rand);
      const pAst = poissonSample(rate.ast * mp * mAst, rand);
      const fPts = current.pts + pPts;
      const fReb = current.reb + pReb;
      const fAst = current.ast + pAst;
      const fPra = fPts + fReb + fAst;
      arrPts.push(fPts);
      arrReb.push(fReb);
      arrAst.push(fAst);
      arrPra.push(fPra);
      sumPts += fPts;
      sumReb += fReb;
      sumAst += fAst;
    }
    const meanPts = sumPts / draws;
    const meanReb = sumReb / draws;
    const meanAst = sumAst / draws;
    const meanPra = meanPts + meanReb + meanAst;
    arrPts.sort((a, b) => a - b);
    arrReb.sort((a, b) => a - b);
    arrAst.sort((a, b) => a - b);
    arrPra.sort((a, b) => a - b);
    const arrFor = (stat: PropStat) => (stat === "pts" ? arrPts : stat === "reb" ? arrReb : stat === "ast" ? arrAst : arrPra);
    const probAbove = (stat: PropStat, line: number): number => {
      const arr = arrFor(stat);
      let above = 0;
      for (let i = 0; i < arr.length; i++) if (arr[i] > line) above++;
      return clamp(above / draws, 0.001, 0.999);
    };
    const meanFor: Record<PropStat, number> = { pts: meanPts, reb: meanReb, ast: meanAst, pra: meanPra };
    const sdFor = (stat: PropStat): number => {
      const arr = arrFor(stat);
      return Math.max(0.25, (quantile(arr, 0.9) - quantile(arr, 0.1)) / 2.563103);
    };
    const STAT_LABELS: Record<PropStat, string> = { pts: "Points", reb: "Rebounds", ast: "Assists", pra: "Pts + Reb + Ast" };
    const lineFor = (stat: PropStat): PropLine => {
      const book = bookFor[stat];
      const bookLine = bookLines[stat];
      const fair = fairLines[stat];
      if (book && bookLine !== null) {
        const over = probAbove(stat, bookLine);
        const overOdds = book.overOdds > 1 ? book.overOdds : null;
        const underOdds = book.underOdds > 1 ? book.underOdds : null;
        const pair = marketPairNoVig(overOdds, underOdds);
        return {
          line: bookLine,
          over,
          under: 1 - over,
          source: "live_book",
          decision: "live_line",
          live: true,
          buyTarget: null,
          quoteAgeSec: quoteAgeSec(book.providerTimestamp ?? book.retrievedAt, nowMs),
          overOdds,
          underOdds,
          fairLine: fair,
          overEdge: overOdds ? over - (pair ? pair.over : 1 / overOdds) : null,
          underEdge: underOdds ? 1 - over - (pair ? pair.under : 1 / underOdds) : null,
          bookmaker: book.bookmaker ?? book.source ?? "live book",
        };
      }
      const target = buildBuyTarget({
        stat,
        statLabel: STAT_LABELS[stat],
        mu: meanFor[stat],
        sd: sdFor(stat),
        uncertainty: 0.5 * sdFor(stat),
        minProb: 0.58,
        minOdds: 1.9,
        minLineGap: 0.5,
      });
      if (!target.skip && (target.over || target.under)) {
        const pick = target.over ?? target.under;
        const line = pick!.line;
        const over = probAbove(stat, line);
        return {
          line,
          over,
          under: 1 - over,
          source: "buy_target",
          decision: "buy_target",
          live: true,
          buyTarget: target.text,
          quoteAgeSec: null,
          overOdds: null,
          underOdds: null,
          fairLine: fair,
          overEdge: null,
          underEdge: null,
          bookmaker: null,
        };
      }
      const over = probAbove(stat, fair);
      return {
        line: fair,
        over,
        under: 1 - over,
        source: "skip",
        decision: "skip",
        live: true,
        buyTarget: null,
        quoteAgeSec: null,
        overOdds: null,
        underOdds: null,
        fairLine: fair,
        overEdge: null,
        underEdge: null,
        bookmaker: null,
      };
    };
    const confScore = clamp(
      0.32 +
        0.22 * clamp(d.sampleGames / 15, 0, 1) +
        0.24 * clamp(current.min / 20, 0, 1) +
        0.12 * (d.starter ? 1 : 0.65) +
        (remMin > 0 ? 0.06 : 0),
      0,
      0.95,
    );
    const confidence = confScore >= 0.72 ? "high" : confScore >= 0.5 ? "medium" : "low";
    const adj: string[] = [];
    adj.push(`${d.starter ? "Starter" : "Bench"} role: usual ${d.starter ? "starter" : "bench"} minutes blended with ${d.sampleGames} recent game${d.sampleGames === 1 ? "" : "s"} → ${d.projectedMinutes.final.toFixed(1)} expected minutes (${current.min.toFixed(0)} played + ${remMin.toFixed(1)} remaining)`);
    if (current.min > 0) adj.push(`Live numbers updated with ${current.min.toFixed(0)} minutes played (blended with his season average, using ${(PRIOR_STRENGTH_MIN.pts)} minutes as the starting weight)`);
    if (d.__foulFactor < 1) adj.push(d.current.pf >= 6 ? "Fouled out: no further minutes projected" : `Foul trouble (${d.current.pf} PF): remaining minutes reduced to ${(d.__foulFactor * 100).toFixed(0)}%`);
    if (d.__blowoutFactor !== 1) adj.push(`Score-margin (expected gap ${ctx.projectedMargin >= 0 ? "+" : ""}${ctx.projectedMargin.toFixed(0)}): playing time scaled to ${(d.__blowoutFactor * 100).toFixed(0)}%`);
    if (d.__usageBoost > 1.005) adj.push(`Teammate availability: share of plays raised ${(d.__usageBoost * 100).toFixed(0)}% because inactive teammates' turns were shared out`);
    if (Math.abs(d.__paceFactor - 1) > 0.02) adj.push(`Game pace adjustment ${(d.__paceFactor * 100).toFixed(0)}% vs pre-match projection`);
    if (ctx.otProb > 0.04) adj.push(`Expected overtime adds ${(ctx.otProb * 5).toFixed(2)} minutes`);
    return {
      id: d.id,
      name: d.name,
      teamAbbr: d.teamAbbr,
      side: d.side,
      starter: d.starter,
      position: d.position,
      current: d.current,
      projectedMinutes: d.projectedMinutes,
      projection: { pts: meanPts, reb: meanReb, ast: meanAst, pra: meanPra },
      expected: { pts: meanPts, reb: meanReb, ast: meanAst, pra: meanPra },
      remaining: { pts: meanPts - current.pts, reb: meanReb - current.reb, ast: meanAst - current.ast, pra: meanPra - current.pra },
      interval80: {
        pts: [quantile(arrPts, 0.1), quantile(arrPts, 0.9)],
        reb: [quantile(arrReb, 0.1), quantile(arrReb, 0.9)],
        ast: [quantile(arrAst, 0.1), quantile(arrAst, 0.9)],
        pra: [quantile(arrPra, 0.1), quantile(arrPra, 0.9)],
      },
      floor: {
        pts: quantile(arrPts, 0.1),
        reb: quantile(arrReb, 0.1),
        ast: quantile(arrAst, 0.1),
        pra: quantile(arrPra, 0.1),
      },
      ceiling: {
        pts: quantile(arrPts, 0.9),
        reb: quantile(arrReb, 0.9),
        ast: quantile(arrAst, 0.9),
        pra: quantile(arrPra, 0.9),
      },
      fairLines: { ...fairLines },
      bookLines: { ...bookLines },
      lines: {
        pts: lineFor("pts"),
        reb: lineFor("reb"),
        ast: lineFor("ast"),
        pra: lineFor("pra"),
      },
      ratePrior: d.ratePrior,
      rateLive: d.rateLive,
      gameFlow: [
        `Projected final: ${meanPts.toFixed(1)} pts / ${meanReb.toFixed(1)} reb / ${meanAst.toFixed(1)} ast (current game script, ${remMin.toFixed(1)} min left)`,
        `Realistic range (10th-90th pct): ${quantile(arrPts, 0.1)}-${quantile(arrPts, 0.9)} pts, ${quantile(arrReb, 0.1)}-${quantile(arrReb, 0.9)} reb, ${quantile(arrAst, 0.1)}-${quantile(arrAst, 0.9)} ast`,
        ...(bookLines.pts !== null || bookLines.reb !== null || bookLines.ast !== null || bookLines.pra !== null
          ? [`Anchored to live bookmaker line: ${(["pts", "reb", "ast", "pra"] as PropStat[]).filter((k) => bookLines[k] !== null).map((k) => `${k.toUpperCase()} ${bookLines[k]}`).join(", ")}`]
          : ["No live bookmaker line: showing BUY TARGET where model-minus-uncertainty supports it, otherwise SKIP — never a 50/50 fair line"]),
        d.current.pf >= 4 ? `Foul trouble: ${d.current.pf} fouls limits remaining minutes` : `Fouls: ${d.current.pf}`,
        d.__usageBoost > 1.005 ? "Usage boosted by inactive teammates" : "Usage at normal share",
        Math.abs(d.__paceFactor - 1) > 0.02
          ? `Game pace ${(d.__paceFactor - 1) * 100 >= 0 ? "+" : ""}${((d.__paceFactor - 1) * 100).toFixed(0)}% vs pregame`
          : "Game pace in line with pregame",
      ],
      adjustments: adj,
      confidence,
      confidenceScore: confScore,
      sampleGames: d.sampleGames,
    };
  });
  return out
    .filter((p) => p.projectedMinutes.final > 3 || p.current.min > 0)
    .sort((a, b) => b.projection.pra - a.projection.pra)
    .slice(0, 12);
}

export { STAT_KEYS };
