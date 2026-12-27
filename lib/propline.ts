import { americanToDecimal } from "./format";
import type { BballStat, PlayerMarket } from "./basketball";
import type { BestPrice, ParsedOdds } from "./espn";
import { resolveLedgerDb, type D1Like } from "./ledger-store";
import { powerNoVig } from "./odds";
import { allocateDailyBudget, reserveDailyBudget, resetProcessDailyBudgets } from "./daily-budget";
import { clearOddsFallbackCache, loadEvqbetNbaMarkets, loadUnabatedNbaMarkets, retryAfterMs } from "./odds-fallback";
import { loadSportSettings, resolveSportSetting } from "./sport-settings";

export const PROPLINE_BASE = "https://api.prop-line.com/v1";
export const PROPLINE_MARKETS = [
  "player_points",
  "player_rebounds",
  "player_assists",
  "player_threes",
  "player_points_rebounds_assists",
  "player_points_rebounds",
  "player_points_assists",
  "player_rebounds_assists",
  "player_steals",
  "player_blocks",
  "player_turnovers",
  "player_steals_blocks",
] as const;
export const PROPLINE_BOOKMAKERS = ["draftkings", "fanduel", "betmgm"] as const;

const CACHE_TTL_MS = 120_000;
const FETCH_TIMEOUT_MS = 15_000;
const IN_FLIGHT_TIMEOUT_MS = 16_000;

const MARKET_TO_STAT: Record<string, BballStat> = {
  player_points: "pts",
  player_rebounds: "reb",
  player_assists: "ast",
  player_threes: "tpm",
  player_points_rebounds_assists: "pra",
};

export type OddsProvider = "PropLine" | "EvqBet" | "Unabated";

export interface ProplineSnapshot {
  markets: PlayerMarket[];
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
  provider?: OddsProvider;
}

export const PROPLINE_PLAN_LIMIT = 1000;
export const PROPLINE_UTILIZATION = 0.9;
export const DAILY_REQUEST_GUARD = allocateDailyBudget(PROPLINE_PLAN_LIMIT, 0.4, PROPLINE_UTILIZATION).total;
const PROPLINE_REGULAR_SHARE = 0.4;
const PROPLINE_BUDGET = { provider: "propline", planLimit: PROPLINE_PLAN_LIMIT, regularShare: PROPLINE_REGULAR_SHARE, utilization: PROPLINE_UTILIZATION };

/** Target daily sport shares of the 90% PropLine cap (includes a small live football share). */
export const PROPLINE_SPORT_BUDGETS = {
  inSeason: {
    nba: { share: 0.7, total: 630, pre: 252, live: 378 },
    football: { share: 0.15, total: 135, pre: 105, live: 30 },
    mlb: { share: 0.1, total: 90, pre: 90, live: 0 },
    tennis: { share: 0.05, total: 45, pre: 45, live: 0 },
  },
  mlbOffSeason: {
    nba: { share: 0.8, total: 720, pre: 290, live: 430 },
    football: { share: 0.15, total: 135, pre: 105, live: 30 },
    mlb: { share: 0, total: 0, pre: 0, live: 0 },
    tennis: { share: 0.05, total: 45, pre: 45, live: 0 },
  },
} as const;
const FAILURE_BACKOFF_MS = 30_000;

let cache: { at: number; snapshot: ProplineSnapshot } | null = null;
const soccerCache = new Map<string, { at: number; snapshot: ProplineSoccerSnapshot }>();
let inFlightUntil = 0;
let failureUntil = 0;
let lastAttempt: { at: number; provider: OddsProvider | null; error: string | null } | null = null;

/** Which provider last served (or failed to serve) NBA props, for health reporting. */
export function lastOddsAttempt(): { at: number; provider: OddsProvider | null; error: string | null } | null {
  return lastAttempt;
}
let quota = { day: "", used: 0, regularUsed: 0, liveUsed: 0 };
let quotaScope: "shared" | "process" = "process";
let liveGames: { start: number; end: number; live: boolean }[] = [];
let liveScheduleKnown = false;
let liveScheduleDay = "";

let sportQuota = new Map<string, { pre: number; live: number }>();
let sportQuotaDay = "";

export type ProplineBudgetSport = "nba" | "football" | "mlb" | "tennis";
export type EnabledSportsMap = Record<ProplineBudgetSport, boolean>;

const BASE_WEIGHTS: Record<ProplineBudgetSport, number> = {
  nba: 0.7,
  football: 0.15,
  mlb: 0.1,
  tennis: 0.05,
};
const LIVE_RATIO: Record<ProplineBudgetSport, number> = {
  nba: 0.6,
  football: 30 / 135,
  mlb: 0,
  tennis: 0,
};

/**
 * Redistribute daily budget proportionally across enabled sports.
 * When all 4 are on, returns the exact 70/15/10/5 division.
 * When any sport switch is off, its share flows to the remaining on sports.
 */
