import { americanToDecimal } from "./format";
import type { BballStat, PlayerMarket } from "./basketball";
import { resolveLedgerDb, type D1Like } from "./ledger-store";

export const PROPLINE_BASE = "https://api.prop-line.com/v1";
export const PROPLINE_MARKETS = [
  "player_points",
  "player_rebounds",
  "player_assists",
  "player_threes",
  "player_points_rebounds_assists",
] as const;

const CACHE_TTL_MS = 120_000;

const MARKET_TO_STAT: Record<string, BballStat> = {
  player_points: "pts",
  player_rebounds: "reb",
  player_assists: "ast",
  player_threes: "tpm",
  player_points_rebounds_assists: "pra",
};

export interface ProplineSnapshot {
  markets: PlayerMarket[];
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
}

const DAILY_REQUEST_GUARD = 900;
const FAILURE_BACKOFF_MS = 30_000;

let cache: { at: number; snapshot: ProplineSnapshot } | null = null;
let inFlightUntil = 0;
let failureUntil = 0;
let quota = { day: "", used: 0 };
let quotaScope: "shared" | "process" = "process";

export function clearProplineCache(): void {
  cache = null;
  inFlightUntil = 0;
  failureUntil = 0;
  quota = { day: "", used: 0 };
  quotaScope = "process";
}

export function proplineQuota(nowMs: number = Date.now()): { day: string; used: number; limit: number } {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return { day, used: quota.day === day ? quota.used : 0, limit: DAILY_REQUEST_GUARD };
}

/** "shared" when the last reservation used the D1 counter; "process" is the per-instance fallback. */
export function proplineQuotaScope(): "shared" | "process" {
  return quotaScope;
}

/**
 * Reserve one daily provider request. When the D1 LEDGER binding is available the
 * increment is a single atomic upsert in the shared provider_quota table, so
 * separate Worker instances and simultaneous requests cannot bypass the guard.
 * Without D1 (tests, plain Node) or if the migration is missing, falls back to
 * the conservative per-process counter.
 */
export async function reserveProplineQuota(
  db: D1Like | null,
  nowMs: number = Date.now(),
): Promise<{ allowed: boolean; used: number; shared: boolean }> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  if (db) {
    try {
      const res = await db
        .prepare(
          `INSERT INTO provider_quota (provider, day, used, updated_at)
           VALUES ('propline', ?, 1, ?)
           ON CONFLICT(provider, day) DO UPDATE SET used = used + 1, updated_at = excluded.updated_at
           WHERE used < ?
           RETURNING used`,
        )
        .bind(day, new Date(nowMs).toISOString(), DAILY_REQUEST_GUARD)
        .all();
      const row = res.results?.[0] as { used?: number } | undefined;
      if (row && typeof row.used === "number") {
        quota = { day, used: row.used };
        quotaScope = "shared";
        return { allowed: true, used: row.used, shared: true };
      }
      const cur = (await db
        .prepare(`SELECT used FROM provider_quota WHERE provider = 'propline' AND day = ?`)
        .bind(day)
        .first()) as { used?: number } | null;
      const used = Number(cur?.used ?? DAILY_REQUEST_GUARD);
      quota = { day, used };
      quotaScope = "shared";
      return { allowed: false, used, shared: true };
    } catch {
      // D1 unavailable or provider_quota not migrated yet: use the process-local guard.
    }
  }
  if (quota.day !== day) quota = { day, used: 0 };
  quotaScope = "process";
  if (quota.used >= DAILY_REQUEST_GUARD) return { allowed: false, used: quota.used, shared: false };
  quota.used += 1;
  return { allowed: true, used: quota.used, shared: false };
}

export function proplineApiKey(): string {
  return process.env.PROPLINE_API_KEY?.trim() || "";
}

function normalizePlayerId(raw: unknown): string {
  return String(raw ?? "").replace(/^nba:/i, "").trim();
}

function parsePrice(raw: unknown): number | null {
  const value = americanToDecimal(raw as string | number | null | undefined);
  return value && Number.isFinite(value) && value > 1 ? Math.round(value * 1000) / 1000 : null;
}

function samePoint(a: unknown, b: unknown): boolean {
  return typeof a === "number" && typeof b === "number" && Number.isFinite(a) && a === b;
}

