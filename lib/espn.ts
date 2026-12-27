import { americanToDecimal, oddsToDecimal } from "./format";
import { powerNoVig } from "./odds";
import type { D1Like } from "./ledger-store";
import { reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf } from "./d1-budget";

export const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";

export type EspnFetchResult = { data: any | null; ok: boolean };

const lastGood = new Map<string, unknown>();
const lastGoodAt = new Map<string, string>();
const staleSince = new Map<string, string>();
const freshUntil = new Map<string, number>();
const fallbackSnapshots = new Map<string, { payload: any; at: string; body?: string }>();
const lastSnapshotWrite = new Map<string, number>();

type Breaker = { failures: number; openUntil: number };
const breakers = new Map<string, Breaker>();

/** In-process result reuse for repeated requests. Live data is refreshed more often by callers using force. */
const FRESH_MS = 20_000;
const BREAKER_FAILURES = 3;
const BREAKER_COOLDOWN_MS = 60_000;
const SNAPSHOT_WRITE_EVERY_MS = 60_000;

export interface EspnCacheInfo {
  stale: boolean;
  lastGoodAt: string | null;
}

export interface EspnResilienceInfo {
  snapshot: boolean;
  breakerOpen: boolean;
  circuitOpenUntil: string | null;
}

/** Test hook: clear every in-process cache, in-flight request and circuit state. */
export function resetEspnResilience(): void {
  lastGood.clear();
  lastGoodAt.clear();
  staleSince.clear();
  freshUntil.clear();
  fallbackSnapshots.clear();
  lastSnapshotWrite.clear();
  breakers.clear();
}

export function espnCacheInfo(url: string): EspnCacheInfo {
  return { stale: staleSince.has(url), lastGoodAt: lastGoodAt.get(url) ?? null };
}

export function anyEspnStale(): boolean {
  return staleSince.size > 0;
}

const ESPN_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json",
};

/** Run async work with a fixed concurrency limit, preserving input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function providerKey(url: string): string {
  try {
    const u = new URL(url);
    // Scope per sport/league/endpoint so one failing endpoint cannot open the breaker for every feed.
    const parts = u.pathname.split("/").filter(Boolean);
    const endpoint = parts.slice(0, 6).join("/");
    return `${u.host}/${endpoint}`;
  } catch {
    return url;
  }
}

function snapshotDb(): Promise<D1Like | null> {
  return import("./ledger-store")
    .then((m) => m.resolveLedgerDb())
    .catch(() => null);
}

async function readSnapshot(url: string): Promise<{ payload: any; at: string } | null> {
  const mem = fallbackSnapshots.get(url);
  if (mem) return mem;
  try {
    const db = await snapshotDb();
    if (db) {
      const row = await db
        .prepare("SELECT payload, fetched_at FROM feed_snapshots WHERE url = ?")
        .bind(url)
        .first<{ payload: string; fetched_at: string }>();
      if (row?.payload) {
        const parsed = JSON.parse(row.payload);
        fallbackSnapshots.set(url, { payload: parsed, at: row.fetched_at, body: row.payload });
        return { payload: parsed, at: row.fetched_at };
      }
    }
  } catch {
    // A missing snapshot table or unavailable binding must never take the board down.
  }
  return null;
}

async function writeSnapshot(url: string, payload: any, at: string): Promise<void> {
  const body = JSON.stringify(payload);
  const prev = fallbackSnapshots.get(url);
  const unchanged = prev !== undefined && (prev.body ?? JSON.stringify(prev.payload)) === body;
  fallbackSnapshots.set(url, { payload, at, body });
  if (unchanged) return;
  const now = Date.now();
  if (now - (lastSnapshotWrite.get(url) ?? 0) < SNAPSHOT_WRITE_EVERY_MS) return;
  lastSnapshotWrite.set(url, now);
  try {
    const db = await snapshotDb();
    if (!db) return;
    const budget = await reserveD1WritesBudget(db, 2, { live: false, reserve: true });
    if (!budget.allowed) return;
    const res = await db
      .prepare(
        `INSERT INTO feed_snapshots (url, payload, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
      )
      .bind(url, body, at)
      .run();
    await reconcileD1WritesBudget(db, { reserved: 2, actual: rowsWrittenOf(res, 1), live: false, reserve: true });
  } catch {
    // Snapshotting is best effort; the in-memory copy still covers this instance.
  }
}

/** Serve the newest cached copy without touching the network. */
export async function espnCachedJson(url: string): Promise<any | null> {
  if (lastGood.has(url)) return lastGood.get(url);
  const snap = await readSnapshot(url);
  if (!snap) return null;
  lastGood.set(url, snap.payload);
  lastGoodAt.set(url, snap.at);
  return snap.payload;
}

