import type { BballStat, PlayerMarket } from "./basketball";
import { reserveDailyBudget } from "./daily-budget";
import { americanToDecimal } from "./format";
import type { D1Like } from "./ledger-store";

export const EVQBET_BASE = "https://evqbet.com/v1";
export const UNABATED_BASE = "https://data.unabated.com";
export const ODDS_UTILIZATION = 0.9;
export const EVQBET_MONTHLY_CREDITS = 10_000;
// Worst-case 31-day month, 90% utilization: 289 requests/day stays safely under 10,000/month.
export const EVQBET_DAILY_GUARD = Math.floor(Math.floor(EVQBET_MONTHLY_CREDITS / 31) * ODDS_UTILIZATION);
export const UNABATED_MIN_INTERVAL_MS = 5_000;
// Free API allows one odds request every 5s; cap the day at 90% of our 3,600 safety ceiling (3,240/day).
export const UNABATED_DAILY_LIMIT = 3_600;
export const UNABATED_DAILY_GUARD = Math.floor(UNABATED_DAILY_LIMIT * ODDS_UTILIZATION);

/** Target daily sport shares of the 90% EvqBet cap (includes a small live football share). */
export const EVQBET_SPORT_BUDGETS = {
  inSeason: {
    nba: { share: 0.7, total: 202, pre: 101, live: 101 },
    football: { share: 0.15, total: 43, pre: 33, live: 10 },
    mlb: { share: 0.1, total: 29, pre: 29, live: 0 },
    tennis: { share: 0.05, total: 15, pre: 15, live: 0 },
  },
  mlbOffSeason: {
    nba: { share: 0.8, total: 231, pre: 115, live: 116 },
    football: { share: 0.15, total: 43, pre: 33, live: 10 },
    mlb: { share: 0, total: 0, pre: 0, live: 0 },
    tennis: { share: 0.05, total: 15, pre: 15, live: 0 },
  },
} as const;
const FETCH_TIMEOUT_MS = 15_000;
const FAILURE_BACKOFF_MS = 30_000;
const BET_TYPE_CACHE_MS = 24 * 60 * 60_000;

const MARKET_TO_STAT: Record<string, BballStat> = {
  player_points: "pts",
  points: "pts",
  player_rebounds: "reb",
  rebounds: "reb",
  player_assists: "ast",
  assists: "ast",
  player_threes: "tpm",
  threes: "tpm",
  three_pointers_made: "tpm",
  three_pointers: "tpm",
  three_point_field_goals_made: "tpm",
  player_points_rebounds_assists: "pra",
  player_pra: "pra",
  points_rebounds_assists: "pra",
  pts_reb_ast: "pra",
  pra: "pra",
};

function normalizeMarketSlug(raw: unknown): string {
  return String(raw ?? "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function isNbaLabel(raw: unknown): boolean {
  const value = String(raw ?? "").toLowerCase().trim();
  if (!value) return true;
  return /\bnba\b/.test(value) || value.includes("basketball");
}

export interface FallbackResult {
  markets: PlayerMarket[];
  error: string | null;
}

const EVQBET_BUDGET = {
  provider: "evqbet",
  planLimit: Math.floor(EVQBET_MONTHLY_CREDITS / 31),
  regularShare: 0.5,
  utilization: ODDS_UTILIZATION,
};

let evqbetFailureUntil = 0;
let evqbetLastRequestAt = 0;
let unabatedFailureUntil = 0;
let unabatedProcess = { day: "", used: 0, lastAt: 0 };
let unabatedBetTypes: { at: number; names: Map<number, string> } | null = null;

export function clearOddsFallbackCache(): void {
  evqbetFailureUntil = 0;
  evqbetLastRequestAt = 0;
  unabatedFailureUntil = 0;
  unabatedProcess = { day: "", used: 0, lastAt: 0 };
  unabatedBetTypes = null;
}

export function evqbetApiKey(): string {
  return process.env.EVQBET_API_KEY?.trim() ?? "";
}

export function unabatedApiKey(): string {
  return process.env.UNABATED_API_KEY?.trim() ?? "";
}

export function fallbackProviderStatus(): { evqbet: boolean; unabated: boolean } {
  return { evqbet: Boolean(evqbetApiKey()), unabated: Boolean(unabatedApiKey()) };
}

function parsePrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  return americanToDecimal(raw as string | number);
}

