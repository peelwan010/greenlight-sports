export type Verdict = "green" | "lean" | "neutral" | "trap" | "avoid";

export const pct = (x: number | null | undefined, digits = 0) =>
  x === null || x === undefined || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(digits)}%`;

export function americanToDecimal(american: string | number | null | undefined): number | null {
  if (american === null || american === undefined) return null;
  const s = String(american).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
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
