import { americanToDecimal } from "./format";
import type { BballStat, PlayerMarket } from "./basketball";
import type { BestPrice, ParsedOdds } from "./espn";
import { resolveLedgerDb, type D1Like } from "./ledger-store";
import { powerNoVig } from "./odds";

export const PROPLINE_BASE = "https://api.prop-line.com/v1";
export const PROPLINE_MARKETS = [
  "player_points",
  "player_rebounds",
  "player_assists",
  "player_threes",
  "player_points_rebounds_assists",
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

export interface ProplineSnapshot {
  markets: PlayerMarket[];
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
}

export const DAILY_REQUEST_GUARD = 900;
const FAILURE_BACKOFF_MS = 30_000;

let cache: { at: number; snapshot: ProplineSnapshot } | null = null;
const soccerCache = new Map<string, { at: number; snapshot: ProplineSoccerSnapshot }>();
let inFlightUntil = 0;
let failureUntil = 0;
let quota = { day: "", used: 0 };
let quotaScope: "shared" | "process" = "process";

export function clearProplineCache(): void {
  cache = null;
  soccerCache.clear();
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
    const deadline = Date.now() + IN_FLIGHT_TIMEOUT_MS;
    while (inFlightUntil > Date.now() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (cache) return cache.snapshot;
    if (inFlightUntil > Date.now()) return failureSnapshot("PropLine request still in progress");
  }
  inFlightUntil = Date.now() + IN_FLIGHT_TIMEOUT_MS + 500;
  const retrievedAt = new Date(nowMs).toISOString();
  // No shared in-flight promise: on Cloudflare Workers an I/O promise belongs to the
  // request that started it, and handing it to another request throws.
  try {
    const reservation = await reserveProplineQuota(await resolveLedgerDb(), nowMs);
    if (!reservation.allowed) return failureSnapshot("PropLine daily request guard reached");
    const url = `${PROPLINE_BASE}/sports/basketball_nba/odds?markets=${PROPLINE_MARKETS.join(",")}&bookmakers=${PROPLINE_BOOKMAKERS.join(",")}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
    const quotaCheck = await reserveProplineQuota(db, nowMs);
    if (!quotaCheck.allowed) return hit ? { ...hit.snapshot, stale: true, error: "PropLine daily quota reached" } : { ...empty, error: "PropLine daily quota reached" };
    const url = `${PROPLINE_BASE}/sports/${sportKey}/odds?markets=h2h,spreads,totals&bookmakers=${PROPLINE_BOOKMAKERS.join(",")}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`PropLine ${res.status}`);
    const retrievedAt = new Date(nowMs).toISOString();
    const fixtures = parseProplineSoccerOdds(await res.json(), retrievedAt);
    const snapshot: ProplineSoccerSnapshot = { fixtures, fetchedAt: retrievedAt, stale: false, error: null };
    soccerCache.set(league, { at: nowMs, snapshot });
    return snapshot;
  } catch (e) {
    const message = e instanceof Error ? e.message : "PropLine soccer request failed";
    return hit ? { ...hit.snapshot, stale: true, error: message } : { ...empty, error: message };
  }
}