/** Snapshot fetch times (epoch ms), keyed by URL, used to rotate refreshes stalest-first. */
export async function espnSnapshotTimes(likePattern: string): Promise<Map<string, number>> {
  const times = new Map<string, number>();
  try {
    const db = await snapshotDb();
    if (!db) return times;
    const res = await db
      .prepare("SELECT url, fetched_at FROM feed_snapshots WHERE url LIKE ?")
      .bind(likePattern)
      .all<{ url: string; fetched_at: string }>();
    for (const row of res?.results ?? []) {
      const at = Date.parse(row.fetched_at);
      if (Number.isFinite(at)) times.set(row.url, at);
    }
  } catch {
    // Ordering falls back to declaration order when the snapshot table is unavailable.
  }
  return times;
}

function markStale(url: string, at: string | null): void {
  if (!staleSince.has(url)) staleSince.set(url, new Date().toISOString());
  if (at && !lastGoodAt.has(url)) lastGoodAt.set(url, at);
}

function openBreaker(provider: string, ms: number): void {
  breakers.set(provider, { failures: BREAKER_FAILURES, openUntil: Date.now() + ms });
}

function recordFailure(provider: string): void {
  const cur = breakers.get(provider) ?? { failures: 0, openUntil: 0 };
  if (cur.openUntil > Date.now()) return;
  const failures = cur.failures + 1;
  breakers.set(provider, {
    failures,
    openUntil: failures >= BREAKER_FAILURES ? Date.now() + BREAKER_COOLDOWN_MS : 0,
  });
}

async function serveSnapshot(url: string): Promise<any | null> {
  if (lastGood.has(url)) {
    markStale(url, lastGoodAt.get(url) ?? null);
    return lastGood.get(url);
  }
  const snap = await readSnapshot(url);
  if (snap) {
    lastGood.set(url, snap.payload);
    lastGoodAt.set(url, snap.at);
    markStale(url, snap.at);
    return snap.payload;
  }
  markStale(url, null);
  return null;
}

export function espnResilienceInfo(url: string): EspnResilienceInfo {
  const b = breakers.get(providerKey(url));
  return {
    snapshot: fallbackSnapshots.has(url),
    breakerOpen: Boolean(b && b.openUntil > Date.now()),
    circuitOpenUntil: b && b.openUntil > Date.now() ? new Date(b.openUntil).toISOString() : null,
  };
}

async function fetchEspn(url: string, force: boolean): Promise<any | null> {
  const provider = providerKey(url);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(
        url,
        force
          ? { cache: "no-store", headers: ESPN_HEADERS, signal: AbortSignal.timeout(6000) }
          : { next: { revalidate: 20 }, headers: ESPN_HEADERS, signal: AbortSignal.timeout(6000) } as RequestInit,
      );
      if (res.status === 429) {
        const retryAfter = Number(res.headers?.get?.("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 15 * 60_000) : BREAKER_COOLDOWN_MS;
        openBreaker(provider, waitMs);
        break;
      }
      if (res.status === 403) {
        // Akamai rate limiting: retrying immediately makes the block worse.
        recordFailure(provider);
        break;
      }
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      const at = new Date().toISOString();
      lastGood.set(url, json);
      lastGoodAt.set(url, at);
      freshUntil.set(url, Date.now() + FRESH_MS);
      staleSince.delete(url);
      breakers.delete(provider);
      await writeSnapshot(url, json, at);
      return json;
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      if (attempt === 0 && !timedOut) continue;
      recordFailure(provider);
    }
  }
  return serveSnapshot(url);
}

/**
 * Fetch an ESPN JSON endpoint with resilience in order:
 * 1. reuse a fresh in-process response (unless force),
 * 2. respect an open circuit breaker (after 3 failures or a 429),
 * 3. on failure, serve the last-good in-memory response, then the durable D1 snapshot.
 *
 * Deliberately no shared in-flight promise: on Cloudflare Workers a promise that
 * performs I/O belongs to the request that started it, so handing it to another
 * request throws and returned intermittent 500s. Concurrent callers each fetch.
 */
