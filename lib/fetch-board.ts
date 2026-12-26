const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 3000];
const REQUEST_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MEMO_TTL_MS = 10_000;
const CACHE_BUCKET_MS = 10_000;
const memo = new Map<string, { at: number; data: unknown }>();
let forceSeq = 0;

export interface FetchBoardOptions {
  memoTtlMs?: number;
  cacheBucketMs?: number;
  timeoutMs?: number;
}

/** ISO timestamp of the saved snapshot that produced this response, at any age. */
export function snapshotAtOf(res: Response): string | null {
  const at = res.headers.get("x-gl-snapshot-at") || "";
  return Date.parse(at) ? at : null;
}

export function snapshotStaleAt(res: Response): string | null {
  if ((res.headers.get("x-gl-stale") || "") !== "1") return null;
  return snapshotAtOf(res);
}

export function isStaleBoard(board: unknown): boolean {
  return typeof (board as { __staleSnapshotAt?: unknown } | null)?.__staleSnapshotAt === "string";
}

export function snapshotTimeOf(board: unknown): string | null {
  const b = board as { __snapshotAt?: unknown; __staleSnapshotAt?: unknown } | null;
  if (typeof b?.__snapshotAt === "string" && Date.parse(b.__snapshotAt)) return b.__snapshotAt;
  if (typeof b?.__staleSnapshotAt === "string" && Date.parse(b.__staleSnapshotAt)) return b.__staleSnapshotAt;
  return null;
}

export function formatAge(snapshotAt: string, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.round((nowMs - Date.parse(snapshotAt)) / 1000));
  if (secs < 60) return secs <= 5 ? "just now" : `${secs} sec ago`;
  const mins = Math.max(1, Math.round(secs / 60));
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours < 24) return rest ? `${hours} h ${rest} min ago` : `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

const ODDS_KEYS = new Set([
  "odds",
  "bestOdds",
  "overOdds",
  "underOdds",
  "homeOdds",
  "awayOdds",
  "drawOdds",
  "bookOdds",
  "price",
  "prices",
  "bookmaker",
  "bookmakers",
  "books",
  "moneyline",
  "quoteAgeSec",
  "quoteRetrievedAt",
]);

function scrubOdds(value: unknown, depth = 0): unknown {
  if (depth > 12 || value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubOdds(item, depth + 1));
  const out = value as Record<string, unknown>;
  for (const key of Object.keys(out)) {
    const child = out[key];
    if (key === "picks" || key === "topPicks" || key === "opportunities" || key === "watchlist") {
      out[key] = [];
    } else if (key === "topMarket") {
      out[key] = null;
    } else if (ODDS_KEYS.has(key)) {
      out[key] = null;
    } else if (child && typeof child === "object") {
      scrubOdds(child, depth + 1);
    }
  }
  return out;
}

/**
 * Strip live money information and in-play state from a board served from an
 * old snapshot: prices, picks and live scores older than the freshness window
 * can be badly wrong, so the UI hides them and keeps the schedule and results.
 */
export function redactStaleBoard<T>(board: T): T {
  if (!board || typeof board !== "object") return board;
  const b = board as Record<string, unknown>;
  const isLiveBoard =
    typeof b.fetchedAt === "string" &&
    Array.isArray(b.providers) &&
    Array.isArray(b.football) &&
    Array.isArray(b.basketball);
  if (isLiveBoard) {
    for (const key of ["football", "basketball", "mlb", "tennis"]) {
      if (Array.isArray(b[key])) b[key] = [];
    }
    b.expiredLiveHidden = true;
    return board;
  }
  return scrubOdds(board) as T;
}

function withCacheKey(url: string, cacheBucketMs: number): string {
  const parsed = new URL(url, "http://local");
  const forced = parsed.searchParams.get("force") === "1";
  parsed.searchParams.set("_cb", forced ? `${Date.now()}-${++forceSeq}` : String(Math.floor(Date.now() / cacheBucketMs)));
  return url.startsWith("http") ? parsed.toString() : `${parsed.pathname}${parsed.search}`;
}

export async function fetchBoard<T>(
  url: string,
  delays: number[] = DEFAULT_RETRY_DELAYS_MS,
  options: FetchBoardOptions = {},
): Promise<T> {
  const memoTtlMs = options.memoTtlMs ?? MEMO_TTL_MS;
  const useMemo = typeof window !== "undefined" && !url.includes("force=1") && memoTtlMs > 0;
  if (useMemo) {
    const hit = memo.get(url);
    if (hit && Date.now() - hit.at < memoTtlMs) return hit.data as T;
  }
  const requestUrl = withCacheKey(url, options.cacheBucketMs ?? CACHE_BUCKET_MS);
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let lastError: unknown = new Error("Could not load the board");
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetch(requestUrl, {
        cache: "no-store",
        signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (!res.ok) {
        let detail = "";
        try {
          const body = (await res.json()) as { error?: unknown };
          if (body && typeof body.error === "string" && body.error) detail = body.error;
        } catch {
          // non-JSON error body (for example an edge 503 page)
        }
        throw new Error(
          detail || (res.status === 503 ? "The snapshot is still being prepared. Retrying…" : `Request failed (${res.status})`),
        );
      }
      const data = (await res.json()) as T & {
        error?: unknown;
        __snapshotAt?: string;
        __staleSnapshotAt?: string;
      };
      if (data && typeof data === "object" && "error" in data && data.error) throw new Error(String(data.error));
      const snapshotAt = snapshotAtOf(res);
      if (data && typeof data === "object") {
        if (snapshotAt) data.__snapshotAt = snapshotAt;
        const staleAt = snapshotStaleAt(res);
        if (staleAt) {
          data.__staleSnapshotAt = staleAt;
          redactStaleBoard(data);
        }
      }
      if (useMemo) memo.set(url, { at: Date.now(), data });
      return data;
    } catch (e) {
      lastError = e;
      if (attempt < delays.length) await sleep(delays[attempt]);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not load the board");
}
