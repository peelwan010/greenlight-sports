import { americanToDecimal } from "./format";

export const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";

export type EspnFetchResult = { data: any | null; ok: boolean };

const lastGood = new Map<string, unknown>();
const lastGoodAt = new Map<string, string>();
const staleSince = new Map<string, string>();

export interface EspnCacheInfo {
  stale: boolean;
  lastGoodAt: string | null;
}

export function espnCacheInfo(url: string): EspnCacheInfo {
  return { stale: staleSince.has(url), lastGoodAt: lastGoodAt.get(url) ?? null };
}

export function anyEspnStale(): boolean {
  return staleSince.size > 0;
}

export async function espnJson(url: string, force = false): Promise<any | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, force
        ? { cache: "no-store", signal: AbortSignal.timeout(8000) }
        : { next: { revalidate: 180 }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      lastGood.set(url, json);
      lastGoodAt.set(url, new Date().toISOString());
      staleSince.delete(url);
      return json;
    } catch {
      if (attempt === 0) continue;
      const cached = lastGood.get(url) as any;
      if (cached !== undefined) {
        if (!staleSince.has(url)) staleSince.set(url, new Date().toISOString());
        return cached;
      }
      return null;
    }
  }
  return null;
}

export function utcDateString(offsetDays = 0): string {
  const d = new Date();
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