export async function espnJson(url: string, force = false, budget?: { remaining: number; skipped?: Set<string> }): Promise<any | null> {
  const now = Date.now();
  const provider = providerKey(url);
  const breaker = breakers.get(provider);
  if (breaker && breaker.openUntil > now) return serveSnapshot(url);
  if (!force && (freshUntil.get(url) ?? 0) > now && lastGood.has(url)) return lastGood.get(url);
  if (budget) {
    if (budget.remaining <= 0) {
      budget.skipped?.add(url);
      return espnCachedJson(url);
    }
    budget.remaining -= 1;
  }
  return fetchEspn(url, force);
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

/** YYYYMMDD of the IST calendar day `offsetDays` away from `now`. */
export function istDateString(offsetDays = 0, now = new Date()): string {
  return utcDateString(offsetDays, new Date(now.getTime() + IST_OFFSET_MS));
}

export function utcDateString(offsetDays = 0, now = new Date()): string {
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function utcIsoDate(offsetDays = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export interface OddsSnapshot {
  home: number | null;
  draw: number | null;
  away: number | null;
  totalLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
  spreadHomeLine: number | null;
  spreadHomeOdds: number | null;
  spreadAwayOdds: number | null;
}

export interface BestPrice {
  odds: number;
  american: string | null;
  provider: string | null;
  /** Exact value returned by the provider, kept for auditing price checks. */
  original: string | null;
  /** No-vig probability for this selection from the same bookmaker and market. */
  noVigProb: number | null;
}

export interface BestPrices {
  home: BestPrice | null;
  draw: BestPrice | null;
  away: BestPrice | null;
  overOdds: BestPrice | null;
  underOdds: BestPrice | null;
  spreadHomeOdds: BestPrice | null;
  spreadAwayOdds: BestPrice | null;
}

export type ParsedOdds = {
  provider: string;
  home: number | null;
  draw: number | null;
  away: number | null;
  homeAmerican: string | null;
  drawAmerican: string | null;
  awayAmerican: string | null;
  totalLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
  overAmerican: string | null;
  underAmerican: string | null;
  spreadHomeLine: number | null;
  spreadHomeOdds: number | null;
  spreadAwayLine: number | null;
  spreadAwayOdds: number | null;
  spreadHomeAmerican: string | null;
  spreadAwayAmerican: string | null;
  details: string | null;
  opening: OddsSnapshot | null;
  closing: OddsSnapshot | null;
  best: BestPrices | null;
  bookCount: number;
  quotedAt?: string | null;
};

function snapshotOf(o: any, kind: "open" | "close" | "current"): OddsSnapshot | null {
  const part: "open" | "close" = kind === "open" ? "open" : "close";
  const ml = (side: "home" | "draw" | "away") => {
    if (kind === "current") return o?.moneyline?.[side]?.close?.odds ?? o?.moneyline?.[side]?.odds ?? null;
    return o?.moneyline?.[side]?.[part]?.odds ?? null;
  };
  const totalSide = (side: "over" | "under") => {
    if (kind === "current") return o?.total?.[side]?.close?.odds ?? o?.total?.[side]?.odds ?? null;
    return o?.total?.[side]?.[part]?.odds ?? null;
  };
  const totalLineRaw = kind === "current"
    ? o?.total?.over?.close?.line ?? o?.overUnder ?? null
    : o?.total?.over?.[part]?.line ?? null;
  const spHome = kind === "current" ? o?.pointSpread?.home?.close : o?.pointSpread?.home?.[part];
  const spAway = kind === "current" ? o?.pointSpread?.away?.close : o?.pointSpread?.away?.[part];
  const num = (raw: any) => {
    const v = Number(String(raw ?? "").replace(/^[ou]/, ""));
    return raw !== null && raw !== undefined && Number.isFinite(v) ? v : null;
  };
  const snap: OddsSnapshot = {
    home: americanToDecimal(ml("home")),
    draw: americanToDecimal(ml("draw")),
    away: americanToDecimal(ml("away")),
    totalLine: num(totalLineRaw),
    overOdds: americanToDecimal(totalSide("over")),
    underOdds: americanToDecimal(totalSide("under")),
    spreadHomeLine: num(spHome?.line),
    spreadHomeOdds: americanToDecimal(spHome?.odds),
    spreadAwayOdds: americanToDecimal(spAway?.odds),
  };
  const any = snap.home !== null || snap.draw !== null || snap.away !== null || snap.overOdds !== null || snap.underOdds !== null || snap.spreadHomeOdds !== null;
  return any ? snap : null;
}

type BookEntry = {
  odds: number | null;
  american: string | null;
  provider: string | null;
  noVigProb: number | null;
};

function bestOf(entries: BookEntry[]): BestPrice | null {
  let best: BestPrice | null = null;
  for (const e of entries) {
    if (e.odds === null || !Number.isFinite(e.odds) || e.odds <= 1) continue;
    if (!best || e.odds > best.odds) {
      best = {
        odds: e.odds,
        american: e.american,
        provider: e.provider,
        original: e.american,
        noVigProb: e.noVigProb,
      };
    }
  }
  return best;
}

function lineNumber(raw: unknown): number | null {
  const v = Number(String(raw ?? "").replace(/^[ou]/, ""));
  return raw !== null && raw !== undefined && raw !== "" && Number.isFinite(v) ? v : null;
}

/** Latest price block: live `current`, else ESPN's `close`/`open` snapshots, else the legacy flat fields. */
function latestOf(node: any): any {
  if (!node) return null;
  return node.current ?? node.close ?? node.open ?? node;
}

/** Current (not closing) snapshot for one side of the moneyline. */
function currentMoneyline(block: any, side: "home" | "draw" | "away"): string | null {
  const ml = block?.moneyline?.[side];
  const v = latestOf(ml)?.odds ?? null;
  return v === null || v === undefined ? null : String(v);
}

/** Total line and prices from one snapshot of the same bookmaker. */
function currentTotal(block: any): { line: number | null; overRaw: string | null; underRaw: string | null } {
  const overCur = latestOf(block?.total?.over);
  const underCur = latestOf(block?.total?.under);
  const overRaw = overCur?.odds ?? null;
  const underRaw = underCur?.odds ?? null;
  const line = lineNumber(overCur?.line ?? block?.overUnder);
  return {
    line,
    overRaw: overRaw === null || overRaw === undefined ? null : String(overRaw),
    underRaw: underRaw === null || underRaw === undefined ? null : String(underRaw),
  };
}

/** Spread line and prices from one snapshot of the same bookmaker. */
function currentSpread(block: any): { homeLine: number | null; awayLine: number | null; homeRaw: string | null; awayRaw: string | null } {
  const h = latestOf(block?.pointSpread?.home);
  const a = latestOf(block?.pointSpread?.away);
  return {
    homeLine: lineNumber(h?.line),
    awayLine: lineNumber(a?.line),
    homeRaw: h?.odds === null || h?.odds === undefined ? null : String(h.odds),
    awayRaw: a?.odds === null || a?.odds === undefined ? null : String(a.odds),
  };
}

/** ESPN returns American odds; decimal-looking values are left as decimals. */
function espnDecimal(raw: string | null | undefined): number | null {
  return oddsToDecimal(raw, "american");
}

function summaryAmerican(...nodes: any[]): string | null {
  for (const node of nodes) {
    const raw = node?.american;
    if (raw !== null && raw !== undefined && raw !== "") return String(raw);
  }
  return null;
}

function summaryLine(...nodes: any[]): number | null {
  for (const node of nodes) {
    const raw = node?.alternateDisplayValue ?? node?.american ?? node?.line ?? node?.value;
    const line = lineNumber(raw);
    if (line !== null) return line;
  }
  return null;
}

/**
 * ESPN's summary endpoint nests odds under homeTeamOdds/awayTeamOdds/current while the
 * scoreboard uses moneyline/total/pointSpread. Flatten the summary shape onto the scoreboard shape.
 */
export function normalizeEspnOddsBook(book: any): any {
  if (!book || typeof book !== "object") return book;
  if (book.moneyline || book.total || book.pointSpread) return book;
  const homeT = book.homeTeamOdds;
  const awayT = book.awayTeamOdds;
  const cur = book.current ?? {};
  if (!homeT && !awayT && !cur.total) return book;
  const curHome = cur.homeTeamOdds ?? homeT?.current;
  const curAway = cur.awayTeamOdds ?? awayT?.current;
  const homeMl =
    summaryAmerican(curHome?.moneyLine, homeT?.current?.moneyLine) ??
    (homeT?.moneyLine !== null && homeT?.moneyLine !== undefined && typeof homeT.moneyLine !== "object" ? String(homeT.moneyLine) : null);
  const awayMl =
    summaryAmerican(curAway?.moneyLine, awayT?.current?.moneyLine) ??
    (awayT?.moneyLine !== null && awayT?.moneyLine !== undefined && typeof awayT.moneyLine !== "object" ? String(awayT.moneyLine) : null);
  const drawMl = summaryAmerican(cur.drawTeamOdds?.moneyLine, book.drawTeamOdds?.current?.moneyLine, book.drawTeamOdds?.moneyLine);
  const overMl = summaryAmerican(cur.over, cur.total?.over, book.total?.over) ?? (cur.over?.american ? String(cur.over.american) : null);
  const underMl = summaryAmerican(cur.under, cur.total?.under, book.total?.under) ?? (cur.under?.american ? String(cur.under.american) : null);
  const totalLine = summaryLine(cur.total, book.total, { value: book.overUnder });
  const homeSpreadLine = summaryLine(curHome?.pointSpread, homeT?.current?.pointSpread);
  const awaySpreadLine = summaryLine(curAway?.pointSpread, awayT?.current?.pointSpread);
  const homeSpreadOdds =
    summaryAmerican(curHome?.spread, curHome?.spreadOdds, homeT?.current?.spread) ??
    (homeT?.spreadOdds !== null && homeT?.spreadOdds !== undefined ? String(homeT.spreadOdds) : null);
  const awaySpreadOdds =
    summaryAmerican(curAway?.spread, curAway?.spreadOdds, awayT?.current?.spread) ??
    (awayT?.spreadOdds !== null && awayT?.spreadOdds !== undefined ? String(awayT.spreadOdds) : null);
  return {
    ...book,
    provider: book.provider ?? { name: "ESPN" },
    moneyline: {
      home: { current: { odds: homeMl } },
      away: { current: { odds: awayMl } },
      draw: drawMl ? { current: { odds: drawMl } } : undefined,
    },
    total: {
      over: { current: { odds: overMl, line: totalLine } },
      under: { current: { odds: underMl, line: totalLine } },
    },
    pointSpread: {
      home: { current: { odds: homeSpreadOdds, line: homeSpreadLine } },
      away: { current: { odds: awaySpreadOdds, line: awaySpreadLine } },
    },
  };
}

export function parseEspnOdds(comp: any): ParsedOdds | null {
  const rawList: any[] = Array.isArray(comp?.odds) ? comp.odds.filter(Boolean) : [];
  const list: any[] = rawList.map(normalizeEspnOddsBook);
  const o = list[0];
  if (!o) return null;
  const homeAm = currentMoneyline(o, "home");
  const drawAm = currentMoneyline(o, "draw");
  const awayAm = currentMoneyline(o, "away");
  const tot = currentTotal(o);
  const sp = currentSpread(o);
  const overAm = tot.overRaw;
  const underAm = tot.underRaw;
  const mainTotalLine = tot.line;
  const mainSpreadLine = sp.homeLine;
  const mainAwaySpreadLine = sp.awayLine;
  const shAm = sp.homeRaw;
  const saAm = sp.awayRaw;

  const bookEntries = list.map((b) => {
    const prov = b?.provider?.name ?? null;
    const homeRaw = currentMoneyline(b, "home");
    const drawRaw = currentMoneyline(b, "draw");
    const awayRaw = currentMoneyline(b, "away");
    const total = currentTotal(b);
    const spread = currentSpread(b);
    const home = espnDecimal(homeRaw);
    const draw = espnDecimal(drawRaw);
    const away = espnDecimal(awayRaw);
    const over = espnDecimal(total.overRaw);
    const under = espnDecimal(total.underRaw);
    const spHome = espnDecimal(spread.homeRaw);
    const spAway = espnDecimal(spread.awayRaw);
    const mlProbs = draw !== null ? powerNoVig([home, draw, away]) : powerNoVig([home, away]);
    const hNv = mlProbs[0] ?? null;
    const dNv = draw !== null ? mlProbs[1] ?? null : null;
    const aNv = draw !== null ? mlProbs[2] ?? null : mlProbs[1] ?? null;
    const totNoVig = powerNoVig([over, under]);
    const spNoVig = powerNoVig([spHome, spAway]);
    return {
      prov,
      home: { odds: home, american: homeRaw, provider: prov, noVigProb: hNv },
      draw: { odds: draw, american: drawRaw, provider: prov, noVigProb: dNv },
      away: { odds: away, american: awayRaw, provider: prov, noVigProb: aNv },
      totalLine: total.line,
      over: { odds: over, american: total.overRaw, provider: prov, noVigProb: totNoVig[0] ?? null },
      under: { odds: under, american: total.underRaw, provider: prov, noVigProb: totNoVig[1] ?? null },
      spreadHomeLine: spread.homeLine,
      spreadAwayLine: spread.awayLine,
      spreadHome: { odds: spHome, american: spread.homeRaw, provider: prov, noVigProb: spNoVig[0] ?? null },
      spreadAway: { odds: spAway, american: spread.awayRaw, provider: prov, noVigProb: spNoVig[1] ?? null },
    };
  }).filter((b) => b.home.odds !== null || b.draw.odds !== null || b.away.odds !== null || b.over.odds !== null || b.spreadHome.odds !== null);

  const sameTotal = (line: number | null) => mainTotalLine === null ? true : line !== null && Math.abs(line - mainTotalLine) < 0.01;
  const sameSpread = (line: number | null, other: number | null) => {
    if (mainSpreadLine === null) return true;
    if (line === null) return false;
    if (Math.abs(line - mainSpreadLine) >= 0.01) return false;
    if (mainAwaySpreadLine === null) return true;
    return other !== null && Math.abs(other - mainAwaySpreadLine) < 0.01;
  };
  const best: BestPrices = {
    home: bestOf(bookEntries.map((b) => b.home)),
    draw: bestOf(bookEntries.map((b) => b.draw)),
    away: bestOf(bookEntries.map((b) => b.away)),
    overOdds: bestOf(bookEntries.filter((b) => sameTotal(b.totalLine)).map((b) => b.over)),
    underOdds: bestOf(bookEntries.filter((b) => sameTotal(b.totalLine)).map((b) => b.under)),
    spreadHomeOdds: bestOf(bookEntries.filter((b) => sameSpread(b.spreadHomeLine, b.spreadAwayLine)).map((b) => b.spreadHome)),
    spreadAwayOdds: bestOf(bookEntries.filter((b) => sameSpread(b.spreadHomeLine, b.spreadAwayLine)).map((b) => b.spreadAway)),
  };
  const parsed: ParsedOdds = {
    provider: o?.provider?.name ?? "Sportsbook",
    quotedAt: new Date().toISOString(),
    home: espnDecimal(homeAm),
    draw: espnDecimal(drawAm),
    away: espnDecimal(awayAm),
    homeAmerican: homeAm,
    drawAmerican: drawAm,
    awayAmerican: awayAm,
    totalLine: mainTotalLine,
    overOdds: espnDecimal(overAm),
    underOdds: espnDecimal(underAm),
    overAmerican: overAm ? String(overAm) : null,
    underAmerican: underAm ? String(underAm) : null,
    spreadHomeLine: mainSpreadLine,
    spreadHomeOdds: espnDecimal(shAm),
    spreadAwayLine: sp.awayLine,
    spreadAwayOdds: espnDecimal(saAm),
    spreadHomeAmerican: shAm ? String(shAm) : null,
    spreadAwayAmerican: saAm ? String(saAm) : null,
    details: o?.details ?? null,
    opening: snapshotOf(o, "open"),
    closing: snapshotOf(o, "close"),
    best,
    bookCount: bookEntries.length,
  };
  return parsed;
}

export function parseCompetitors(comp: any) {
  const cs: any[] = comp?.competitors ?? [];
  const home = cs.find((c) => c.homeAway === "home");
  const away = cs.find((c) => c.homeAway === "away");
  return { home, away };
}

export function eventStatus(ev: any): { state: string; detail: string; completed: boolean } {
  const st = ev?.status ?? ev?.competitions?.[0]?.status ?? {};
  const type = st.type ?? {};
  return {
    state: String(type.state ?? "pre"),
    detail: String(type.detail ?? type.shortDetail ?? type.description ?? ""),
    completed: Boolean(type.completed) || type.state === "post",
  };
}
