import type { BballStat, PlayerMarket } from "./basketball";
import { NBA_TEAM_NAMES, canonicalAbbr } from "./market-matching";

export const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";

export const KALSHI_NBA_SERIES: { ticker: string; stat: BballStat; label: string }[] = [
  { ticker: "KXNBAPTS", stat: "pts", label: "Points" },
  { ticker: "KXNBAREB", stat: "reb", label: "Rebounds" },
  { ticker: "KXNBAAST", stat: "ast", label: "Assists" },
  { ticker: "KXNBA3PT", stat: "tpm", label: "Threes" },
  { ticker: "KXNBAPRA", stat: "pra", label: "Pts + Reb + Ast" },
];

export interface KalshiDiagnostics {
  requests: number;
  found: number;
  parsed: number;
  skipped: Record<string, number>;
  error: string | null;
}

export interface KalshiSnapshot {
  markets: PlayerMarket[];
  diagnostics: KalshiDiagnostics;
  retrievedAt: string;
}

const CACHE_TTL_MS = 90_000;
const FETCH_TIMEOUT_MS = 12_000;
let cache: { at: number; snapshot: KalshiSnapshot } | null = null;
let inFlight: Promise<KalshiSnapshot> | null = null;
const failureUntil: Record<string, number> = {};

export function clearKalshiCache(): void {
  cache = null;
  inFlight = null;
  for (const key of Object.keys(failureUntil)) delete failureUntil[key];
}

function bumpSkip(skipped: Record<string, number>, reason: string, count = 1): void {
  skipped[reason] = (skipped[reason] ?? 0) + count;
}

function parsePriceCents(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) return null;
  return n;
}

function eventTeams(eventTicker: string): { home?: string; away?: string } {
  const tail = String(eventTicker ?? "").split("-").pop() ?? "";
  const rest = tail.replace(/^\d{2}[A-Z]{3}\d{2}/, "");
  const abbrs = Object.keys(NBA_TEAM_NAMES).sort((a, b) => b.length - a.length);
  for (const away of abbrs) {
    if (!rest.startsWith(away)) continue;
    const home = rest.slice(away.length);
    if (NBA_TEAM_NAMES[home]) {
      return { away: NBA_TEAM_NAMES[away], home: NBA_TEAM_NAMES[home] };
    }
  }
  return {};
}

function playerFromMarket(m: Record<string, unknown>): string {
  const raw = String(m.yes_sub_title ?? m.title ?? "");
  return raw.split(":")[0].trim();
}

export function parseKalshiMarkets(
  payload: unknown,
  series: { ticker: string; stat: BballStat; label: string },
  retrievedAt: string,
  skipped: Record<string, number>,
): PlayerMarket[] {
  const rows = Array.isArray((payload as { markets?: unknown[] })?.markets)
    ? ((payload as { markets: Record<string, unknown>[] }).markets)
    : Array.isArray(payload)
      ? (payload as Record<string, unknown>[])
      : [];
  const markets: PlayerMarket[] = [];
  for (const m of rows) {
    const status = String(m.status ?? "").toLowerCase();
    if (status && status !== "active" && status !== "open") {
      bumpSkip(skipped, "market not active");
      continue;
    }
    const line = Number(m.floor_strike);
    if (!Number.isFinite(line) || line < 0) {
      bumpSkip(skipped, "missing line");
      continue;
    }
    const playerName = playerFromMarket(m);
    if (!playerName) {
      bumpSkip(skipped, "missing player name");
      continue;
    }
    const overAsk = parsePriceCents(m.yes_ask_dollars ?? m.yes_ask);
    const underAsk = parsePriceCents(m.no_ask_dollars ?? m.no_ask);
    if (overAsk === null || underAsk === null) {
      bumpSkip(skipped, "no two-sided price");
      continue;
    }
    if (overAsk < 0.02 || underAsk < 0.02) {
      bumpSkip(skipped, "extreme price (no realistic two-sided market)");
      continue;
    }
    const eventTicker = String(m.event_ticker ?? m.ticker ?? "kalshi");
    const teams = eventTeams(eventTicker);
    markets.push({
      playerId: `kalshi:${String(m.custom_strike ?? playerName)}`,
      playerName,
      matchId: `kalshi:${eventTicker}`,
      stat: series.stat,
      line,
      overOdds: Math.round((1 / overAsk) * 1000) / 1000,
      underOdds: Math.round((1 / underAsk) * 1000) / 1000,
      bookmaker: "Kalshi",
      source: "Kalshi",
      providerTimestamp: m.updated_time ? String(m.updated_time) : null,
      retrievedAt,
      eventHomeTeam: teams.home,
      eventAwayTeam: teams.away,
      commenceTime: m.occurrence_datetime
        ? String(m.occurrence_datetime)
        : m.close_time
          ? String(m.close_time)
          : undefined,
      isLive: false,
    });
  }
  return markets;
}