function parseGameTeams(game: string): { home?: string; away?: string } {
  const parts = game.split(/\s+@\s+|\s+vs\.?\s+/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return {};
  const team = (raw: string) => {
    const abbr = raw.match(/\b([A-Z]{2,4})\s*$/)?.[1];
    return abbr ?? raw;
  };
  return { away: team(parts[0]), home: team(parts[1]) };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function retryAfterMs(res: Response, fallbackMs: number): number {
  const header = res.headers?.get?.("retry-after");
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : fallbackMs;
}

export function parseEvqbetProps(payload: unknown, retrievedAt: string): PlayerMarket[] {
  const body = payload as { data?: unknown; props?: unknown; results?: unknown } | null;
  const rawRows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.props) ? body.props : Array.isArray(body?.results) ? body.results : [];
  const markets: PlayerMarket[] = [];
  for (const raw of rawRows) {
    const row = raw as Record<string, unknown>;
    const sport = row.sport ?? row.sport_slug ?? row.sportSlug;
    const league = row.league ?? row.league_slug ?? row.leagueSlug;
    if (sport !== undefined && !isNbaLabel(sport)) continue;
    if (sport === undefined && league !== undefined && !isNbaLabel(league)) continue;
    const stat = MARKET_TO_STAT[normalizeMarketSlug(row.market ?? row.market_slug ?? row.marketSlug ?? row.stat)];
    if (!stat) continue;
    const playerName = String(row.player ?? row.player_name ?? row.playerName ?? row.name ?? "").trim();
    const line = Number(row.line ?? row.points ?? row.value);
    const game = String(row.game ?? row.event ?? row.matchup ?? row.game_name ?? "");
    const rawCommence = row.commence_time ?? row.commenceTime ?? row.start_time ?? row.event_start;
    const commenceTime = typeof rawCommence === "string" ? rawCommence : undefined;
    if (!playerName || !Number.isFinite(line)) continue;
    const teams = parseGameTeams(game);
    const matchId = `evqbet:${game}:${commenceTime ?? ""}`;
    const bookmakers = Array.isArray(row.bookmakers)
      ? row.bookmakers
      : Array.isArray(row.books)
        ? row.books
        : Array.isArray(row.sportsbooks)
          ? row.sportsbooks
          : [];
    for (const rawBook of bookmakers) {
      const book = rawBook as Record<string, unknown>;
      const overOdds = parsePrice(book.over ?? book.overOdds ?? book.over_odds);
      const underOdds = parsePrice(book.under ?? book.underOdds ?? book.under_odds);
      if (overOdds === null || underOdds === null) continue;
      markets.push({
        playerId: "",
        playerName,
        matchId,
        stat,
        line,
        overOdds,
        underOdds,
        bookmaker: String(book.book ?? book.bookmaker ?? book.sportsbook ?? book.name ?? "EvqBet"),
        source: "EvqBet",
        providerTimestamp: null,
        retrievedAt,
        eventHomeTeam: teams.home,
        eventAwayTeam: teams.away,
        commenceTime,
      });
    }
  }
  return markets;
}

export async function loadEvqbetNbaMarkets(
  db: D1Like | null,
  nowMs: number,
  force = false,
  opts: { liveActive?: boolean; borrowLive?: boolean } = {},
): Promise<FallbackResult> {
  const key = evqbetApiKey();
  if (!key) return { markets: [], error: "EvqBet API key not configured" };
  if (evqbetFailureUntil > nowMs) {
    return { markets: [], error: "EvqBet temporarily paused after a rate limit or failure" };
  }
  const liveActive = opts.liveActive === true;
  const reservation = await reserveDailyBudget(db, EVQBET_BUDGET, {
    bucket: liveActive ? "live" : "regular",
    liveActive,
    borrowLive: opts.borrowLive === true,
    nowMs,
  });
  if (!reservation.allowed) {
    return {
      markets: [],
      error: reservation.reason === "migration_missing"
        ? "EvqBet budget storage is not migrated"
        : "EvqBet daily/monthly request guard reached",
    };
  }
  const waitMs = Math.max(0, evqbetLastRequestAt + 2_000 - Date.now());
  if (waitMs > 0) await sleep(waitMs);
  evqbetLastRequestAt = Date.now();
  try {
    const res = await fetch(`${EVQBET_BASE}/player-props?sport=nba`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      evqbetFailureUntil = nowMs + retryAfterMs(res, FAILURE_BACKOFF_MS);
      return { markets: [], error: `EvqBet HTTP ${res.status}` };
    }
    const payload = await res.json();
    const markets = parseEvqbetProps(payload, new Date(nowMs).toISOString());
    if (!markets.length) throw new Error("EvqBet returned no NBA player markets");
    return { markets, error: null };
  } catch (e) {
    evqbetFailureUntil = nowMs + FAILURE_BACKOFF_MS;
    return { markets: [], error: e instanceof Error ? e.message : "EvqBet request failed" };
  }
}

export type EvqbetSportSlug = "soccer" | "mlb" | "tennis_atp" | "tennis_wta";

/** Active EvqBet backup game-line loader for Football (with live pinch), MLB, and Tennis. */
export async function loadEvqbetSportOdds(
  sport: EvqbetSportSlug,
  db: D1Like | null,
  nowMs: number,
  opts: { liveActive?: boolean; borrowLive?: boolean } = {},
): Promise<{ games: unknown[]; error: string | null }> {
  const key = evqbetApiKey();
  if (!key) return { games: [], error: "EvqBet API key not configured" };
  if (evqbetFailureUntil > nowMs) {
    return { games: [], error: "EvqBet temporarily paused after a rate limit or failure" };
  }
  // Only Football is allowed to use live EvqBet game-line calls (small 10/day pinch).
  const liveActive = sport === "soccer" && opts.liveActive === true;
  const reservation = await reserveDailyBudget(db, EVQBET_BUDGET, {
    bucket: liveActive ? "live" : "regular",
    liveActive,
    borrowLive: opts.borrowLive === true,
    nowMs,
  });
  if (!reservation.allowed) {
    return {
      games: [],
      error: reservation.reason === "migration_missing"
        ? "EvqBet budget storage is not migrated"
        : "EvqBet daily/monthly request guard reached",
    };
  }
  const waitMs = Math.max(0, evqbetLastRequestAt + 2_000 - Date.now());
  if (waitMs > 0) await sleep(waitMs);
  evqbetLastRequestAt = Date.now();
  try {
    const res = await fetch(`${EVQBET_BASE}/odds?sport=${encodeURIComponent(sport)}&markets=moneyline,spread,total`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      evqbetFailureUntil = nowMs + retryAfterMs(res, FAILURE_BACKOFF_MS);
      return { games: [], error: `EvqBet HTTP ${res.status}` };
    }
    const payload = (await res.json()) as { data?: unknown };
    const games = Array.isArray(payload?.data) ? payload.data : [];
    return { games, error: null };
  } catch (e) {
    evqbetFailureUntil = nowMs + FAILURE_BACKOFF_MS;
    return { games: [], error: e instanceof Error ? e.message : "EvqBet request failed" };
  }
}

export function statFromBetTypeName(name: string): BballStat | null {
  const lower = name.toLowerCase();
  if (!lower) return null;
  if (/points.*rebounds.*assists|\bpra\b|\bp\+r\+a\b/.test(lower)) return "pra";
  if (/three|3-point|3 point|3pt|3 pt/.test(lower)) return "tpm";
  if (/rebound/.test(lower) && !/assist|point/.test(lower)) return "reb";
  if (/assist/.test(lower) && !/rebound|point/.test(lower)) return "ast";
  if (/point/.test(lower) && !/rebound|assist|three/.test(lower)) return "pts";
  return null;
}

function collectBetTypes(payload: unknown, map: Map<number, string>): void {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const obj = value as Record<string, unknown>;
    const id = Number(obj.betTypeId ?? obj.bet_type_id ?? obj.id);
    const name = obj.betTypeName ?? obj.bet_type_name ?? obj.name ?? obj.displayName ?? obj.description ?? obj.title;
    if (Number.isFinite(id) && typeof name === "string" && name.trim()) {
      map.set(id, name.trim());
    }
    for (const child of Object.values(obj)) visit(child);
  };
  visit(payload);
}

