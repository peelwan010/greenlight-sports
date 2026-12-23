import { clamp, mean, phi, poissonPmf } from "./math";

/**
 * Structural market-edge math shared by football and basketball:
 * price shopping, stale news lines, role-based beneficiary shares, game-script
 * minutes, soft-market weighting, correlated selections and closing-line value.
 */

// ---- 1. Price shopping across books -------------------------------------

export interface PriceShopping {
  best: number;
  worst: number;
  bookCount: number;
  /** Extra probability edge from taking the best price instead of the worst one. */
  edgeLift: number;
  /** Percentage improvement in decimal price (best vs worst). */
  priceLiftPct: number;
}

export function priceShopping(prices: number[]): PriceShopping | null {
  const usable = prices.filter((p) => Number.isFinite(p) && p > 1 && p < 1000);
  if (!usable.length) return null;
  const best = Math.max(...usable), worst = Math.min(...usable);
  return {
    best,
    worst,
    bookCount: usable.length,
    edgeLift: 1 / worst - 1 / best,
    priceLiftPct: (best / worst - 1) * 100,
  };
}

// ---- 2. Stale lines after news ------------------------------------------

export const STALE_NEWS_MIN = 20;

export interface StaleLineSignal {
  staleAfterNews: boolean;
  movingWithModel: boolean;
  flags: string[];
  note: string | null;
}

/**
 * A prop line that was priced before a teammate was ruled out lags the model.
 * Quote age is the proxy: a lineup-gap lift on a quote older than
 * STALE_NEWS_MIN minutes is a news-stale line.
 */
export function staleLineSignal(args: {
  quoteAgeMin: number | null;
  gapApplied: boolean;
  modelEdge: number | null;
  movementDelta: number | null;
}): StaleLineSignal {
  const flags: string[] = [];
  // Without a news timestamp we can only see that the quote is old while a lineup gap is active; that is a review flag, not proof the bookmaker missed it.
  const staleAfterNews = Boolean(args.gapApplied && args.quoteAgeMin !== null && args.quoteAgeMin >= STALE_NEWS_MIN);
  if (staleAfterNews) flags.push("quote-old");
  const movingWithModel = args.modelEdge !== null && args.movementDelta !== null
    && Math.abs(args.movementDelta) >= 0.01 && Math.sign(args.movementDelta) === Math.sign(args.modelEdge);
  if (movingWithModel) flags.push("line-moving-with-model");
  let note: string | null = null;
  if (staleAfterNews) note = `Line quote is ${Math.round(args.quoteAgeMin ?? 0)} min old while a lineup gap is active; confirm it reflects the current lineup.`;
  else if (movingWithModel) note = "Market line is moving in the same direction as the model.";
  return { staleAfterNews, movingWithModel, flags, note };
}

// ---- 3. Role-based beneficiary distribution -----------------------------

export interface RoleShape {
  pos?: string | null;
  ppg?: number | null;
  rpg?: number | null;
  apg?: number | null;
}

function roleGroup(pos: string | null | undefined, shape: RoleShape): "guard" | "wing" | "big" {
  const p = String(pos ?? "").toUpperCase();
  if (/^(PG|SG|G|PG-SG|SG-PG)$/.test(p) || p.includes("GUARD")) return "guard";
  if (/^(PF|C|F-C|C-F|POW|CENT)$/.test(p) || p.includes("CENTER")) return "big";
  if (/^(SF|F|SF-PF|PF-SF|SMALL)/.test(p)) return "wing";
  const reb = Number(shape.rpg) || 0, ast = Number(shape.apg) || 0;
  if (reb >= ast * 1.6 && reb >= 6) return "big";
  if (ast >= reb * 1.2 && ast >= 3) return "guard";
  return "wing";
}

/**
 * Stat-specific share of a missing teammate's production that flows to this
 * player: guards inherit assists/threes, bigs inherit rebounds, wings inherit
 * scoring. Multipliers are centred near 1.
 */
export function roleBeneficiaryWeights(missing: RoleShape, player: RoleShape): { pts: number; reb: number; ast: number; tpm: number } {
  const m = roleGroup(missing.pos, missing);
  const p = roleGroup(player.pos, player);
  const t = {
    pts: { player: { guard: 1.06, wing: 1.03, big: 0.97 }, missing: { guard: 1.02, wing: 1.0, big: 1.0 } },
    reb: { player: { big: 1.22, wing: 1.02, guard: 0.85 }, missing: { big: 1.08, wing: 1.0, guard: 0.92 } },
    ast: { player: { guard: 1.25, wing: 1.0, big: 0.8 }, missing: { guard: 1.08, wing: 1.0, big: 0.88 } },
    tpm: { player: { guard: 1.1, wing: 1.05, big: 0.88 }, missing: { guard: 1.0, wing: 1.05, big: 0.92 } },
  };
  return {
    pts: clamp(t.pts.player[p] * t.pts.missing[m], 0.8, 1.2),
    reb: clamp(t.reb.player[p] * t.reb.missing[m], 0.7, 1.3),
    ast: clamp(t.ast.player[p] * t.ast.missing[m], 0.7, 1.35),
    tpm: clamp(t.tpm.player[p] * t.tpm.missing[m], 0.8, 1.2),
  };
}

