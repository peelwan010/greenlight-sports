export type Verdict = "green" | "lean" | "neutral" | "trap" | "avoid";

export const pct = (x: number | null | undefined, digits = 0) =>
  x === null || x === undefined || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(digits)}%`;

export type OddsFormat = "american" | "decimal" | "auto";

/**
 * Convert a provider odds value to decimal odds using the provider's format.
 * American values are either signed (+150, -110) or unsigned numbers of 100 or more.
 * Values already in decimal form (for example 2.10 or 351.00) are returned unchanged
 * instead of being converted a second time.
 */
export function oddsToDecimal(raw: string | number | null | undefined, format: OddsFormat = "auto"): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const upper = text.toUpperCase();
  if (upper === "EVEN" || upper === "EV" || upper === "EVENMONEY") return 2;
  const n = Number(text);
  if (!Number.isFinite(n) || n === 0) return null;
  const signed = /^[+-]/.test(text);
  const americanLike = Math.abs(n) >= 100 && (format === "american" || signed);
  if (americanLike) return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  if (format === "american" && signed) return null;
  return n > 1 ? n : null;
}

export function americanToDecimal(american: string | number | null | undefined): number | null {
  return oddsToDecimal(american, "american");
}

export function impliedFromAmerican(american: string | number | null | undefined): number | null {
  const dec = americanToDecimal(american);
  return dec ? 1 / dec : null;
}

export function decimalToAmerican(dec: number | null | undefined): string {
  if (!dec || dec <= 1) return "—";
  const a = dec >= 2 ? Math.round((dec - 1) * 100) : -Math.round(100 / (dec - 1));
  return a > 0 ? `+${a}` : `${a}`;
}

export const IST_TIME_ZONE = "Asia/Kolkata";

export function formatKickoff(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: IST_TIME_ZONE,
    }).format(d) + " IST";
  } catch {
    return iso.slice(0, 16).replace("T", " ") + " IST";
  }
}

export function formatDateUTC(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

export function formatTimeIST(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: IST_TIME_ZONE }).format(d) + " IST";
  } catch {
    return "";
  }
}

export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface SeasonStat {
  season: string;
  hits: number;
  n: number;
  rate: number;
}

export function formatSeasonHistory(seasons: SeasonStat[] | null | undefined): string | null {
  if (!seasons || seasons.length === 0) return null;
  return seasons.map((s) => `${s.season}: ${pct(s.rate)} (${s.hits}/${s.n})`).join(" · ");
}

export function combinedHitRate(seasons: SeasonStat[] | null | undefined): { rate: number; hits: number; n: number } | null {
  if (!seasons || seasons.length === 0) return null;
  const hits = seasons.reduce((sum, s) => sum + s.hits, 0);
  const n = seasons.reduce((sum, s) => sum + s.n, 0);
  if (n === 0) return null;
  return { rate: hits / n, hits, n };
}

/** Plain-English explanation for any priced or model-only selection. */
export function plainSelectionReason(s: {
  label: string;
  prob: number;
  odds: number | null;
  implied: number | null;
  edge: number | null;
}): string {
  const prob = pct(s.prob);
  if (s.odds === null) {
    return `The model gives ${s.label} a ${prob} chance. No verified bookmaker price is attached, so this stays a model view.`;
  }
  if (s.implied === null) {
    return `The model gives ${s.label} a ${prob} chance at ${s.odds.toFixed(2)} odds.`;
  }
  const diff = (s.prob - s.implied) * 100;
  if (diff > 0.05) {
    return `The model gives ${s.label} a ${prob} chance against ${pct(s.implied)} implied by ${s.odds.toFixed(2)} odds — about ${diff.toFixed(1)} points of edge.`;
  }
  if (diff < -0.05) {
    return `The model gives ${s.label} a ${prob} chance, below the ${pct(s.implied)} implied by ${s.odds.toFixed(2)} odds, so there is no edge.`;
  }
  return `The model gives ${s.label} a ${prob} chance, in line with the ${pct(s.implied)} implied by ${s.odds.toFixed(2)} odds.`;
}

/** Plain-English explanation for a player prop selection. */
export function plainPropReason(p: {
  statLabel: string;
  side: string;
  line: number;
  mu: number;
  prob: number;
  hitSeason?: { hits: number; n: number; rate: number } | null;
  hitLast10?: { hits: number; n: number; rate: number } | null;
  gapNote?: string;
}): string {
  const dir = p.side === "under" ? "under" : "over";
  const base = `Model projects ${p.mu.toFixed(1)} ${p.statLabel} — a ${pct(p.prob)} chance of going ${dir} ${p.line}.`;
  const season = p.hitSeason && p.hitSeason.n > 0
    ? ` Went ${dir} in ${pct(p.hitSeason.rate)} of ${p.hitSeason.n} games this season.`
    : "";
  const recent = p.hitLast10 && p.hitLast10.n > 0
    ? ` Last 10: ${pct(p.hitLast10.rate)}.`
    : "";
  return `${base}${season}${recent}${p.gapNote ? ` ${p.gapNote}` : ""}`;
}