export function parseUnabatedProps(
  payload: unknown,
  retrievedAt: string,
  betTypeNames: Map<number, string>,
): PlayerMarket[] {
  const body = payload as { data?: { odds?: Record<string, unknown> } } | null;
  const odds = body?.data?.odds ?? {};
  const markets: PlayerMarket[] = [];
  for (const rawLeague of Object.values(odds)) {
    const league = rawLeague as { periodTypes?: Record<string, unknown> };
    for (const rawPeriod of Object.values(league.periodTypes ?? {})) {
      const period = rawPeriod as { pregame?: Record<string, unknown>; live?: Record<string, unknown> };
      for (const phase of [period.pregame, period.live]) {
        for (const rawGroup of Object.values(phase ?? {})) {
          const group = rawGroup as Record<string, unknown>;
          const stat = statFromBetTypeName(betTypeNames.get(Number(group.betTypeId)) ?? "");
          if (!stat) continue;
          const eventName = String(group.eventName ?? "");
          const teams = parseGameTeams(eventName);
          const eventId = String(group.eventId ?? eventName);
          const commenceTime = typeof group.eventStart === "string" ? group.eventStart : undefined;
          const sides = Object.values((group.sides ?? {}) as Record<string, unknown>).map((raw) => raw as Record<string, unknown>);
          const isOver = (side: Record<string, unknown>) => Number(side.sideIndex) === 0 || /^over$/i.test(String(side.sideName ?? ""));
          const isUnder = (side: Record<string, unknown>) => Number(side.sideIndex) === 1 || /^under$/i.test(String(side.sideName ?? ""));
          const overSides = sides.filter(isOver);
          const underSides = sides.filter(isUnder);
          for (const over of overSides) {
            const pid = String(over.personId ?? over.playerId ?? "");
            const under = underSides.find((s) => {
              const otherPid = String(s.personId ?? s.playerId ?? "");
              return pid ? otherPid === pid : s.sideName === over.sideName;
            });
            if (!under) continue;
            const displayName = (side: Record<string, unknown>) => {
              for (const field of ["playerName", "personName", "displayName", "sideName"]) {
                const value = String(side[field] ?? "").trim();
                if (value && !/^(over|under|o|u)$/i.test(value)) return value;
              }
              return "";
            };
            const playerName = displayName(over) || displayName(under) || (pid ? `Player ${pid}` : "");
            if (!playerName) continue;
            const overLines = Object.values((over.marketSourceLines ?? {}) as Record<string, unknown>).map((raw) => raw as Record<string, unknown>);
            const underLines = Object.values((under.marketSourceLines ?? {}) as Record<string, unknown>).map((raw) => raw as Record<string, unknown>);
            for (const ol of overLines) {
              if (Number(ol.statusId) !== 1 || ol.disabled) continue;
              const price = parsePrice(ol.price);
              const line = Number(ol.points);
              if (price === null || !Number.isFinite(line)) continue;
              const sourceId = ol.marketSourceId;
              const ul = underLines.find((candidate) => {
                if (Number(candidate.statusId) !== 1 || candidate.disabled) return false;
                if (Number(candidate.marketSourceId) !== Number(sourceId)) return false;
                return Math.abs(Number(candidate.points) - line) < 1e-9;
              });
              if (!ul) continue;
              const underPrice = parsePrice(ul.price);
              if (underPrice === null) continue;
              const sourceName = String(ol.marketSourceName ?? ol.sportsbookName ?? "").trim();
              markets.push({
                playerId: pid ? `unabated:${pid}` : "",
                playerName,
                matchId: `unabated:${eventId}`,
                stat,
                line,
                overOdds: price,
                underOdds: underPrice,
                bookmaker: sourceName || `Book ${String(sourceId ?? "unknown")}`,
                source: "Unabated",
                providerTimestamp: null,
                retrievedAt,
                eventHomeTeam: teams.home,
                eventAwayTeam: teams.away,
                commenceTime,
              });
            }
          }
        }
      }
    }
  }
  return markets;
}

