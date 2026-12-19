import { expectedValue, fairOdds, fractionalKelly, impliedProb, probabilityUncertainty, type MovementDirection } from "./odds";

export type Decision = "BET" | "LEAN" | "NO BET";
export type ReliabilityLevel = "validated" | "weak" | "untested" | "none";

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
  opening?: number | null;
  bookCount?: number;
}

export interface OpportunityInput {
  id: string;
  sport: "football" | "basketball";
  league: string;
  kickoff: string;
  match: string;
  player?: string | null;
  market: string;
  selection: string;
  rawProb: number;
  calibratedProb: number;
  quote: MarketQuote | null;
  reliability: Reliability;
  dataQuality: number;
  flags?: string[];
  injuryStatus?: string | null;
  gapLift?: number | null;
}

export interface Opportunity {
  id: string;
  sport: "football" | "basketball";
  league: string;
  kickoff: string;
  match: string;
  player: string | null;
  market: string;
  selection: string;
  rawProb: number;
  calibratedProb: number;
  fairProb: number;
  fairOdds: number | null;
  odds: number | null;
  american: string | null;
  provider: string | null;
  implied: number | null;
  ev: number | null;
  edge: number | null;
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
}

const HARD_FLAGS = new Set(["untested-market", "gap-unvalidated", "missing-ratings", "missing-squad", "model-unvalidated"]);

const RELIABILITY_WEIGHT: Record<ReliabilityLevel, number> = { validated: 1, weak: 0.6, untested: 0.25, none: 0 };

/**
 * Shared decision rule for every selection shown in the app.
 * A BET needs a real price, an edge over the price-implied probability larger
 * than half the estimation uncertainty, EV of at least +2.5%, a validated or
 * weak historical record, data quality of at least 50%, and no hard flag.
 * A smaller positive edge is LEAN. No price means NO BET (projection only).
 */
export function evaluateOpportunity(input: OpportunityInput): Opportunity {
  const q = input.quote;
  const odds = q?.best ?? null;
  const implied = impliedProb(odds);
  const p = Math.max(0, Math.min(1, input.calibratedProb));
  const fair = q ? p : input.calibratedProb;
  const ev = odds !== null ? expectedValue(p, odds) : null;
  const edge = implied !== null ? p - implied : null;
  const uncertainty = probabilityUncertainty(p, input.reliability.n);
  const flags = input.flags ?? [];
  const reasons: string[] = [];
  const risks: string[] = [];

  const hard = flags.some((f) => HARD_FLAGS.has(f));
  const qualityOk = input.dataQuality >= 0.5;
  const relScore = RELIABILITY_WEIGHT[input.reliability.level];
  const sufficientEdge = edge !== null && odds !== null && ev !== null
    && edge > Math.max(0.02, uncertainty * 0.5)
    && ev >= 0.025;

  let decision: Decision = "NO BET";
  if (odds === null) {
    reasons.push("No real price for this selection, so value cannot be measured");
  } else if (hard) {
    risks.push("Model input for this market is untested or incomplete");
  } else if (!qualityOk) {
    risks.push("Data quality below the threshold for a recommendation");
  } else if (input.reliability.level === "none" || input.reliability.level === "untested") {
    risks.push("No validated historical track record for this market");
  } else if (sufficientEdge) {
    decision = "BET";
  } else if (ev !== null && ev > 0 && edge !== null && edge > uncertainty * 0.25) {
    decision = "LEAN";
  } else {
    reasons.push("Best available price does not beat the fair probability by enough");
  }

  if (odds !== null && implied !== null) {
    reasons.push(`Best price ${odds.toFixed(2)} implies ${(implied * 100).toFixed(1)}%; fair estimate ${(p * 100).toFixed(1)}%`);
    if (ev !== null) reasons.push(`Priced at ${(ev * 100 >= 0 ? "better than" : "worse than")} the fair probability`);
  }
  if (input.reliability.n !== null) {
    reasons.push(`Historical ${input.reliability.label}: ${input.reliability.n} settled picks${input.reliability.hitRate !== null ? `, ${(input.reliability.hitRate * 100).toFixed(1)}% hit rate` : ""}`);
  }
  if (input.reliability.level === "weak") risks.push("Market has only weak historical validation");
  if (input.reliability.level === "untested") risks.push("Market is untested out of sample");
  if (flags.includes("gap-unvalidated")) risks.push("Usage-gap lift is not validated out of sample and is excluded from value");
  if (input.injuryStatus && input.injuryStatus !== "available") risks.push(`Player listed ${input.injuryStatus}`);
  if (uncertainty >= 0.06) risks.push(`High estimation uncertainty (±${(uncertainty * 100).toFixed(1)}%)`);
  if (!qualityOk) risks.push("Partial data");
  for (const f of flags) if (!f.startsWith("gap-") && f.includes("-")) risks.push(f.replace(/-/g, " "));

  const stakePct = decision === "BET" && odds !== null ? fractionalKelly(p, odds, 0.25, 0.05) : 0;
  const kelly = decision === "BET" && odds !== null ? fractionalKelly(p, odds, 1, 1) : 0;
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
    fairOdds: fairOdds(fair),
    odds,
    american: q?.american ?? null,
    provider: q?.provider ?? null,
    implied,
    ev,
    edge,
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
  };
}

export function rankOpportunities(list: Opportunity[]): Opportunity[] {
  const order: Record<Decision, number> = { BET: 0, LEAN: 1, "NO BET": 2 };
  return [...list].sort((a, b) => order[a.decision] - order[b.decision] || b.score - a.score || b.calibratedProb - a.calibratedProb);
}
