import { americanToDecimal } from "./format";
import type { D1Like } from "./ledger-store";

export const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";

export type EspnFetchResult = { data: any | null; ok: boolean };

const lastGood = new Map<string, unknown>();
const lastGoodAt = new Map<string, string>();
const staleSince = new Map<string, string>();
const freshUntil = new Map<string, number>();
const fallbackSnapshots = new Map<string, { payload: any; at: string }>();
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

function providerKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.split("/").slice(0, 5).join("/")}`;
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
        fallbackSnapshots.set(url, { payload: parsed, at: row.fetched_at });
        return { payload: parsed, at: row.fetched_at };
      }
    }
  } catch {
    // A missing snapshot table or unavailable binding must never take the board down.
  }
  return null;
}

async function writeSnapshot(url: string, payload: any, at: string): Promise<void> {
  fallbackSnapshots.set(url, { payload, at });
  const now = Date.now();
  if (now - (lastSnapshotWrite.get(url) ?? 0) < SNAPSHOT_WRITE_EVERY_MS) return;
  lastSnapshotWrite.set(url, now);
  try {
    const db = await snapshotDb();
    if (!db) return;
    await db
      .prepare(
        `INSERT INTO feed_snapshots (url, payload, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
      )
      .bind(url, JSON.stringify(payload), at)
      .run();
  } catch {
    // Snapshotting is best effort; the in-memory copy still covers this instance.
  }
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
          ? { cache: "no-store", signal: AbortSignal.timeout(6000) }
          : { next: { revalidate: 20 }, signal: AbortSignal.timeout(6000) } as RequestInit,
      );
      if (res.status === 429) {
        const retryAfter = Number(res.headers?.get?.("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 15 * 60_000) : BREAKER_COOLDOWN_MS;
        openBreaker(provider, waitMs);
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
export async function espnJson(url: string, force = false): Promise<any | null> {
  const now = Date.now();
  const provider = providerKey(url);
  const breaker = breakers.get(provider);
  if (breaker && breaker.openUntil > now) return serveSnapshot(url);
  if (!force && (freshUntil.get(url) ?? 0) > now && lastGood.has(url)) return lastGood.get(url);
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
};

function oddsNum(block: any, side: "home" | "draw" | "away", kind: "open" | "close" | "current"): string | null {
  const ml = block?.moneyline?.[side];
  if (kind === "open") {
    const v = ml?.open?.odds ?? null;
    return v === null || v === undefined ? null : String(v);
  }
  if (kind === "close") {
    const v = ml?.close?.odds ?? null;
    return v === null || v === undefined ? null : String(v);
  }
  const v = ml?.current?.odds ?? ml?.close?.odds ?? ml?.odds ?? null;
  return v === null || v === undefined ? null : String(v);
}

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

function bestOf(entries: { odds: number | null; american: string | null; provider: string | null }[]): BestPrice | null {
  let best: BestPrice | null = null;
  for (const e of entries) {
    if (e.odds === null || !Number.isFinite(e.odds) || e.odds <= 1) continue;
    if (!best || e.odds > best.odds) best = { odds: e.odds, american: e.american, provider: e.provider };
  }
  return best;
}

export function parseEspnOdds(comp: any): ParsedOdds | null {
  const list: any[] = Array.isArray(comp?.odds) ? comp.odds.filter(Boolean) : [];
  const o = list[0];
  if (!o) return null;
  const homeAm = oddsNum(o, "home", "current");
  const drawAm = oddsNum(o, "draw", "current");
  const awayAm = oddsNum(o, "away", "current");
  const overAm = o?.total?.over?.close?.odds ?? o?.total?.over?.odds ?? null;
  const underAm = o?.total?.under?.close?.odds ?? o?.total?.under?.odds ?? null;
  const totLine = Number(o?.total?.over?.close?.line?.replace(/^[ou]/, "") ?? o?.overUnder);
  const shLineRaw = o?.pointSpread?.home?.close?.line ?? null;
  const saLineRaw = o?.pointSpread?.away?.close?.line ?? null;
  const shAm = o?.pointSpread?.home?.close?.odds ?? o?.pointSpread?.home?.odds ?? null;
  const saAm = o?.pointSpread?.away?.close?.odds ?? o?.pointSpread?.away?.odds ?? null;

  const mainTotalLine = Number.isFinite(totLine) ? totLine : null;
  const mainSpreadLine = shLineRaw !== null && Number.isFinite(Number(shLineRaw)) ? Number(shLineRaw) : null;
  const bookEntries = list.map((b) => {
    const prov = b?.provider?.name ?? null;
    const bHome = oddsNum(b, "home", "current");
    const bDraw = oddsNum(b, "draw", "current");
    const bAway = oddsNum(b, "away", "current");
    const bOver = b?.total?.over?.close?.odds ?? b?.total?.over?.odds ?? null;
    const bUnder = b?.total?.under?.close?.odds ?? b?.total?.under?.odds ?? null;
    const bTotalLineRaw = b?.total?.over?.close?.line ?? b?.total?.over?.line ?? b?.overUnder ?? null;
    const bTotLine = Number(String(bTotalLineRaw ?? "").replace(/^[ou]/, ""));
    const bShLineRaw = b?.pointSpread?.home?.close?.line ?? b?.pointSpread?.home?.line ?? null;
    const bShLine = bShLineRaw !== null && Number.isFinite(Number(bShLineRaw)) ? Number(bShLineRaw) : null;
    const bSh = b?.pointSpread?.home?.close?.odds ?? b?.pointSpread?.home?.odds ?? null;
    const bSa = b?.pointSpread?.away?.close?.odds ?? b?.pointSpread?.away?.odds ?? null;
    return {
      prov, bHome, bDraw, bAway, bOver, bUnder, bTotLine, bShLine, bSh, bSa,
    };
  }).filter((b) => b.bHome !== null || b.bDraw !== null || b.bAway !== null || b.bOver !== null || b.bSh !== null);

  const sameTotal = (line: number | null) => mainTotalLine === null ? true : line !== null && Math.abs(line - mainTotalLine) < 0.01;
  const sameSpread = (line: number | null) => mainSpreadLine === null ? true : line !== null && Math.abs(line - mainSpreadLine) < 0.01;
  const best: BestPrices = {
    home: bestOf(bookEntries.map((b) => ({ odds: americanToDecimal(b.bHome), american: b.bHome, provider: b.prov }))),
    draw: bestOf(bookEntries.map((b) => ({ odds: americanToDecimal(b.bDraw), american: b.bDraw, provider: b.prov }))),
    away: bestOf(bookEntries.map((b) => ({ odds: americanToDecimal(b.bAway), american: b.bAway, provider: b.prov }))),
    overOdds: bestOf(bookEntries.filter((b) => sameTotal(b.bTotLine)).map((b) => ({ odds: americanToDecimal(b.bOver), american: b.bOver, provider: b.prov }))),
    underOdds: bestOf(bookEntries.filter((b) => sameTotal(b.bTotLine)).map((b) => ({ odds: americanToDecimal(b.bUnder), american: b.bUnder, provider: b.prov }))),
    spreadHomeOdds: bestOf(bookEntries.filter((b) => sameSpread(b.bShLine)).map((b) => ({ odds: americanToDecimal(b.bSh), american: b.bSh, provider: b.prov }))),
    spreadAwayOdds: bestOf(bookEntries.filter((b) => sameSpread(b.bShLine)).map((b) => ({ odds: americanToDecimal(b.bSa), american: b.bSa, provider: b.prov }))),
  };
  const parsed: ParsedOdds = {
    provider: o?.provider?.name ?? "Sportsbook",
    home: americanToDecimal(homeAm),
    draw: americanToDecimal(drawAm),
    away: americanToDecimal(awayAm),
    homeAmerican: homeAm,
    drawAmerican: drawAm,
    awayAmerican: awayAm,
    totalLine: mainTotalLine,
    overOdds: americanToDecimal(overAm),
    underOdds: americanToDecimal(underAm),
    overAmerican: overAm ? String(overAm) : null,
    underAmerican: underAm ? String(underAm) : null,
    spreadHomeLine: mainSpreadLine,
    spreadHomeOdds: americanToDecimal(shAm),
    spreadAwayLine: saLineRaw !== null && Number.isFinite(Number(saLineRaw)) ? Number(saLineRaw) : null,
    spreadAwayOdds: americanToDecimal(saAm),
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