type UnabatedSlot =
  | { allowed: true }
  | { allowed: false; reason: "rate_limited"; retryInMs: number }
  | { allowed: false; reason: "exhausted" | "migration_missing" };

/** Cross-isolate slot guard: one request per 5s and a daily cap, stored in D1 when available. */
export async function reserveUnabatedSlot(db: D1Like | null, nowMs: number): Promise<UnabatedSlot> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - UNABATED_MIN_INTERVAL_MS).toISOString();
  if (db) {
    try {
      const res = await db
        .prepare(
          `INSERT INTO provider_quota
             (provider, day, used, regular_used, live_used, live_until, updated_at)
           VALUES (?, ?, 1, 1, 0, 0, ?)
           ON CONFLICT(provider, day) DO UPDATE SET
             used = provider_quota.used + 1,
             regular_used = provider_quota.regular_used + 1,
             updated_at = excluded.updated_at
           WHERE provider_quota.updated_at <= ?
             AND provider_quota.used + 1 <= ?
           RETURNING used`,
        )
        .bind("unabated", day, nowIso, cutoffIso, UNABATED_DAILY_GUARD)
        .all();
      if (res.results?.length) return { allowed: true };
      const cur = (await db
        .prepare(`SELECT used, updated_at FROM provider_quota WHERE provider = ? AND day = ?`)
        .bind("unabated", day)
        .first()) as { used?: number; updated_at?: string } | null;
      if (!cur || typeof cur.used !== "number") return { allowed: false, reason: "migration_missing" };
      if (cur.used + 1 > UNABATED_DAILY_GUARD) return { allowed: false, reason: "exhausted" };
      const lastAt = Date.parse(String(cur.updated_at ?? ""));
      return {
        allowed: false,
        reason: "rate_limited",
        retryInMs: Math.max(250, (Number.isFinite(lastAt) ? lastAt : nowMs) + UNABATED_MIN_INTERVAL_MS - nowMs),
      };
    } catch {
      return { allowed: false, reason: "migration_missing" };
    }
  }
  if (unabatedProcess.day !== day) unabatedProcess = { day, used: 0, lastAt: 0 };
  if (unabatedProcess.used >= UNABATED_DAILY_GUARD) return { allowed: false, reason: "exhausted" };
  const waitMs = unabatedProcess.lastAt + UNABATED_MIN_INTERVAL_MS - nowMs;
  if (waitMs > 0) return { allowed: false, reason: "rate_limited", retryInMs: waitMs };
  unabatedProcess.used += 1;
  unabatedProcess.lastAt = nowMs;
  return { allowed: true };
}

