export type KeyName = "cloudflare" | "propline";

export interface KeyDates {
  cloudflare: string;
  propline: string;
}

export type ExpiryTone = "ok" | "warn" | "error" | "info";

export interface ExpiryStatus {
  key: KeyName | null;
  label: string;
  days: number | null;
  tone: ExpiryTone;
}

export const KEY_LABELS: Record<KeyName, string> = {
  cloudflare: "Cloudflare deploy token",
  propline: "PropLine API key",
};

export function emptyKeyDates(): KeyDates {
  return { cloudflare: "", propline: "" };
}

export function cleanKeyDates(value: unknown): KeyDates {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const valid = (raw: unknown) => {
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
    const ms = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(ms) ? raw : "";
  };
  return { cloudflare: valid(source.cloudflare), propline: valid(source.propline) };
}

export function daysUntil(date: string, nowMs: number): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const target = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(target)) return null;
  const now = new Date(nowMs);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.ceil((target - today) / 86_400_000);
}

export function expiryStatus(dates: KeyDates, nowMs: number): ExpiryStatus {
  const parsed = (Object.keys(KEY_LABELS) as KeyName[])
    .map((key) => ({ key, date: dates[key], days: daysUntil(dates[key], nowMs) }))
    .filter((entry): entry is { key: KeyName; date: string; days: number } => entry.days !== null)
    .sort((a, b) => a.days - b.days);
  if (parsed.length === 0) {
    return { key: null, label: "Add expiry dates to get reminders.", days: null, tone: "info" };
  }
  const next = parsed[0];
  const label = KEY_LABELS[next.key];
  if (next.days < 0) {
    return { key: next.key, label: `${label} expired ${-next.days}d ago.`, days: next.days, tone: "error" };
  }
  if (next.days === 0) return { key: next.key, label: `${label} expires today.`, days: 0, tone: "warn" };
  if (next.days <= 14) return { key: next.key, label: `${label} expires in ${next.days}d.`, days: next.days, tone: "warn" };
  return { key: next.key, label: `${label} expires in ${next.days}d.`, days: next.days, tone: "ok" };
}
