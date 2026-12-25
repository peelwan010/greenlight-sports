import { clamp } from "./math";
import { powerNoVig } from "./odds";

export type GapSide = "over" | "under" | "home" | "away" | "draw";

export interface BuyTargetSide {
  side: "over" | "under";
  line: number;
  minOdds: number;
  modelPct: number;
  conservativePct: number;
  ev: number;
  edge: number;
}

export interface BuyTarget {
  stat: string;
  statLabel: string;
  over: BuyTargetSide | null;
  under: BuyTargetSide | null;
  text: string;
  skip: boolean;
}

export interface BuyTargetInput {
  stat?: string;
  statLabel?: string;
  mu: number;
  sd: number;
  uncertainty?: number;
  minOdds?: number;
  minProb?: number;
  minLineGap?: number;
}

export function normCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

export function normInv(p: number): number {
  const target = clamp(p, 1e-6, 1 - 1e-6);
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (normCdf(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function overProbability(mu: number, sd: number, line: number): number {
  const sigma = Math.max(sd, 0.05);
  return 1 - normCdf((line - mu) / sigma);
}

export function underProbability(mu: number, sd: number, line: number): number {
  const sigma = Math.max(sd, 0.05);
  return normCdf((line - mu) / sigma);
}

export function marketPairNoVig(overOdds: number | null | undefined, underOdds: number | null | undefined): {
  over: number;
  under: number;
} | null {
  const o = Number(overOdds);
  const u = Number(underOdds);
  if (!Number.isFinite(o) || !Number.isFinite(u) || o <= 1 || u <= 1) return null;
  const p = powerNoVig([o, u]);
  if (!p || p[0] === null || p[1] === null) return null;
  return { over: p[0], under: p[1] };
}

/**
 * Builds a conservative watch line from the model mean minus/plus its uncertainty.
 * Lines sit at least `minLineGap` away from the projection and need at least
 * `minProb` probability after shrinking the mean by the uncertainty.
 */
export function buildBuyTarget(input: BuyTargetInput): BuyTarget {
  const stat = input.stat ?? "total";
  const statLabel = input.statLabel ?? stat;
  const mu = Number(input.mu);
  const sd = Math.max(0.05, Number(input.sd) || 0);
  const uncertainty = Math.max(0, input.uncertainty ?? Math.max(0.35, 0.18 * sd));
  const minOdds = input.minOdds ?? 1.9;
  const minProb = clamp(input.minProb ?? 0.55, 0.5, 0.95);
  const minLineGap = input.minLineGap ?? 0.5;
  const sigma = Math.max(sd, 0.05);
  const z = normInv(minProb);

  const buildSide = (side: "over" | "under", line: number): BuyTargetSide | null => {
    if (!Number.isFinite(line) || line < 0.5) return null;
    const conservativeMean = side === "over" ? mu - uncertainty : mu + uncertainty;
    const conservativePct = side === "over" ? overProbability(conservativeMean, sigma, line) : underProbability(conservativeMean, sigma, line);
    if (conservativePct < minProb - 1e-9) return null;
    if (side === "over" && mu - line < minLineGap - 1e-9) return null;
    if (side === "under" && line - mu < minLineGap - 1e-9) return null;
    const modelPct = side === "over" ? overProbability(mu, sigma, line) : underProbability(mu, sigma, line);
    return {
      side,
      line,
      minOdds,
      modelPct,
      conservativePct,
      ev: conservativePct * minOdds - 1,
      edge: conservativePct - 1 / minOdds,
    };
  };

  const overBound = mu - uncertainty - z * sigma;
  const overLine = Math.floor(overBound - 0.5 + 1e-9) + 0.5;
  const underBound = mu + uncertainty + z * sigma;
  const underLine = Math.ceil(underBound - 0.5 - 1e-9) + 0.5;

  const over = Number.isFinite(mu) && Number.isFinite(sd) ? buildSide("over", overLine) : null;
  const under = Number.isFinite(mu) && Number.isFinite(sd) ? buildSide("under", underLine) : null;
  const parts: string[] = [];
  const oddsText = minOdds.toFixed(2);
  if (over) parts.push(`Over ${over.line} if offered at ${oddsText} or better`);
  if (under) parts.push(`Under ${under.line} if offered at ${oddsText} or better`);
  const text = parts.length ? `Watch: ${parts.join("; ")}.` : "SKIP";
  return { stat, statLabel, over, under, text, skip: !parts.length };
}

export interface ValueGap {
  id: string;
  sport: string;
  kind: "match" | "player" | "experimental";
  label: string;
  match: string;
  gameId?: string;
  playerId?: string;
  playerName?: string;
  team?: string;
  opp?: string;
  stat: string;
  statLabel: string;
  line: number;
  side: GapSide;
  odds: number | null;
  bookmaker: string | null;
  bookCount: number;
  modelPct: number;
  marketPct: number | null;
  edge: number | null;
  ev: number | null;
  quoteAgeSec: number | null;
  quoteAt: string | null;
  live: boolean;
  experimental: boolean;
  note?: string;
  buyTarget?: string;
  score?: string;
  clock?: string;
  dataAgeSec?: number | null;
  source?: string;
}

export interface MissReason {
  reason: string;
  count: number;
  examples?: string[];
}

export interface SourceCoverage {
  source: string;
  sport: string;
  ok: boolean;
  requests?: number;
  marketsFound: number;
  linesFound: number;
  players: number;
  gamesCovered?: number;
  missing: MissReason[];
  error?: string | null;
  ageSec?: number | null;
  live?: boolean;
}

export interface SportCoverage {
  sport: string;
  generatedAt: string;
  playersProjected: number;
  linesFound: number;
  linesMissed: number;
  sources: SourceCoverage[];
  playerCoverage?: {
    projected: number;
    withLines: number;
    withoutLines: number;
    reasons: MissReason[];
  };
  matchCoverage?: {
    games: number;
    withLines: number;
    withoutLines: number;
    reasons: MissReason[];
  };
}

export function addMiss(list: MissReason[], reason: string, example?: string): void {
  const existing = list.find((m) => m.reason === reason);
  if (existing) {
    existing.count += 1;
    if (example && (existing.examples?.length ?? 0) < 3 && !existing.examples?.includes(example)) existing.examples?.push(example);
  } else {
    list.push({ reason, count: 1, examples: example ? [example] : [] });
  }
}

export function mergeCoverageSources(sources: SourceCoverage[]): SourceCoverage[] {
  const map = new Map<string, SourceCoverage>();
  for (const s of sources) {
    const key = `${s.source}:${s.sport}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...s, missing: s.missing.map((m) => ({ ...m, examples: [...(m.examples ?? [])] })) });
      continue;
    }
    prev.ok = prev.ok || s.ok;
    prev.requests = (prev.requests ?? 0) + (s.requests ?? 0);
    prev.marketsFound += s.marketsFound;
    prev.linesFound += s.linesFound;
    prev.players = Math.max(prev.players, s.players);
    prev.gamesCovered = Math.max(prev.gamesCovered ?? 0, s.gamesCovered ?? 0);
    prev.error = s.error ?? prev.error;
    prev.ageSec = s.ageSec !== null && s.ageSec !== undefined ? Math.min(prev.ageSec ?? Number.MAX_SAFE_INTEGER, s.ageSec) : prev.ageSec;
    for (const m of s.missing) {
      for (let i = 0; i < m.count; i++) addMiss(prev.missing, m.reason, m.examples?.[0]);
    }
  }
  return [...map.values()];
}

export function gapEdgePct(gap: Pick<ValueGap, "modelPct" | "marketPct">): number | null {
  if (gap.marketPct === null) return null;
  return gap.modelPct - gap.marketPct;
}

export function rankValueGaps(gaps: ValueGap[]): ValueGap[] {
  return [...gaps].sort((a, b) => {
    const ea = a.edge ?? -9;
    const eb = b.edge ?? -9;
    if (Math.abs(eb - ea) > 1e-6) return eb - ea;
    const va = a.ev ?? -9;
    const vb = b.ev ?? -9;
    if (Math.abs(vb - va) > 1e-6) return vb - va;
    return a.id.localeCompare(b.id);
  });
}

export function formatAgeSec(ageSec: number | null | undefined): string {
  if (ageSec === null || ageSec === undefined || !Number.isFinite(ageSec)) return "age unknown";
  if (ageSec < 60) return `${Math.round(ageSec)}s ago`;
  if (ageSec < 3600) return `${Math.round(ageSec / 60)}m ago`;
  return `${(ageSec / 3600).toFixed(1)}h ago`;
}
