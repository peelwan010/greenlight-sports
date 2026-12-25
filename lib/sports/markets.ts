import type { ParsedOdds } from "../espn";
import { clamp } from "./ratings";
import type { MarketQuote, PickRecommendation } from "./types";

/** Convert ESPN's parsed bookmaker snapshot into the multi-sport market view. No price is ever synthesised. */
export function toMarketQuote(parsed: ParsedOdds | null): MarketQuote | null {
  if (!parsed) return null;
  const hasAny =
    parsed.home !== null ||
    parsed.away !== null ||
    parsed.draw !== null ||
    parsed.overOdds !== null ||
    parsed.underOdds !== null ||
    parsed.spreadHomeOdds !== null ||
    parsed.spreadAwayOdds !== null;
  if (!hasAny) return null;
  return {
    provider: parsed.provider,
    bookCount: parsed.bookCount ?? 1,
    moneyline: { home: parsed.home, away: parsed.away, draw: parsed.draw },
    spread: {
      homeLine: parsed.spreadHomeLine,
      home: parsed.spreadHomeOdds,
      awayLine: parsed.spreadAwayLine,
      away: parsed.spreadAwayOdds,
    },
    total: { line: parsed.totalLine, over: parsed.overOdds, under: parsed.underOdds },
    noVig: {
      home: parsed.best?.home?.noVigProb ?? null,
      draw: parsed.best?.draw?.noVigProb ?? null,
      away: parsed.best?.away?.noVigProb ?? null,
      over: parsed.best?.overOdds?.noVigProb ?? null,
      under: parsed.best?.underOdds?.noVigProb ?? null,
    },
    noVigSpread: {
      home: parsed.best?.spreadHomeOdds?.noVigProb ?? null,
      away: parsed.best?.spreadAwayOdds?.noVigProb ?? null,
    },
  };
}

/** Expected value per unit staked at decimal odds; `prob` is conditional on no push, a push returns the stake. */
export function expectedValue(prob: number, decimalOdds: number | null, pushProb = 0): number | null {
  if (decimalOdds === null || !(decimalOdds > 1)) return null;
  const push = Math.max(0, Math.min(1, pushProb));
  return (1 - push) * (prob * decimalOdds - 1);
}

export function pickConfidence(modelProb: number, marketProb: number | null, base: number, edge: number | null): number {
  const conviction = Math.abs(modelProb - 0.5) * 2 * 22;
  const agreement = edge === null ? 0 : clamp(edge, -0.15, 0.15) * 60;
  return Math.round(clamp(base + conviction + agreement, 35, 92));
}

interface CandidateInput {
  gameId: string;
  sport: PickRecommendation["sport"];
  league: string;
  gameName: string;
  startsAt: string;
  kind: PickRecommendation["kind"];
  selection: string;
  line: number | null;
  odds: number | null;
  /** Probability of winning given the bet does not push. */
  modelProb: number;
  marketProb: number | null;
  /** Chance the stake is returned on a whole-number line. */
  pushProb?: number | null;
  baseConfidence: number;
  reason: string;
  /** Minimum edge over the no-vig market price required to recommend a priced side. */
  minEdge?: number;
  /** Minimum model probability required when no verified market price exists. */
  minUnpricedProb?: number;
}

export function evaluateCandidate(c: CandidateInput): PickRecommendation | null {
  const pushProb = Math.max(0, Math.min(1, c.pushProb ?? 0));
  const marketBacked = c.odds !== null && c.marketProb !== null;
  const edge = marketBacked ? c.modelProb - (c.marketProb as number) : null;
  const ev = expectedValue(c.modelProb, c.odds, pushProb);
  if (marketBacked) {
    const minEdge = c.minEdge ?? 0.025;
    if ((edge as number) < minEdge || (ev !== null && ev < 0.015)) return null;
  } else {
    // Without a verified price we only surface a clearly strong model lean, labelled as such.
    const minProb = c.minUnpricedProb ?? 0.62;
    if (c.modelProb < minProb || c.baseConfidence < 55) return null;
  }
  const confidence = pickConfidence(c.modelProb, c.marketProb, c.baseConfidence, edge);
  if (confidence < 50) return null;
  return {
    id: `${c.gameId}:${c.kind}:${c.selection.replace(/\s+/g, "-").toLowerCase()}`,
    gameId: c.gameId,
    sport: c.sport,
    league: c.league,
    gameName: c.gameName,
    startsAt: c.startsAt,
    kind: c.kind,
    label: c.reason,
    selection: c.selection,
    line: c.line,
    odds: c.odds,
    modelProb: Math.round(c.modelProb * 1000) / 1000,
    marketProb: c.marketProb === null ? null : Math.round(c.marketProb * 1000) / 1000,
    pushProb: c.pushProb === null || c.pushProb === undefined ? null : Math.round(pushProb * 1000) / 1000,
    edgePct: edge === null ? null : Math.round(edge * 1000) / 10,
    confidence,
    reason: c.reason,
    marketBacked,
  };
}

/** Keep the strongest recommendation per market kind for a game, strongest first. */
export function finalizePicks(candidates: (PickRecommendation | null)[]): PickRecommendation[] {
  const valid = candidates.filter((c): c is PickRecommendation => c !== null);
  const byKind = new Map<string, PickRecommendation>();
  for (const p of valid) {
    const key = `${p.gameId}:${p.kind}`;
    const existing = byKind.get(key);
    if (!existing) {
      byKind.set(key, p);
      continue;
    }
    const score = (x: PickRecommendation) => (x.marketBacked ? 100 : 0) + (x.edgePct ?? 0) + x.confidence + x.modelProb * 40;
    if (score(p) > score(existing)) byKind.set(key, p);
  }
  return [...byKind.values()].sort((a, b) => pickScore(b) - pickScore(a));
}

export function pickScore(p: PickRecommendation): number {
  const edge = p.edgePct ?? 0;
  return p.confidence + edge * 2 + (p.marketBacked ? 8 : 0);
}

export function rankTopPicks(picks: PickRecommendation[], limit = 8): PickRecommendation[] {
  return [...picks].sort((a, b) => pickScore(b) - pickScore(a)).slice(0, limit);
}