export function allocateSportBudgets(
  total: number,
  enabled: EnabledSportsMap,
): Record<ProplineBudgetSport, { share: number; total: number; pre: number; live: number }> {
  const keys: ProplineBudgetSport[] = ["nba", "football", "mlb", "tennis"];
  const activeWeight = keys.reduce((sum, k) => sum + (enabled[k] ? BASE_WEIGHTS[k] : 0), 0);
  const out = {} as Record<ProplineBudgetSport, { share: number; total: number; pre: number; live: number }>;
  let remaining = Math.max(0, Math.floor(total));
  const activeKeys = keys.filter((k) => enabled[k]);
  for (const k of keys) {
    if (!enabled[k] || activeWeight <= 0) {
      out[k] = { share: 0, total: 0, pre: 0, live: 0 };
      continue;
    }
    const share = BASE_WEIGHTS[k] / activeWeight;
    const isLast = k === activeKeys[activeKeys.length - 1];
    const sportTotal = isLast ? remaining : Math.round(total * share);
    const bounded = Math.min(remaining, Math.max(0, sportTotal));
    remaining -= bounded;
    const live = Math.round(bounded * LIVE_RATIO[k]);
    out[k] = { share, total: bounded, pre: bounded - live, live };
  }
  return out;
}

async function enabledSportsAt(db: D1Like | null, nowMs: number): Promise<EnabledSportsMap> {
  const now = new Date(nowMs);
  const modes = await loadSportSettings(db, { now: nowMs }).catch(() => ({ nba: "on", mlb: "on", tennis: "on" }) as const);
  return {
    football: true,
    nba: resolveSportSetting("nba", modes.nba, now).enabled,
    mlb: resolveSportSetting("mlb", modes.mlb, now).enabled,
    tennis: resolveSportSetting("tennis", modes.tennis, now).enabled,
  };
}

/** Active daily cap for one sport using current switch states (or an explicit enabled map). */
export function proplineSportBudget(
  sport: ProplineBudgetSport,
  enabled: EnabledSportsMap = { nba: true, football: true, mlb: true, tennis: true },
): { share: number; total: number; pre: number; live: number } {
  return allocateSportBudgets(DAILY_REQUEST_GUARD, enabled)[sport];
}

function allowSportCall(sport: ProplineBudgetSport, liveActive: boolean, nowMs: number, enabled: EnabledSportsMap): boolean {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  if (sportQuotaDay !== day) {
    sportQuotaDay = day;
    sportQuota.clear();
  }
  const budget = proplineSportBudget(sport, enabled);
  const cap = liveActive ? budget.live : budget.pre;
  if (cap <= 0) return false;
  const cur = sportQuota.get(sport) ?? { pre: 0, live: 0 };
  const used = liveActive ? cur.live : cur.pre;
  if (used >= cap) return false;
  sportQuota.set(sport, liveActive ? { pre: cur.pre, live: cur.live + 1 } : { pre: cur.pre + 1, live: cur.live });
  return true;
}

export function clearProplineCache(): void {
  cache = null;
  soccerCache.clear();
  inFlightUntil = 0;
  failureUntil = 0;
  lastAttempt = null;
  quota = { day: "", used: 0, regularUsed: 0, liveUsed: 0 };
  quotaScope = "process";
  liveGames = [];
  liveScheduleKnown = false;
  liveScheduleDay = "";
  sportQuota.clear();
  sportQuotaDay = "";
  clearOddsFallbackCache();
  resetProcessDailyBudgets();
}

export function proplineQuota(nowMs: number = Date.now()): {
  day: string;
  used: number;
  limit: number;
  regularUsed: number;
  liveUsed: number;
  regularLimit: number;
  liveLimit: number;
} {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const allocation = allocateDailyBudget(PROPLINE_PLAN_LIMIT, PROPLINE_REGULAR_SHARE, PROPLINE_UTILIZATION);
  const current = quota.day === day ? quota : { used: 0, regularUsed: 0, liveUsed: 0 };
  return {
    day,
    used: current.used,
    limit: DAILY_REQUEST_GUARD,
    regularUsed: current.regularUsed,
    liveUsed: current.liveUsed,
    regularLimit: allocation.regular,
    liveLimit: allocation.live,
  };
}

/** "shared" when the last reservation used the D1 counter; "process" is the per-instance fallback. */
export function proplineQuotaScope(): "shared" | "process" {
  return quotaScope;
}

const NBA_GAME_MS = 3 * 60 * 60 * 1000;
const SOCCER_GAME_MS = 165 * 60 * 1000;

