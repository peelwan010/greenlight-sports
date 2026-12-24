import { espnCacheInfo } from "./espn";

export type RefreshStatus = "success" | "partial" | "failed";

export interface BoardRefresh {
  status: RefreshStatus;
  attemptedAt: string;
  lastSuccessAt: string | null;
}

export interface RefreshInput {
  url: string;
  /** Whether the request actually reached the provider for this URL (false when served from the 20s cache). */
  fresh: boolean;
}

/**
 * Summarise provider outcomes for one board build.
 * A provider that served a cached or previous snapshot never advances the last-success time.
 */
export function summariseRefresh(
  urls: string[],
  now: Date,
  freshUrls?: Set<string>,
  ignoredUrls?: Set<string>,
): BoardRefresh {
  const attemptedAt = now.toISOString();
  if (urls.length === 0) {
    return { status: "success", attemptedAt, lastSuccessAt: attemptedAt };
  }
  let fresh = 0;
  let stale = 0;
  let lastSuccess: number | null = null;
  for (const url of new Set(urls)) {
    if (ignoredUrls?.has(url)) continue;
    const info = espnCacheInfo(url);
    const isFresh = info.stale ? false : freshUrls ? freshUrls.has(url) : true;
    if (info.stale) stale += 1;
    else if (isFresh) fresh += 1;
    const at = info.lastGoodAt ? Date.parse(info.lastGoodAt) : NaN;
    if (Number.isFinite(at) && (lastSuccess === null || at > lastSuccess)) lastSuccess = at;
  }
  const status: RefreshStatus =
    stale === 0 ? "success" : fresh > 0 ? "partial" : "failed";
  return {
    status,
    attemptedAt,
    lastSuccessAt: lastSuccess !== null ? new Date(lastSuccess).toISOString() : null,
  };
}

export function combineRefresh(parts: (BoardRefresh | undefined | null)[], now: Date): BoardRefresh {
  const present = parts.filter((p): p is BoardRefresh => Boolean(p));
  const attemptedAt = now.toISOString();
  if (present.length === 0) return { status: "success", attemptedAt, lastSuccessAt: attemptedAt };
  const statuses = present.map((p) => p.status);
  const status: RefreshStatus =
    statuses.every((s) => s === "success")
      ? "success"
      : statuses.every((s) => s === "failed")
        ? "failed"
        : "partial";
  const times = present
    .map((p) => (p.lastSuccessAt ? Date.parse(p.lastSuccessAt) : NaN))
    .filter((n) => Number.isFinite(n));
  const lastSuccessAt = times.length ? new Date(Math.max(...times)).toISOString() : null;
  return { status, attemptedAt, lastSuccessAt };
}