// ---- 4. Game script and rest minutes ------------------------------------

/** Blowout risk: a large predicted margin means starters sit the fourth quarter. */
export function blowoutMinutesFactor(predMargin: number): number {
  const m = Math.abs(predMargin);
  if (!Number.isFinite(m)) return 1;
  if (m >= 20) return 0.86;
  if (m >= 14) return 0.92;
  if (m >= 10) return 0.96;
  return 1;
}

/** Rest / back-to-back impact on expected minutes. */
export function restMinutesFactor(restDays: number | null | undefined): number {
  if (restDays === null || restDays === undefined || !Number.isFinite(restDays)) return 1;
  if (restDays <= 1) return 0.95;
  if (restDays === 2) return 0.98;
  return 1;
}

// ---- 6. Soft-market weighting -------------------------------------------

const MARKET_SOFTNESS: Record<string, number> = {
  pts: 0.97, reb: 1.03, ast: 1.05, tpm: 1.02, pra: 1.02,
  home: 0.98, draw: 0.99, away: 0.98,
  over25: 1.03, under25: 1.03, over15: 1.02, under15: 1.02, over35: 1.03, under35: 1.03,
  btts: 1.04, dc: 0.99, hcap: 0.96,
};

/** Margins are widest on points/1X2 and narrowest on assists, BTTS and totals. */
export function softnessWeight(key: string): number {
  const k = String(key).toLowerCase();
  if (MARKET_SOFTNESS[k] !== undefined) return MARKET_SOFTNESS[k];
  if (k.startsWith("hcap")) return MARKET_SOFTNESS.hcap;
  if (k.startsWith("over")) return MARKET_SOFTNESS.over25;
  if (k.startsWith("under")) return MARKET_SOFTNESS.under25;
  return 1;
}

// ---- 7. Correlated selections --------------------------------------------

/** Bivariate normal over/under probability via numerical integration over the first variable. */
export function bivariateOverProb(
  mu1: number, sd1: number, line1: number, side1: "over" | "under",
  mu2: number, sd2: number, line2: number, side2: "over" | "under",
  rho: number,
): number {
  const r = clamp(rho, -0.95, 0.95);
  const n = 160;
  const lo = mu1 - 4.5 * sd1, hi = mu1 + 4.5 * sd1;
  const step = (hi - lo) / n;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const x = lo + (i + 0.5) * step;
    const z1 = (x - mu1) / sd1;
    const density1 = Math.exp(-0.5 * z1 * z1) / (Math.sqrt(2 * Math.PI) * sd1);
    const condMean = mu2 + r * (sd2 / sd1) * (x - mu1);
    const condSd = sd2 * Math.sqrt(1 - r * r);
    const p2 = side2 === "over" ? 1 - phi((line2 - condMean) / condSd) : phi((line2 - condMean) / condSd);
    const p1 = side1 === "over" ? (x > line1 ? 1 : 0) : (x < line1 ? 1 : 0);
    total += density1 * p1 * p2 * step;
  }
  return clamp(total, 0, 1);
}

const PROP_CORR: Record<string, number> = {
  "pts|ast": 0.38, "pts|reb": 0.22, "ast|reb": 0.2, "pts|tpm": 0.55, "reb|tpm": -0.12, "ast|tpm": 0.15,
  "pra|pts": 0.9, "pra|ast": 0.72, "pra|reb": 0.7, "pra|tpm": 0.5,
};

export function propCorrelation(statA: string, statB: string): number {
  return PROP_CORR[`${statA}|${statB}`] ?? PROP_CORR[`${statB}|${statA}`] ?? 0;
}

export interface PropLike {
  playerId?: string; playerName?: string; stat: string; statLabel?: string; side: "over" | "under";
  line: number; mu: number; sd: number; prob: number; calibratedProb?: number;
}

export interface CorrelatedPair {
  sport: "basketball" | "football";
  label: string;
  jointProb: number;
  independentProb: number;
  correlationLift: number;
}

