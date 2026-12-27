import type { Verdict } from "./format";

export type PickTier = "BEST" | "MID" | "WEAK";

/** A green pick needs a real bookmaker price quoted within this window. */
export const PICK_PRICE_MAX_AGE_MS = 30 * 60_000;

export const TIER_LABEL: Record<PickTier, string> = { BEST: "Best", MID: "Mid", WEAK: "Weak" };

/** Existing palette: best stays green, mid uses the lean pill, weak uses the neutral pill. */
export const TIER_PILL_CLASS: Record<PickTier, string> = {
  BEST: "pill pill-green",
  MID: "pill pill-lean",
  WEAK: "pill pill-neutral",
};

/** Edge is model % minus the no-vig market %; without a real price and a no-vig chance there is no edge. */
export function pickEdge(
  prob: number | null | undefined,
  odds: number | null | undefined,
  noVigProb?: number | null,
): number | null {
  if (prob == null || !Number.isFinite(prob)) return null;
  if (odds == null || !Number.isFinite(odds) || odds <= 1) return null;
  if (noVigProb == null || !Number.isFinite(noVigProb) || noVigProb <= 0 || noVigProb >= 1) return null;
  return prob - noVigProb;
}

export function isFreshPrice(
  odds: number | null | undefined,
  quotedAt: string | number | null | undefined,
  nowMs: number,
  maxAgeMs: number = PICK_PRICE_MAX_AGE_MS,
): boolean {
  if (odds == null || !Number.isFinite(odds) || odds <= 1) return false;
  if (quotedAt == null || quotedAt === "") return false;
  const t = typeof quotedAt === "number" ? quotedAt : Date.parse(quotedAt);
  if (!Number.isFinite(t)) return false;
  const age = nowMs - t;
  return age >= -5 * 60_000 && age <= maxAgeMs;
}

/** Green is only allowed with a verified, real and fresh bookmaker price. */
export function hasFreshRealPrice(args: {
  odds: number | null | undefined;
  verified: boolean | null | undefined;
  quotedAt: string | number | null | undefined;
  nowMs: number;
  maxAgeMs?: number;
}): boolean {
  return args.verified === true && isFreshPrice(args.odds, args.quotedAt, args.nowMs, args.maxAgeMs);
}

/** Downgrade a green verdict that lacks a verified fresh price to lean. */
export function requireFreshPriceForGreen(verdict: Verdict, args: {
  odds: number | null | undefined;
  verified: boolean | null | undefined;
  quotedAt: string | number | null | undefined;
  nowMs: number;
  maxAgeMs?: number;
}): Verdict {
  if (verdict !== "green") return verdict;
  return hasFreshRealPrice(args) ? verdict : "lean";
}

/** Tier a green pick by its edge over the market price, never by raw chance. */
export function tierForEdge(edge: number | null | undefined): PickTier {
  const e = edge ?? Number.NEGATIVE_INFINITY;
  if (e >= 0.06) return "BEST";
  if (e >= 0.03) return "MID";
  return "WEAK";
}

export function sortByEdgeDesc<T>(items: T[], edgeOf: (item: T) => number | null | undefined): T[] {
  return [...items].sort((a, b) => (edgeOf(b) ?? Number.NEGATIVE_INFINITY) - (edgeOf(a) ?? Number.NEGATIVE_INFINITY));
}