const SCHEDULE_MINUTE_UNIT = 4096;
const SCHEDULE_MERGE_GAP_MS = 30 * 60_000;

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function utcDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function mergedLiveWindows(games: { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = games
    .map((g) => ({ start: g.start, end: g.end }))
    .sort((a, b) => a.start - b.start);
  const windows: { start: number; end: number }[] = [];
  for (const game of sorted) {
    const last = windows[windows.length - 1];
    if (last && game.start <= last.end + SCHEDULE_MERGE_GAP_MS) last.end = Math.max(last.end, game.end);
    else windows.push(game);
  }
  while (windows.length > 2) {
    let best = 0;
    let bestGap = Infinity;
    for (let i = 0; i < windows.length - 1; i++) {
      const gap = windows[i + 1].start - windows[i].end;
      if (gap < bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    windows.splice(best, 2, { start: windows[best].start, end: Math.max(windows[best].end, windows[best + 1].end) });
  }
  return windows;
}

function encodeLiveSchedule(games: { start: number; end: number }[], nowMs: number): number {
  if (!games.length) return 1;
  const day = utcDay(nowMs);
  const dayStart = utcDayStart(day);
  const dayEnd = dayStart + 86_400_000;
  const offsets = mergedLiveWindows(games).map((g) => {
    const start = Math.max(dayStart, Math.min(dayEnd, g.start));
    const end = Math.max(dayStart, Math.min(dayEnd, g.end));
    const startMin = Math.min(4095, Math.max(0, Math.floor((start - dayStart) / 60_000)));
    const endMin = Math.min(4095, Math.max(0, Math.ceil((end - dayStart) / 60_000)));
    return { startMin, endMin };
  }).filter((w) => w.endMin > w.startMin);
  if (!offsets.length) return 1;
  const [first, second] = offsets;
  const s1 = first.startMin;
  const e1 = first.endMin;
  const s2 = second?.startMin ?? 0;
  const e2 = second?.endMin ?? 0;
  return ((s1 * SCHEDULE_MINUTE_UNIT + e1) * SCHEDULE_MINUTE_UNIT + s2) * SCHEDULE_MINUTE_UNIT + e2;
}

function decodeLiveSchedule(value: number, day: string): { start: number; end: number }[] | null {
  if (value === 1) return [];
  if (!Number.isFinite(value) || value <= 1) return null;
  let rest = Math.floor(value);
  const e2 = rest % SCHEDULE_MINUTE_UNIT;
  rest = Math.floor(rest / SCHEDULE_MINUTE_UNIT);
  const s2 = rest % SCHEDULE_MINUTE_UNIT;
  rest = Math.floor(rest / SCHEDULE_MINUTE_UNIT);
  const e1 = rest % SCHEDULE_MINUTE_UNIT;
  rest = Math.floor(rest / SCHEDULE_MINUTE_UNIT);
  const s1 = rest;
  const dayStart = utcDayStart(day);
  const windows: { start: number; end: number }[] = [];
  if (e1 > s1) windows.push({ start: dayStart + s1 * 60_000, end: dayStart + e1 * 60_000 });
  if (e2 > s2) windows.push({ start: dayStart + s2 * 60_000, end: dayStart + e2 * 60_000 });
  return windows.length ? windows : null;
}

function updateLiveSchedule(payload: unknown, nowMs: number, durationMs: number): void {
  const events = Array.isArray(payload) ? payload : [];
  const dayStart = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate());
  const dayEnd = dayStart + 86_400_000;
  const games: { start: number; end: number; live: boolean }[] = [];
  for (const raw of events) {
    const event = raw as Record<string, unknown>;
    const start = Date.parse(String(event?.commence_time ?? ""));
    if (!Number.isFinite(start)) continue;
    const end = start + durationMs;
    // Today's slate plus any game already in progress across midnight.
    if (end <= nowMs || start >= dayEnd) continue;
    games.push({ start, end, live: event?.live === true });
  }
  liveGames = games;
  liveScheduleKnown = true;
  liveScheduleDay = utcDay(nowMs);
}

async function hydrateLiveSchedule(db: D1Like | null, nowMs: number): Promise<void> {
  const day = utcDay(nowMs);
  if (liveScheduleKnown && liveScheduleDay !== day) {
    liveGames = [];
    liveScheduleKnown = false;
    liveScheduleDay = "";
  }
  if (!db || liveScheduleKnown) return;
  try {
    const row = await db.prepare(
      "SELECT live_until FROM provider_quota WHERE provider = ? AND day = ?",
    ).bind(PROPLINE_BUDGET.provider, day).first<{ live_until?: number }>();
    const schedule = decodeLiveSchedule(Number(row?.live_until ?? 0), day);
    if (!schedule) return;
    liveGames = schedule.map((g) => ({ ...g, live: false }));
    liveScheduleKnown = true;
    liveScheduleDay = day;
  } catch {
    // Migration 0014 may not be applied yet; fall back to in-memory state.
  }
}

async function persistLiveSchedule(db: D1Like | null, nowMs: number): Promise<void> {
  if (!db || !liveScheduleKnown) return;
  try {
    await db.prepare(
      "UPDATE provider_quota SET live_until = ? WHERE provider = ? AND day = ?",
    ).bind(encodeLiveSchedule(liveGames, nowMs), PROPLINE_BUDGET.provider, utcDay(nowMs)).run();
  } catch {
    // Schedule persistence is best-effort; quota accounting still works in memory.
  }
}

function proplineLiveState(nowMs: number): { liveActive: boolean; borrowLive: boolean } {
  if (!liveScheduleKnown) return { liveActive: false, borrowLive: false };
  if (!liveGames.length) return { liveActive: false, borrowLive: true };
  const liveActive = liveGames.some((g) => g.live || (g.start <= nowMs && nowMs < g.end));
  const lastEnd = Math.max(...liveGames.map((g) => g.end));
  return { liveActive, borrowLive: !liveActive && nowMs >= lastEnd };
}

/**
 * Reserve one daily provider request. Regular requests are paced across the UTC
 * day, live requests may use the reserved live half only while games are active,
 * and leftover live capacity is released after the day's last game. At most 99%
 * of the daily plan can ever be spent.
 */
export async function reserveProplineQuota(
  db: D1Like | null,
  nowMs: number = Date.now(),
  opts: { liveActive?: boolean; borrowLive?: boolean } = {},
): Promise<{ allowed: boolean; used: number; shared: boolean; reason?: string }> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const liveActive = opts.liveActive === true;
  const reservation = await reserveDailyBudget(db, PROPLINE_BUDGET, {
    bucket: liveActive ? "live" : "regular",
    liveActive,
    borrowLive: opts.borrowLive === true,
    nowMs,
  });
  quota = {
    day,
    used: reservation.used,
    regularUsed: reservation.regularUsed,
    liveUsed: reservation.liveUsed,
  };
  quotaScope = reservation.shared ? "shared" : "process";
  return {
    allowed: reservation.allowed,
    used: reservation.used,
    shared: reservation.shared,
    ...(reservation.reason ? { reason: reservation.reason } : {}),
  };
}

export function proplineApiKey(): string {
  return process.env.PROPLINE_API_KEY?.trim() || "";
}

const KEY_CHECK_TTL_MS = 15 * 60_000;
let keyCheckCache: { at: number; result: ProplineKeyCheck } | null = null;

export interface ProplineKeyCheck {
  ok: boolean;
  status: number | null;
  error: string | null;
}

/** One small authenticated call proves whether the configured key still works. */
export async function verifyProplineKey(force = false, nowMs: number = Date.now()): Promise<ProplineKeyCheck> {
  const key = proplineApiKey();
  if (!key) return { ok: false, status: null, error: "missing" };
  if (!force && keyCheckCache && nowMs - keyCheckCache.at < KEY_CHECK_TTL_MS) return keyCheckCache.result;
  let result: ProplineKeyCheck;
  try {
    const res = await fetch(`${PROPLINE_BASE}/sports/basketball_nba/odds?markets=player_points&bookmakers=draftkings`, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) result = { ok: true, status: res.status, error: null };
    else result = {
      ok: false,
      status: res.status,
      error: res.status === 429 ? "rate_limited" : res.status >= 400 && res.status < 500 ? "rejected" : `HTTP ${res.status}`,
    };
  } catch {
    result = { ok: false, status: null, error: "unreachable" };
  }
  keyCheckCache = { at: nowMs, result };
  return result;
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
    const isLive = event?.live === true;
    for (const book of event?.bookmakers ?? []) {
      const bookmaker = String(book?.title ?? book?.key ?? "").trim();
      if (!bookmaker) continue;
      for (const market of book?.markets ?? []) {
        const stat = MARKET_TO_STAT[String(market?.key ?? "")];
        if (!stat) continue;
        const lineType = String(market?.line_type ?? "").toLowerCase();
        if (lineType && lineType !== "main" && lineType !== "alternate") continue;
        if (market?.suspended_at) continue;
        const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
        const sideOf = (o: any): "over" | "under" | "" => {
          const side = String(o?.side ?? "").toLowerCase();
          if (side === "over") return "over";
          if (side === "under") return "under";
          const name = String(o?.name ?? "").trim().toLowerCase();
          if (/^over\b/.test(name)) return "over";
          if (/^under\b/.test(name)) return "under";
          return "";
        };
        const over = outcomes.find((o: any) => sideOf(o) === "over");
        const under = outcomes.find((o: any) => sideOf(o) === "under");
        if (!over || !under || !samePoint(over.point, under.point)) continue;
        const overOdds = parsePrice(over.price);
        const underOdds = parsePrice(under.price);
        if (overOdds === null || underOdds === null) continue;
        const playerName = String(over.description ?? under.description ?? market.description ?? "")
          .replace(/\s+(Points|Rebounds|Assists|Threes|3-Pointers Made|Turnovers|Steals|Blocks|Pts \+ Reb \+ Ast|Pts \+ Reb|Pts \+ Ast|Reb \+ Ast|Stl \+ Blk|Points \+ Rebounds \+ Assists|Points \+ Rebounds|Points \+ Assists|Rebounds \+ Assists|Steals \+ Blocks)$/i, "")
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
          isLive,
          ...(lineType === "main" ? { isMain: true } : lineType === "alternate" ? { isMain: false } : {}),
        });
      }
    }
  }
  return markets;
}