type UnabatedFetch =
  | { ok: true; res: Response; nowMs: number }
  | { ok: false; error: string };

async function unabatedGet(path: string, key: string, db: D1Like | null, nowMs: number): Promise<UnabatedFetch> {
  let cursor = nowMs;
  let slot = await reserveUnabatedSlot(db, cursor);
  if (!slot.allowed && slot.reason === "rate_limited") {
    const waitMs = Math.min(slot.retryInMs, UNABATED_MIN_INTERVAL_MS);
    await sleep(waitMs);
    cursor += waitMs;
    slot = await reserveUnabatedSlot(db, cursor);
  }
  if (!slot.allowed) {
    return {
      ok: false,
      error:
        slot.reason === "exhausted"
          ? "Unabated daily request guard reached"
          : slot.reason === "migration_missing"
            ? "Unabated budget storage is not migrated"
            : "Unabated request spacing guard active",
    };
  }
  const res = await fetch(`${UNABATED_BASE}${path}`, {
    headers: { Accept: "application/json", "X-Api-Key": key },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  return { ok: true, res, nowMs: cursor };
}

async function loadUnabatedBetTypes(
  key: string,
  db: D1Like | null,
  nowMs: number,
): Promise<{ names: Map<number, string>; nowMs: number } | { error: string }> {
  if (unabatedBetTypes && nowMs - unabatedBetTypes.at < BET_TYPE_CACHE_MS) return { names: unabatedBetTypes.names, nowMs };
  const fetched = await unabatedGet("/bettype", key, db, nowMs);
  if (!fetched.ok) return { error: fetched.error };
  const res = fetched.res;
  if (!res.ok) {
    return { error: `Unabated bet types HTTP ${res.status}` };
  }
  const names = new Map<number, string>();
  collectBetTypes(await res.json(), names);
  if (!names.size) throw new Error("Unabated bet types response was empty");
  unabatedBetTypes = { at: fetched.nowMs, names };
  return { names, nowMs: fetched.nowMs };
}

export async function loadUnabatedNbaMarkets(db: D1Like | null, nowMs: number, force = false): Promise<FallbackResult> {
  const key = unabatedApiKey();
  if (!key) return { markets: [], error: "Unabated API key not configured" };
  if (unabatedFailureUntil > nowMs) {
    return { markets: [], error: "Unabated temporarily paused after a rate limit or failure" };
  }
  try {
    const fetched = await unabatedGet("/market/nba/props/odds", key, db, nowMs);
    if (!fetched.ok) return { markets: [], error: fetched.error };
    const res = fetched.res;
    if (!res.ok) {
      unabatedFailureUntil = nowMs + retryAfterMs(res, FAILURE_BACKOFF_MS);
      return { markets: [], error: `Unabated HTTP ${res.status}` };
    }
    const payload = await res.json();
    if ((payload as { success?: unknown } | null)?.success === false) {
      const messages = (payload as { messages?: unknown }).messages;
      throw new Error(Array.isArray(messages) && messages.length ? messages.join("; ") : "Unabated returned success=false");
    }
    const betTypes = await loadUnabatedBetTypes(key, db, fetched.nowMs);
    if ("error" in betTypes) return { markets: [], error: betTypes.error };
    const markets = parseUnabatedProps(payload, new Date(nowMs).toISOString(), betTypes.names);
    if (!markets.length) throw new Error("Unabated returned no matchable NBA player markets");
    return { markets, error: null };
  } catch (e) {
    unabatedFailureUntil = nowMs + FAILURE_BACKOFF_MS;
    return { markets: [], error: e instanceof Error ? e.message : "Unabated request failed" };
  }
}
