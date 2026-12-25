import { expectedValue, fairOdds, fractionalKelly, impliedProb, probabilityUncertainty, type MovementDirection } from "./odds";
import { governedProbability, GOVERNOR_DEFAULTS } from "./model-governor";

export type Decision = "STRONG" | "POTENTIAL" | "WATCHLIST" | "NO BET";
export type ReliabilityLevel = "validated" | "weak" | "untested" | "none";

export const DECISION_LABEL: Record<Decision, string> = {
  STRONG: "Strong opportunity",
  POTENTIAL: "Potential opportunity",
  WATCHLIST: "Watchlist",
  "NO BET": "No bet",
};

export type TopMarketStatus = "BEST_BET" | "POTENTIAL" | "WATCHLIST" | "NO_QUALIFYING" | "MARKET_DATA_UNAVAILABLE";

export const TOP_MARKET_LABEL: Record<TopMarketStatus, string> = {
  BEST_BET: "Best bet",
  POTENTIAL: "Potential opportunity",
  WATCHLIST: "Watchlist",
  NO_QUALIFYING: "No qualifying opportunity",
  MARKET_DATA_UNAVAILABLE: "Market data unavailable",
};

export interface TopMarketMostLikely {
  group: string;
  selection: string;
  modelProb: number;
}

export interface TopMarketWatchlist {
  group: string;
  selection: string;
  odds: number | null;
  impliedProb: number | null;
  modelProb: number;
  conservativeProb: number;
}

export interface TopMarket {
  group: string;
  selection: string;
  modelProb: number;
  decision: "STRONG" | "POTENTIAL" | null;
  status: TopMarketStatus;
  statusLabel: string;
  reason: string;
  odds: number | null;
  provider: string | null;
  quoteTimestamp: string | null;
  /** The model's likeliest main-market result, regardless of whether it is a value pick. */
  mostLikely?: TopMarketMostLikely | null;
  /** The value selection kept on the watchlist only; set when status is WATCHLIST. */
  watchlist?: TopMarketWatchlist | null;
  /** Selection type whose record is in seasons (a history for that pick type, not this match). */
  historySelection?: string | null;
  /** Per-season hit history for the picked selection when the model has tracked seasons. */
  seasons?: { season: string; hits: number; n: number; rate: number }[];
}

export interface Reliability {
  level: ReliabilityLevel;
  label: string;
  n: number | null;
  hitRate: number | null;
}

export interface MarketQuote {
  best: number;
  american?: string | null;
  provider?: string | null;
  /** Value exactly as returned by the provider, before conversion. */
  original?: string | null;
  /** No-vig market probability from the same bookmaker and market. */
  noVigProb?: number | null;
  /** When the price was fetched. */
  timestamp?: string | null;
  opening?: number | null;
  bookCount?: number;
}

export type OpportunitySport = "football" | "basketball" | "mlb" | "tennis";

export interface OpportunityInput {
  id: string;
  sport: OpportunitySport;
  league: string;
  kickoff: string;
  match: string;
  player?: string | null;
  market: string;
  selection: string;
  rawProb: number;
  /** Probability of winning conditional on the bet not pushing. */
  calibratedProb: number;
  /** Chance the stake is returned on a whole-number line; scales EV, not the win probabilities. */
  pushProb?: number | null;
  quote: MarketQuote | null;
  reliability: Reliability;
  dataQuality: number;
  flags?: string[];
  injuryStatus?: string | null;
  gapLift?: number | null;
  /** Sport-level trust from the model governor; 1 means no adjustment. */
  modelTrust?: number;
}

export interface Opportunity {
  id: string;
  sport: OpportunitySport;
  league: string;
  kickoff: string;
  match: string;
  player: string | null;
  market: string;
  selection: string;
  rawProb: number;
  calibratedProb: number;
  fairProb: number;
  /** Trust applied to the model's confidence by the self-audit governor (1 = full trust). */
  modelTrust: number;
  fairOdds: number | null;
  odds: number | null;
  american: string | null;
  provider: string | null;
  originalOdds: string | null;
  /** GreenLight retrieval timestamp for the price (provider timestamps live at the market inventory layer). */
  quoteTimestamp: string | null;
  implied: number | null;
  marketProb: number | null;
  ev: number | null;
  edge: number | null;
  conservativeProb: number;
  conservativeEv: number | null;
  uncertainty: number;
  movement: { delta: number | null; direction: MovementDirection };
  reliability: Reliability;
  dataQuality: number;
  score: number;
  decision: Decision;
  kellyFraction: number;
  stakePct: number;
  reasons: string[];
  risks: string[];
  flags: string[];
  injuryStatus: string | null;
  gapLift: number | null;
  /** True when the independent model likes a clear outsider at a long price. */
  underdog: boolean;
}