/** Fetch NBA player odds: PropLine primary, EvqBet then Unabated automatic fallback. */
export async function loadProplineNbaMarkets(force = false, nowMs: number = Date.now()): Promise<ProplineSnapshot> {
  if (!force && cache && nowMs - cache.at < CACHE_TTL_MS) return cache.snapshot;
  const failureSnapshot = (error: string): ProplineSnapshot => {
    lastAttempt = { at: nowMs, provider: null, error };
    return cache ? { ...cache.snapshot, stale: true, error } : { markets: [], fetchedAt: null, stale: true, error };
  };
  if (inFlightUntil > Date.now()) {
    const deadline = Date.now() + IN_FLIGHT_TIMEOUT_MS;
    while (inFlightUntil > Date.now() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (cache) return cache.snapshot;
    if (inFlightUntil > Date.now()) return failureSnapshot("PropLine request still in progress");
  }
  inFlightUntil = Date.now() + IN_FLIGHT_TIMEOUT_MS + 500;
  const retrievedAt = new Date(nowMs).toISOString();
  const errors: string[] = [];
  // No shared in-flight promise: on Cloudflare Workers an I/O promise belongs to the
  // request that started it, and handing it to another request throws.
  try {
    const db = await resolveLedgerDb().catch(() => null);
    const accept = (markets: PlayerMarket[], provider: OddsProvider): ProplineSnapshot => {
      const snapshot: ProplineSnapshot = { markets, fetchedAt: retrievedAt, stale: false, error: null, provider };
      cache = { at: nowMs, snapshot };
      lastAttempt = { at: nowMs, provider, error: null };
      return snapshot;
    };

    const key = proplineApiKey();
    let liveState = { liveActive: false, borrowLive: false };
    if (!key) {
      errors.push("PropLine API key not configured");
    } else if (failureUntil > nowMs) {
      errors.push("PropLine temporarily paused after a failed request");
    } else {
      try {
        await hydrateLiveSchedule(db, nowMs);
        liveState = proplineLiveState(nowMs);
        const reservation = await reserveProplineQuota(db, nowMs, liveState);
        if (!reservation.allowed) {
          errors.push(
            reservation.reason === "migration_missing"
              ? "Budget storage is not migrated (0014); PropLine request refused"
              : reservation.reason === "regular_pace"
                ? "PropLine daytime request budget reached"
                : "PropLine daily request guard reached",
          );
        } else {
          const url = `${PROPLINE_BASE}/sports/basketball_nba/odds?markets=${PROPLINE_MARKETS.join(",")}`;
          const res = await fetch(url, {
            headers: { Accept: "application/json", "X-API-Key": key },
            cache: "no-store",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!res.ok) {
            failureUntil = nowMs + retryAfterMs(res, FAILURE_BACKOFF_MS);
            throw new Error(`PropLine HTTP ${res.status}`);
          }
          const payload = await res.json();
          updateLiveSchedule(payload, nowMs, NBA_GAME_MS);
          await persistLiveSchedule(db, nowMs);
          const markets = parseProplineOdds(payload, retrievedAt);
          if (!markets.length) throw new Error("PropLine returned no exact player markets");
          failureUntil = 0;
          return accept(markets, "PropLine");
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : "PropLine request failed";
        if (failureUntil <= nowMs) failureUntil = nowMs + FAILURE_BACKOFF_MS;
        errors.push(`PropLine: ${message}`);
      }
    }

    const evqbet = await loadEvqbetNbaMarkets(db, nowMs, force, liveState).catch((e) => ({
      markets: [] as PlayerMarket[],
      error: e instanceof Error ? e.message : "EvqBet request failed",
    }));
    if (evqbet.markets.length) return accept(evqbet.markets, "EvqBet");
    if (evqbet.error) errors.push(`EvqBet: ${evqbet.error}`);

    const unabated = await loadUnabatedNbaMarkets(db, nowMs, force).catch((e) => ({
      markets: [] as PlayerMarket[],
      error: e instanceof Error ? e.message : "Unabated request failed",
    }));
    if (unabated.markets.length) return accept(unabated.markets, "Unabated");
    if (unabated.error) errors.push(`Unabated: ${unabated.error}`);

    return failureSnapshot(errors.join("; ") || "No odds provider is configured");
  } finally {
    inFlightUntil = 0;
  }
}

export const PROPLINE_SOCCER_LEAGUES: Record<string, string> = {
  "eng.1": "soccer_epl",
  "esp.1": "soccer_la_liga",
  "ita.1": "soccer_serie_a",
  "ger.1": "soccer_bundesliga",
  "fra.1": "soccer_ligue_1",
  "ned.1": "soccer_eredivisie",
  "por.1": "soccer_primeira_liga",
  "eng.2": "soccer_championship",
  "uefa.champions": "soccer_uefa_champions_league",
  "uefa.europa": "soccer_uefa_europa_league",
  "uefa.europa.conf": "soccer_uefa_conference_league",
  "uefa.nations": "soccer_uefa_nations_league",
  "fifa.world": "soccer_fifa_world_cup",
  "ger.dfb_pokal": "soccer_germany_dfb_pokal",
};

export function proplineSoccerKey(league: string): string | null {
  return PROPLINE_SOCCER_LEAGUES[league] ?? null;
}

export interface ProplineFixtureOdds {
  id: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  odds: ParsedOdds;
}

export interface ProplineSoccerSnapshot {
  fixtures: ProplineFixtureOdds[];
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
}

function normalizeSoccerTeam(raw: unknown): string {
  return String(raw ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|afc|cd|sv|sk|fk|nk|if|bk|club|de|la|the)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

function soccerTeamsMatch(a: string, b: string): boolean {
  const na = normalizeSoccerTeam(a);
  const nb = normalizeSoccerTeam(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  const aLast = na.split(" ").pop() ?? "";
  const bLast = nb.split(" ").pop() ?? "";
  return aLast.length >= 4 && aLast === bLast;
}

function soccerPrice(raw: unknown): BestPrice | null {
  const odds = parsePrice(raw);
  if (odds === null) return null;
  return { odds, american: String(raw), provider: "PropLine", original: String(raw), noVigProb: null };
}

function bestSoccerPrice(prices: BestPrice[]): BestPrice | null {
  if (!prices.length) return null;
  return [...prices].sort((a, b) => b.odds - a.odds)[0];
}

export function parseProplineSoccerOdds(payload: unknown, retrievedAt: string = new Date().toISOString()): ProplineFixtureOdds[] {
  if (!Array.isArray(payload)) return [];
  const out: ProplineFixtureOdds[] = [];
  for (const rawEvent of payload as any[]) {
    if (!rawEvent || typeof rawEvent !== "object") continue;
    const homeTeam = String(rawEvent.home_team ?? "").trim();
    const awayTeam = String(rawEvent.away_team ?? "").trim();
    const commenceTime = String(rawEvent.commence_time ?? "");
    if (!homeTeam || !awayTeam || !Number.isFinite(Date.parse(commenceTime))) continue;
    const books: any[] = [];
    for (const book of Array.isArray(rawEvent.bookmakers) ? rawEvent.bookmakers : []) {
      const markets: any[] = Array.isArray(book?.markets) ? book.markets : [];
      const h2h = markets.filter((m) => m?.key === "h2h" && !m?.suspended_at);
      const h2hMain = h2h.find((m) => m?.line_type === "main") ?? h2h[0];
      let home: BestPrice | null = null;
      let draw: BestPrice | null = null;
      let away: BestPrice | null = null;
      if (h2hMain && Array.isArray(h2hMain.outcomes) && h2hMain.outcomes.length >= 2) {
        const outcomes = h2hMain.outcomes as any[];
        const homeOut = outcomes.find((o) => soccerTeamsMatch(o?.name, homeTeam) || o?.side === "home");
        const awayOut = outcomes.find((o) => o !== homeOut && (soccerTeamsMatch(o?.name, awayTeam) || o?.side === "away"));
        const drawOut = outcomes.find((o) => o !== homeOut && o !== awayOut && /draw|tie/i.test(String(o?.name ?? "")));
        home = homeOut ? soccerPrice(homeOut.price) : null;
        away = awayOut ? soccerPrice(awayOut.price) : null;
        draw = drawOut ? soccerPrice(drawOut.price) : null;
        if (home && draw && away) {
          const nv = powerNoVig([home.odds, draw.odds, away.odds]);
          home.noVigProb = nv[0]; draw.noVigProb = nv[1]; away.noVigProb = nv[2];
        }
      }
      const totalMarkets = markets.filter((m) => m?.key === "totals" && Array.isArray(m?.outcomes) && m.outcomes.length >= 2);
      const totalPairs = totalMarkets.map((m) => {
        const outcomes = m.outcomes as any[];
        const overOut = outcomes.find((o) => /over/i.test(String(o?.name ?? "")) || o?.side === "over");
        const underOut = outcomes.find((o) => /under/i.test(String(o?.name ?? "")) || o?.side === "under");
        const point = Number(overOut?.point ?? underOut?.point);
        return { market: m, point, overOut, underOut };
      }).filter((p) => Number.isFinite(p.point) && p.overOut && p.underOut);
      const totalPick = totalPairs
        .sort((a, b) => Number(b.market.line_type === "main") - Number(a.market.line_type === "main") || Math.abs(a.point - 2.5) - Math.abs(b.point - 2.5))[0];
      let totalLine: number | null = null, over: BestPrice | null = null, under: BestPrice | null = null;
      if (totalPick) {
        totalLine = totalPick.point;
        over = soccerPrice(totalPick.overOut.price);
        under = soccerPrice(totalPick.underOut.price);
        if (over && under) {
          const nv = powerNoVig([over.odds, under.odds]);
          over.noVigProb = nv[0]; under.noVigProb = nv[1];
        }
      }
      const spreadMarkets = markets.filter((m) => m?.key === "spreads" && Array.isArray(m?.outcomes) && m.outcomes.length === 2);
      const spreadPairs = spreadMarkets.map((m) => {
        const outcomes = m.outcomes as any[];
        const homeOut = outcomes.find((o) => o?.side === "home" || soccerTeamsMatch(o?.name, homeTeam));
        const awayOut = outcomes.find((o) => o !== homeOut && (o?.side === "away" || soccerTeamsMatch(o?.name, awayTeam)));
        const homePoint = Number(homeOut?.point);
        const awayPoint = Number(awayOut?.point);
        return { market: m, homeOut, awayOut, homePoint, awayPoint };
      }).filter((p) => p.homeOut && p.awayOut && Number.isFinite(p.homePoint) && Number.isFinite(p.awayPoint) && p.homePoint === -p.awayPoint);
      const spreadPick = spreadPairs.sort((a, b) => Number(b.market.line_type === "main") - Number(a.market.line_type === "main") || Math.abs(a.homePoint) - Math.abs(b.homePoint))[0];
      let spreadHomeLine: number | null = null, spreadHome: BestPrice | null = null, spreadAway: BestPrice | null = null;
      if (spreadPick) {
        spreadHomeLine = spreadPick.homePoint;
        spreadHome = soccerPrice(spreadPick.homeOut.price);
        spreadAway = soccerPrice(spreadPick.awayOut.price);
        if (spreadHome && spreadAway && spreadHomeLine !== null) {
          const nv = powerNoVig([spreadHome.odds, spreadAway.odds]);
          spreadHome.noVigProb = nv[0]; spreadAway.noVigProb = nv[1];
        }
      }
      if (home || draw || away || totalLine !== null || spreadHomeLine !== null) {
        books.push({ home, draw, away, totalLine, over, under, spreadHomeLine, spreadHome, spreadAway });
      }
    }
    if (!books.length) continue;
    const first = books.find((b) => b.home && b.away) ?? books[0];
    const totalValues = books.map((b) => b.totalLine).filter((v): v is number => typeof v === "number");
    const totalLine = totalValues.length
      ? (totalValues.includes(2.5) ? 2.5 : [...totalValues].sort((a, b) => Math.abs(a - 2.5) - Math.abs(b - 2.5))[0])
      : null;
    const spreadValues = books.map((b) => b.spreadHomeLine).filter((v): v is number => typeof v === "number");
    const spreadHomeLine = spreadValues.length
      ? (spreadValues.find((v) => v === -0.5) ?? spreadValues.find((v) => Math.abs(v) === 0.5) ?? [...spreadValues].sort((a, b) => Math.abs(a) - Math.abs(b))[0])
      : null;
    const totalBooks = books.filter((b) => totalLine !== null && b.totalLine === totalLine);
    const spreadBooks = books.filter((b) => spreadHomeLine !== null && b.spreadHomeLine === spreadHomeLine);
    const best = {
      home: bestSoccerPrice(books.map((b) => b.home).filter(Boolean)),
      draw: bestSoccerPrice(books.map((b) => b.draw).filter(Boolean)),
      away: bestSoccerPrice(books.map((b) => b.away).filter(Boolean)),
      overOdds: bestSoccerPrice(totalBooks.map((b) => b.over).filter(Boolean)),
      underOdds: bestSoccerPrice(totalBooks.map((b) => b.under).filter(Boolean)),
      spreadHomeOdds: bestSoccerPrice(spreadBooks.map((b) => b.spreadHome).filter(Boolean)),
      spreadAwayOdds: bestSoccerPrice(spreadBooks.map((b) => b.spreadAway).filter(Boolean)),
    };
    const totalBook = totalBooks.find((b) => b.over && b.under) ?? books.find((b) => b.totalLine !== null);
    const spreadBook = spreadBooks.find((b) => b.spreadHome && b.spreadAway) ?? books.find((b) => b.spreadHomeLine !== null);
    const odds: ParsedOdds = {
      provider: "PropLine",
      quotedAt: retrievedAt,
      home: first.home?.odds ?? null,
      draw: first.draw?.odds ?? null,
      away: first.away?.odds ?? null,
      homeAmerican: first.home?.american ?? null,
      drawAmerican: first.draw?.american ?? null,
      awayAmerican: first.away?.american ?? null,
      totalLine,
      overOdds: totalBook?.over?.odds ?? null,
      underOdds: totalBook?.under?.odds ?? null,
      overAmerican: totalBook?.over?.american ?? null,
      underAmerican: totalBook?.under?.american ?? null,
      spreadHomeLine,
      spreadHomeOdds: spreadBook?.spreadHome?.odds ?? null,
      spreadAwayLine: spreadHomeLine !== null ? -spreadHomeLine : null,
      spreadAwayOdds: spreadBook?.spreadAway?.odds ?? null,
      spreadHomeAmerican: spreadBook?.spreadHome?.american ?? null,
      spreadAwayAmerican: spreadBook?.spreadAway?.american ?? null,
      details: null,
      opening: null,
      closing: null,
      best,
      bookCount: books.length,
    };
    out.push({ id: String(rawEvent.id ?? `${homeTeam}-${awayTeam}-${commenceTime}`), homeTeam, awayTeam, commenceTime, odds });
  }
  return out;
}

export async function loadProplineSoccerOdds(
  league: string,
  force = false,
  nowMs: number = Date.now(),
): Promise<ProplineSoccerSnapshot> {
  const empty: ProplineSoccerSnapshot = { fixtures: [], fetchedAt: null, stale: true, error: null };
  const sportKey = proplineSoccerKey(league);
  const hit = soccerCache.get(league);
  const ttl = force ? 60_000 : 10 * 60_000;
  if (hit && nowMs - hit.at < ttl) return hit.snapshot;
  if (!sportKey) return { ...empty, error: "No PropLine soccer key for this league" };
  const key = proplineApiKey();
  if (!key) return hit ? { ...hit.snapshot, stale: true, error: "PropLine API key not configured" } : { ...empty, error: "PropLine API key not configured" };
  try {
    const db = await resolveLedgerDb().catch(() => null);
    await hydrateLiveSchedule(db, nowMs);
    const live = proplineLiveState(nowMs);
    const enabled = await enabledSportsAt(db, nowMs);
    if (!allowSportCall("football", live.liveActive, nowMs, enabled)) {
      return hit ? { ...hit.snapshot, stale: true, error: "PropLine football daily budget reached" } : { ...empty, error: "PropLine football daily budget reached" };
    }
    const quotaCheck = await reserveProplineQuota(db, nowMs, live);
    if (!quotaCheck.allowed) return hit ? { ...hit.snapshot, stale: true, error: "PropLine daily quota reached" } : { ...empty, error: "PropLine daily quota reached" };
    const url = `${PROPLINE_BASE}/sports/${sportKey}/odds?markets=h2h,spreads,totals`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`PropLine ${res.status}`);
    const retrievedAt = new Date(nowMs).toISOString();
    const payload = await res.json();
    updateLiveSchedule(payload, nowMs, SOCCER_GAME_MS);
    await persistLiveSchedule(db, nowMs);
    const fixtures = parseProplineSoccerOdds(payload, retrievedAt);
    const snapshot: ProplineSoccerSnapshot = { fixtures, fetchedAt: retrievedAt, stale: false, error: null };
    soccerCache.set(league, { at: nowMs, snapshot });
    return snapshot;
  } catch (e) {
    const message = e instanceof Error ? e.message : "PropLine soccer request failed";
    return hit ? { ...hit.snapshot, stale: true, error: message } : { ...empty, error: message };
  }
}

/**
 * Switch- and season-aware pre-game PropLine odds loader for MLB and Tennis.
 * When a sport switch is off (or off-season in auto mode), its share shifts to the active sports.
 */
export async function loadProplineSportOdds(
  sport: "mlb" | "tennis",
  sportKey: string,
  force = false,
  nowMs: number = Date.now(),
): Promise<ProplineSoccerSnapshot> {
  const empty: ProplineSoccerSnapshot = { fixtures: [], fetchedAt: null, stale: true, error: null };
  const cacheKey = `${sport}:${sportKey}`;
  const hit = soccerCache.get(cacheKey);
  const ttl = force ? 5 * 60_000 : sport === "tennis" ? 30 * 60_000 : 15 * 60_000;
  if (hit && nowMs - hit.at < ttl) return hit.snapshot;
  const key = proplineApiKey();
  if (!key) return hit ? { ...hit.snapshot, stale: true, error: "PropLine API key not configured" } : { ...empty, error: "PropLine API key not configured" };
  try {
    const db = await resolveLedgerDb().catch(() => null);
    const enabled = await enabledSportsAt(db, nowMs);
    if (!enabled[sport]) return { ...empty, error: `${sport.toUpperCase()} PropLine odds paused (switch off)` };
    if (!allowSportCall(sport, false, nowMs, enabled)) {
      return hit ? { ...hit.snapshot, stale: true, error: `PropLine ${sport} daily budget reached` } : { ...empty, error: `PropLine ${sport} daily budget reached` };
    }
    const quotaCheck = await reserveProplineQuota(db, nowMs, { liveActive: false, borrowLive: false });
    if (!quotaCheck.allowed) return hit ? { ...hit.snapshot, stale: true, error: "PropLine daily quota reached" } : { ...empty, error: "PropLine daily quota reached" };
    const url = `${PROPLINE_BASE}/sports/${sportKey}/odds?markets=h2h,spreads,totals`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`PropLine ${res.status}`);
    const retrievedAt = new Date(nowMs).toISOString();
    const payload = await res.json();
    const fixtures = parseProplineSoccerOdds(payload, retrievedAt);
    const snapshot: ProplineSoccerSnapshot = { fixtures, fetchedAt: retrievedAt, stale: false, error: null };
    soccerCache.set(cacheKey, { at: nowMs, snapshot });
    return snapshot;
  } catch (e) {
    const message = e instanceof Error ? e.message : `PropLine ${sport} request failed`;
    return hit ? { ...hit.snapshot, stale: true, error: message } : { ...empty, error: message };
  }
}