/** Parse real PropLine NBA odds. Milestone markets and incomplete pairs are excluded. */
export function parseProplineOdds(payload: unknown, retrievedAt: string = new Date().toISOString()): PlayerMarket[] {
  if (!Array.isArray(payload)) return [];
  const markets: PlayerMarket[] = [];
  for (const event of payload as any[]) {
    const matchId = String(event?.id ?? "");
    if (!matchId) continue;
    for (const book of event?.bookmakers ?? []) {
      const bookmaker = String(book?.title ?? book?.key ?? "").trim();
      if (!bookmaker) continue;
      for (const market of book?.markets ?? []) {
        const stat = MARKET_TO_STAT[String(market?.key ?? "")];
        if (!stat) continue;
        if (market?.line_type !== "main" && market?.line_type !== "alternate") continue;
        if (market?.suspended_at) continue;
        const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
        const over = outcomes.find((o: any) => String(o?.name ?? "").toLowerCase() === "over");
        const under = outcomes.find((o: any) => String(o?.name ?? "").toLowerCase() === "under");
        if (!over || !under || !samePoint(over.point, under.point)) continue;
        const overOdds = parsePrice(over.price);
        const underOdds = parsePrice(under.price);
        if (overOdds === null || underOdds === null) continue;
        const playerName = String(over.description ?? under.description ?? market.description ?? "")
          .replace(/\s+(Points|Rebounds|Assists|Threes|3-Pointers Made|Pts \+ Reb \+ Ast)$/i, "")
          .trim();
        const playerId = normalizePlayerId(over.player_id ?? under.player_id);
        if (!playerName && !playerId) continue;
        markets.push({
          playerId,
          playerName,
          matchId,
          stat,
          line: over.point,
          overOdds,
          underOdds,
          bookmaker,
          source: "PropLine",
          providerTimestamp: String(book?.last_update ?? event?.last_update ?? "") || null,
          retrievedAt,
          eventHomeTeam: String(event?.home_team ?? ""),
          eventAwayTeam: String(event?.away_team ?? ""),
          commenceTime: String(event?.commence_time ?? ""),
        });
      }
    }
  }
  return markets;
}

/** Fetch PropLine NBA player odds with caching and last-good fallback on failure. */
export async function loadProplineNbaMarkets(force = false, nowMs: number = Date.now()): Promise<ProplineSnapshot> {
  if (!force && cache && nowMs - cache.at < CACHE_TTL_MS) return cache.snapshot;
  const failureSnapshot = (error: string): ProplineSnapshot =>
    cache ? { ...cache.snapshot, stale: true, error } : { markets: [], fetchedAt: null, stale: true, error };
  if (!force && failureUntil > nowMs) return failureSnapshot("PropLine temporarily paused after a failed request");
  const key = proplineApiKey();
  if (!key) return failureSnapshot("PropLine API key not configured");
  if (inFlightUntil > Date.now()) {
    const deadline = Date.now() + 12_000;
    while (inFlightUntil > Date.now() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (cache) return cache.snapshot;
    if (inFlightUntil > Date.now()) return failureSnapshot("PropLine request still in progress");
  }
  inFlightUntil = Date.now() + 12_500;
  const retrievedAt = new Date(nowMs).toISOString();
  // No shared in-flight promise: on Cloudflare Workers an I/O promise belongs to the
  // request that started it, and handing it to another request throws.
  try {
    const reservation = await reserveProplineQuota(await resolveLedgerDb(), nowMs);
    if (!reservation.allowed) return failureSnapshot("PropLine daily request guard reached");
    const url = `${PROPLINE_BASE}/sports/basketball_nba/odds?markets=${PROPLINE_MARKETS.join(",")}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`PropLine HTTP ${res.status}`);
    const payload = await res.json();
    const markets = parseProplineOdds(payload, retrievedAt);
    if (!markets.length) throw new Error("PropLine returned no exact player markets");
    const snapshot: ProplineSnapshot = { markets, fetchedAt: retrievedAt, stale: false, error: null };
    cache = { at: nowMs, snapshot };
    failureUntil = 0;
    return snapshot;
  } catch (e) {
    const message = e instanceof Error ? e.message : "PropLine request failed";
    failureUntil = nowMs + FAILURE_BACKOFF_MS;
    return failureSnapshot(message);
  } finally {
    inFlightUntil = 0;
  }
}