async function fetchSeries(
  series: { ticker: string; stat: BballStat; label: string },
  retrievedAt: string,
  skipped: Record<string, number>,
): Promise<{ markets: PlayerMarket[]; found: number; requests: number; error: string | null }> {
  const url = `${KALSHI_BASE}/markets?series_ticker=${encodeURIComponent(series.ticker)}&status=open&limit=1000`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "GreenLightSports/1.0" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    return { markets: [], found: 0, requests: 1, error: e instanceof Error ? e.message : "network error" };
  }
  if (!res.ok) return { markets: [], found: 0, requests: 1, error: `HTTP ${res.status}` };
  try {
    const payload = await res.json();
    const rows = Array.isArray((payload as { markets?: unknown[] })?.markets) ? (payload as { markets: unknown[] }).markets.length : 0;
    const markets = parseKalshiMarkets(payload, series, retrievedAt, skipped);
    return { markets, found: rows, requests: 1, error: null };
  } catch (e) {
    return { markets: [], found: 0, requests: 1, error: e instanceof Error ? e.message : "bad payload" };
  }
}

export async function loadKalshiNbaMarkets(force = false, nowMs: number = Date.now()): Promise<KalshiSnapshot> {
  if (!force && cache && nowMs - cache.at < CACHE_TTL_MS) return cache.snapshot;
  if (inFlight) return inFlight;
  const retrievedAt = new Date(nowMs).toISOString();
  inFlight = (async () => {
    const skipped: Record<string, number> = {};
    const results = await Promise.all(
      KALSHI_NBA_SERIES.map(async (series) => {
        if ((failureUntil[series.ticker] ?? 0) > nowMs) {
          return { series, markets: [] as PlayerMarket[], found: 0, requests: 0, error: "temporarily paused after failure" };
        }
        const res = await fetchSeries(series, retrievedAt, skipped);
        if (res.error) failureUntil[series.ticker] = nowMs + 10 * 60_000;
        else delete failureUntil[series.ticker];
        return { series, ...res };
      }),
    );
    const markets: PlayerMarket[] = [];
    const seen = new Set<string>();
    let found = 0;
    let requests = 0;
    const errors: string[] = [];
    for (const r of results) {
      found += r.found;
      requests += r.requests;
      if (r.error && r.requests > 0) errors.push(`${r.series.ticker}: ${r.error}`);
      for (const m of r.markets) {
        const key = `${m.playerName}|${m.stat}|${m.line}|${m.bookmaker}|${m.eventHomeTeam ?? ""}|${m.eventAwayTeam ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        markets.push(m);
      }
    }
    const snapshot: KalshiSnapshot = {
      markets,
      diagnostics: {
        requests,
        found,
        parsed: markets.length,
        skipped,
        error: errors.length ? errors.join("; ") : null,
      },
      retrievedAt,
    };
    if (markets.length || !errors.length) cache = { at: nowMs, snapshot };
    return snapshot;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export function kalshiTeamMatches(eventTicker: string, team: { abbr?: string; name?: string; short?: string }): boolean {
  const teams = eventTeams(eventTicker);
  const abbr = canonicalAbbr(team.abbr);
  if (!teams.home && !teams.away) return false;
  const want = team.name || team.short || NBA_TEAM_NAMES[abbr] || "";
  return Boolean(want) && (teams.home === want || teams.away === want);
}