/** Same-player prop pairs where the bookmaker prices each leg separately. */
export function correlatedPropPairs(
  picks: PropLike[],
  fittedCorrelation?: (playerId: string, statA: string, statB: string) => number | null,
): CorrelatedPair[] {
  const out: CorrelatedPair[] = [];
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      const a = picks[i], b = picks[j];
      if (!a.playerId || a.playerId !== b.playerId || a.stat === b.stat) continue;
      const fitted = fittedCorrelation?.(a.playerId, a.stat, b.stat);
      const rho = fitted !== null && fitted !== undefined && Math.abs(fitted) >= 0.1 ? fitted : propCorrelation(a.stat, b.stat);
      if (Math.abs(rho) < 0.1) continue;
      const pa = a.calibratedProb ?? a.prob, pb = b.calibratedProb ?? b.prob;
      const joint = bivariateOverProb(a.mu, a.sd, a.line, a.side, b.mu, b.sd, b.line, b.side, rho);
      out.push({
        sport: "basketball",
        label: `${a.playerName ?? "Player"}: ${a.side} ${a.line} ${a.statLabel ?? a.stat} + ${b.side} ${b.line} ${b.statLabel ?? b.stat}`,
        jointProb: joint,
        independentProb: pa * pb,
        correlationLift: joint - pa * pb,
      });
    }
  }
  return out.sort((x, y) => Math.abs(y.correlationLift) - Math.abs(x.correlationLift)).slice(0, 12);
}

/**
 * Football correlated outcomes from the same Poisson score matrix the model
 * uses for 1X2 / totals / BTTS. Books price each market separately.
 */
export function footballCorrelatedPairs(lh: number, la: number): CorrelatedPair[] {
  const maxGoals = 8;
  const joint: Record<string, number> = { home_over25: 0, home_btts: 0, over25_btts: 0, away_under35: 0, home_under35: 0, draw_under25: 0, away_btts: 0 };
  let pHome = 0, pDraw = 0, pAway = 0, pOver25 = 0, pUnder25 = 0, pUnder35 = 0, pBtts = 0;
  for (let i = 0; i <= maxGoals; i++) {
    for (let j = 0; j <= maxGoals; j++) {
      const p = poissonPmf(i, lh) * poissonPmf(j, la);
      const home = i > j;
      const over25 = i + j > 2.5;
      const under25 = i + j < 2.5;
      const under35 = i + j < 3.5;
      const btts = i > 0 && j > 0;
      if (home) pHome += p;
      if (i === j) pDraw += p;
      if (i < j) pAway += p;
      if (over25) pOver25 += p;
      if (under25) pUnder25 += p;
      if (under35) pUnder35 += p;
      if (btts) pBtts += p;
      if (home && over25) joint.home_over25 += p;
      if (home && btts) joint.home_btts += p;
      if (over25 && btts) joint.over25_btts += p;
      if (i < j && under35) joint.away_under35 += p;
      if (home && under35) joint.home_under35 += p;
      if (i === j && under25) joint.draw_under25 += p;
      if (i < j && btts) joint.away_btts += p;
    }
  }
  const defs: { label: string; joint: number; independent: number }[] = [
    { label: "Home win + Over 2.5 goals", joint: joint.home_over25, independent: pHome * pOver25 },
    { label: "Home win + Both teams score", joint: joint.home_btts, independent: pHome * pBtts },
    { label: "Over 2.5 goals + Both teams score", joint: joint.over25_btts, independent: pOver25 * pBtts },
    { label: "Away win + Under 3.5 goals", joint: joint.away_under35, independent: pAway * pUnder35 },
    { label: "Home win + Under 3.5 goals", joint: joint.home_under35, independent: pHome * pUnder35 },
    { label: "Draw + Under 2.5 goals", joint: joint.draw_under25, independent: pDraw * pUnder25 },
    { label: "Away win + Both teams score", joint: joint.away_btts, independent: pAway * pBtts },
  ];
  return defs
    .map((d) => ({ sport: "football" as const, label: d.label, jointProb: d.joint, independentProb: d.independent, correlationLift: d.joint - d.independent }))
    .sort((a, b) => Math.abs(b.correlationLift) - Math.abs(a.correlationLift));
}

// ---- 8. Closing-line value ----------------------------------------------

export interface ClvRow {
  oddsDecimal?: number | null;
  closingOddsDecimal?: number | null;
  closingOddsImplied?: number | null;
}

export interface ClvSummary {
  n: number;
  beatCloseRate: number | null;
  meanClv: number | null;
  positiveCount: number;
}

/** Share of settled picks that took a price better than the closing price. */
export function closingLineSummary(rows: ClvRow[]): ClvSummary {
  let n = 0, positive = 0, clvSum = 0;
  for (const r of rows) {
    if (!r.oddsDecimal || r.oddsDecimal <= 1) continue;
    const close = r.closingOddsDecimal && r.closingOddsDecimal > 1
      ? r.closingOddsDecimal
      : r.closingOddsImplied && r.closingOddsImplied > 0 ? 1 / r.closingOddsImplied : null;
    if (close === null) continue;
    n++;
    const clv = 1 / close - 1 / r.oddsDecimal;
    clvSum += clv;
    if (r.oddsDecimal > close || clv > 0) positive++;
  }
  return {
    n,
    beatCloseRate: n > 0 ? positive / n : null,
    meanClv: n > 0 ? clvSum / n : null,
    positiveCount: positive,
  };
}

export function meanOf(xs: number[]): number {
  return mean(xs);
}
