const DEFAULT_RETRY_DELAYS_MS = [500];
const REQUEST_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch a JSON board from an API route, retrying transient failures (edge 503,
 * origin 5xx, network errors) so the page recovers without a reload.
 */
const MEMO_TTL_MS = 10_000;
const memo = new Map<string, { at: number; data: unknown }>();

export async function fetchBoard<T>(url: string, delays: number[] = DEFAULT_RETRY_DELAYS_MS): Promise<T> {
  const useMemo = typeof window !== "undefined" && !url.includes("force=1");
  if (useMemo) {
    const hit = memo.get(url);
    if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.data as T;
  }
  let lastError: unknown = new Error("Could not load the board");
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
      });
      if (!res.ok) {
        let detail = "";
        try {
          const body = (await res.json()) as { error?: unknown };
          if (body && typeof body.error === "string" && body.error) detail = body.error;
        } catch {
          // non-JSON error body (for example an edge 503 page)
        }
        throw new Error(detail || (res.status === 503 ? "The server is temporarily unavailable. Retrying…" : `Request failed (${res.status})`));
      }
      const data = (await res.json()) as T & { error?: unknown };
      if (data && typeof data === "object" && "error" in data && data.error) throw new Error(String(data.error));
      if (useMemo) memo.set(url, { at: Date.now(), data });
      return data;
    } catch (e) {
      lastError = e;
      if (attempt < delays.length) await sleep(delays[attempt]);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not load the board");
}