const HARD_FLAGS = new Set(["untested-market", "gap-unvalidated", "missing-ratings", "missing-squad", "model-unvalidated"]);

const RELIABILITY_WEIGHT: Record<ReliabilityLevel, number> = { validated: 1, weak: 0.6, untested: 0.25, none: 0 };

/** Prices older than this are not used for recommendations. */
export const FRESH_PRICE_MS = 30 * 60 * 1000;
const MIN_SANE_ODDS = 1.01;
const MAX_SANE_ODDS = 50;
/** A model estimate this far above the market price usually means a mapping or price error. */
const MAX_PLAUSIBLE_GAP = 0.25;
const MAX_EVIDENCE_GAP = 0.12;
const STRONG_MIN_N = 100;
const POTENTIAL_MIN_N = 50;

/**
 * Shared decision rule for every selection shown in the app.
 * A Strong opportunity needs a fresh, verified price from a known bookmaker, a
 * validated track record with enough graded picks, an edge that stays positive
 * after subtracting model uncertainty, and no data-quality flag.
 * A Potential opportunity needs the same checks with looser thresholds and can
 * come from a weakly validated market. A positive but small or uncertain edge
 * stays on the Watchlist. No price or an untested market is No bet.
 */
export function evaluateOpportunity(input: OpportunityInput, now: Date = new Date()): Opportunity {
  const q = input.quote;
  const odds = q?.best ?? null;
  const implied = impliedProb(odds);
  const modelTrust = Math.max(GOVERNOR_DEFAULTS.minTrust, Math.min(1, input.modelTrust ?? 1));
  const baseProb = Math.max(0, Math.min(1, input.calibratedProb));
  const p = modelTrust >= 1 ? baseProb : governedProbability(baseProb, modelTrust);
  const fair = p;
  const pushProb = Math.max(0, Math.min(1, input.pushProb ?? 0));
  const ev = odds !== null ? expectedValue(p, odds, pushProb) : null;
  const edge = implied !== null ? p - implied : null;
  const marketProb = q?.noVigProb ?? null;
  const marketEdge = marketProb !== null ? p - marketProb : edge;
  const uncertainty = probabilityUncertainty(p, input.reliability.n) + (1 - modelTrust) * 0.1;
  const conservativeProb = Math.max(0, p - uncertainty);
  const conservativeEdge = implied !== null ? conservativeProb - implied : null;
  const conservativeEv = odds !== null ? expectedValue(conservativeProb, odds, pushProb) : null;
  const flags = input.flags ?? [];
  const reasons: string[] = [];
  const risks: string[] = [];
  if (pushProb > 0) {
    reasons.push(`Stake is returned on a push: ${(pushProb * 100).toFixed(1)}% chance at this line, already reflected in expected value`);
  }

  const hard = flags.some((f) => HARD_FLAGS.has(f));
  const qualityOk = input.dataQuality >= 0.5;
  const confidenceOk = input.dataQuality >= 0.65 && uncertainty <= 0.12;
  const relScore = RELIABILITY_WEIGHT[input.reliability.level];

  const priceTimestamp = q?.timestamp ?? null;
  const ts = priceTimestamp ? Date.parse(priceTimestamp) : NaN;
  const priceAgeMs = Number.isFinite(ts) ? Math.max(0, now.getTime() - ts) : null;
  const priceStale = q !== null && (priceAgeMs === null || priceAgeMs > FRESH_PRICE_MS);
  const priceOutOfRange = odds !== null && (odds < MIN_SANE_ODDS || odds > MAX_SANE_ODDS);
  const providerMissing = q !== null && !q.provider;
  const implausibleGap = odds !== null && marketProb !== null && Math.abs(p - marketProb) > MAX_PLAUSIBLE_GAP;
  const priceVerified = q !== null && !priceStale && !priceOutOfRange && !providerMissing && !implausibleGap && input.dataQuality >= 0.65;
  const marketVerified = marketProb !== null;

  const underdog = odds !== null && p < 0.45 && (odds >= 3.0 || p < 0.25);
  const longshotOverconfident = p < 0.15 && edge !== null && edge > 0.2;
  const shortPriceLowValue = odds !== null && odds < 1.25 && ev !== null && ev < 0.06;

  const n = input.reliability.n;
  const histGap = input.reliability.hitRate !== null ? p - input.reliability.hitRate : null;
  const evidenceGapOk = histGap === null || histGap <= MAX_EVIDENCE_GAP;
  const governorAllowsStrong = modelTrust >= 0.9;
  const strongEvidence = input.reliability.level === "validated"
    && n !== null && n >= STRONG_MIN_N && evidenceGapOk && governorAllowsStrong;
  const potentialEvidence = (input.reliability.level === "validated" || input.reliability.level === "weak")
    && n !== null && n >= POTENTIAL_MIN_N && evidenceGapOk;

  const strongEdgeOk = edge !== null && marketEdge !== null
    && edge >= 0.05 && marketEdge >= 0.03;
  const strongConservativeOk = conservativeEdge !== null && conservativeEdge >= 0.03
    && conservativeEv !== null && conservativeEv >= 0.04;
  const strongEvOk = ev !== null && ev >= 0.06;
  const potentialEdgeOk = edge !== null && marketEdge !== null && edge >= 0.025 && marketEdge > 0;
  const potentialConservativeOk = conservativeEdge !== null && conservativeEdge > 0
    && conservativeEv !== null && conservativeEv > 0;
  const potentialEvOk = ev !== null && ev >= 0.03;

  let decision: Decision = "NO BET";
  if (odds === null) {
    reasons.push("No real price for this selection, so value cannot be compared with our estimate");
  } else if (hard) {
    risks.push("This pick type has not been checked against past results yet, or some data is missing");
  } else if (!qualityOk) {
    risks.push("The data behind this pick is not reliable enough to recommend it");
  } else if (input.reliability.level === "none" || input.reliability.level === "untested") {
    risks.push("This pick type has no proven track record yet");
  } else if (priceOutOfRange) {
    risks.push("The quoted odds look wrong, so this price was not used");
  } else if (priceStale) {
    risks.push("The listed odds are too old to rely on");
  } else if (providerMissing) {
    risks.push("The bookmaker for this price could not be verified");
  } else if (implausibleGap) {
    risks.push("Our estimate is too far from the market price, which usually points to a data or mapping error");
  } else if (evidenceGapOk === false) {
    risks.push("Our estimate is well above the market's past hit rate for this pick type, so the edge is not trusted");
  } else if (strongEvidence && strongEdgeOk && strongConservativeOk && strongEvOk && confidenceOk && marketVerified && !longshotOverconfident && !shortPriceLowValue && !underdog) {
    decision = "STRONG";
  } else if (potentialEvidence && potentialEdgeOk && potentialConservativeOk && potentialEvOk && confidenceOk && marketVerified && !longshotOverconfident && !shortPriceLowValue) {
    decision = "POTENTIAL";
  } else if (ev !== null && ev > 0 && edge !== null && edge > 0 && !longshotOverconfident && !shortPriceLowValue) {
    decision = "WATCHLIST";
    risks.push("The edge is too small or too uncertain to act on yet, so keep it on the watchlist");
  } else if (shortPriceLowValue) {
    risks.push("The odds are too low for the risk involved");
  } else if (longshotOverconfident) {
    risks.push("The estimated advantage looks too good to be true for such an unlikely outcome");
  } else {
    reasons.push("The best available odds do not make this pick worth taking");
  }
  if (underdog) risks.push("Outsider pick: less likely to land, so go carefully");
  if (modelTrust < 0.999) {
    risks.push(`Model-bot self-audit reduced ${input.sport} trust to ${Math.round(modelTrust * 100)}% after recent results underperformed, so this estimate is pulled toward 50% and treated more cautiously`);
  }
  if (input.dataQuality < 0.65 && odds !== null) risks.push("The data behind this pick is not reliable enough for a firm recommendation");

  if (odds !== null && implied !== null) {
    reasons.push(`Best odds ${odds.toFixed(2)} suggest a ${(implied * 100).toFixed(1)}% chance; our estimate is ${(p * 100).toFixed(1)}%`);
    if (marketProb !== null) {
      reasons.push(`After removing the bookmaker margin, the market's fair chance is ${(marketProb * 100).toFixed(1)}%`);
    }
    reasons.push(`Allowing for model uncertainty, our cautious estimate is ${(conservativeProb * 100).toFixed(1)}%`);
    if (ev !== null) reasons.push(`Expected return at this price: ${ev >= 0 ? "+" : ""}${(ev * 100).toFixed(1)}% for every 1 unit`);
    if (q?.original || q?.provider || priceTimestamp) {
      const parts: string[] = [];
      if (q?.provider) parts.push(q.provider);
      if (q?.original) parts.push(`original price ${q.original}`);
      if (priceTimestamp && Number.isFinite(ts)) parts.push(`updated ${new Date(ts).toISOString().replace("T", " ").slice(0, 16)} UTC`);
      reasons.push(`Price source: ${parts.join(", ")}`);
    }
  }
  if (input.reliability.n !== null) {
    reasons.push(`Past results (${input.reliability.label}): ${input.reliability.n} graded picks${input.reliability.hitRate !== null ? `, ${(input.reliability.hitRate * 100).toFixed(1)}% won` : ""}`);
  }
  if (input.reliability.level === "weak") risks.push("This pick type has only limited past evidence");
  if (input.reliability.level === "untested") risks.push("This pick type has not been tested on new data yet");
  if (flags.includes("gap-unvalidated")) risks.push("The boost for missing teammates is not proven yet and is not counted as an advantage");
  if (input.injuryStatus && input.injuryStatus !== "available") risks.push(`Player is listed as ${input.injuryStatus}`);
  if (uncertainty >= 0.06) risks.push(`Our estimate is uncertain by about ±${(uncertainty * 100).toFixed(1)}%`);
  if (!qualityOk) risks.push("Some data is missing");
  if (!priceVerified && odds !== null && !priceStale && !priceOutOfRange && !providerMissing && !implausibleGap && input.dataQuality < 0.65) {
    risks.push("Price not fully verified because some data is missing");
  }
  if (flags.includes("line-moving-with-model")) reasons.push("Market line has been moving in the same direction as the model");
  for (const f of flags) if (!f.startsWith("gap-") && f !== "line-moving-with-model" && f.includes("-")) risks.push(f.replace(/-/g, " "));

  const kellyCap = underdog ? 0.02 : 0.05;
  const stakePct = decision === "STRONG" && odds !== null ? fractionalKelly(p, odds, 0.25, kellyCap) : 0;
  const kelly = decision === "STRONG" && odds !== null ? fractionalKelly(p, odds, 1, 1) : 0;
  const score = decision === "NO BET" || ev === null
    ? -1
    : ev * relScore * input.dataQuality - uncertainty * 0.5;

  return {
    id: input.id,
    sport: input.sport,
    league: input.league,
    kickoff: input.kickoff,
    match: input.match,
    player: input.player ?? null,
    market: input.market,
    selection: input.selection,
    rawProb: input.rawProb,
    calibratedProb: p,
    fairProb: fair,
    modelTrust,
    fairOdds: fairOdds(fair),
    odds,
    american: q?.american ?? null,
    provider: q?.provider ?? null,
    originalOdds: q?.original ?? null,
    quoteTimestamp: q?.timestamp ?? null,
    implied,
    marketProb,
    ev,
    edge,
    conservativeProb,
    conservativeEv,
    uncertainty,
    movement: { delta: q?.opening ? (implied !== null ? implied - (impliedProb(q.opening) ?? implied) : null) : null, direction: "unknown" },
    reliability: input.reliability,
    dataQuality: input.dataQuality,
    score,
    decision,
    kellyFraction: kelly,
    stakePct,
    reasons,
    risks,
    flags,
    injuryStatus: input.injuryStatus ?? null,
    gapLift: input.gapLift ?? null,
    underdog,
  };
}

export function rankOpportunities(list: Opportunity[]): Opportunity[] {
  const order: Record<Decision, number> = { STRONG: 0, POTENTIAL: 1, WATCHLIST: 2, "NO BET": 3 };
  return [...list].sort((a, b) => order[a.decision] - order[b.decision] || b.score - a.score || b.calibratedProb - a.calibratedProb);
}
