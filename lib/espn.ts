/* eslint-disable @typescript-eslint/no-explicit-any */
import { americanToDecimal } from "./format";

export const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";

export type EspnFetchResult = { data: any | null; ok: boolean };

const lastGood = new Map<string, unknown>();

export async function espnJson(url: string, force = false): Promise<any | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, force
        ? { cache: "no-store", signal: AbortSignal.timeout(8000) }
        : { next: { revalidate: 180 }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      lastGood.set(url, json);
      return json;
    } catch {
      if (attempt === 0) continue;
      return (lastGood.get(url) as any) ?? null;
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
};

function oddsStr(block: any, side: "home" | "draw" | "away"): string | null {
  const v = block?.moneyline?.[side]?.close?.odds ?? block?.moneyline?.[side]?.odds ?? null;
  return v === null || v === undefined ? null : String(v);
}

export function parseEspnOdds(comp: any): ParsedOdds | null {
  const o = comp?.odds?.[0];
  if (!o) return null;
  const homeAm = oddsStr(o, "home");
  const drawAm = oddsStr(o, "draw");
  const awayAm = oddsStr(o, "away");
  const overAm = o?.total?.over?.close?.odds ?? o?.total?.over?.odds ?? null;
  const underAm = o?.total?.under?.close?.odds ?? o?.total?.under?.odds ?? null;
  const totLine = Number(o?.total?.over?.close?.line?.replace(/^[ou]/, "") ?? o?.overUnder);
  const shLineRaw = o?.pointSpread?.home?.close?.line ?? null;
  const saLineRaw = o?.pointSpread?.away?.close?.line ?? null;
  const shAm = o?.pointSpread?.home?.close?.odds ?? o?.pointSpread?.home?.odds ?? null;
  const saAm = o?.pointSpread?.away?.close?.odds ?? o?.pointSpread?.away?.odds ?? null;
  const parsed: ParsedOdds = {
    provider: o?.provider?.name ?? "Sportsbook",
    home: americanToDecimal(homeAm),
    draw: americanToDecimal(drawAm),
    away: americanToDecimal(awayAm),
    homeAmerican: homeAm,
    drawAmerican: drawAm,
    awayAmerican: awayAm,
    totalLine: Number.isFinite(totLine) ? totLine : null,
    overOdds: americanToDecimal(overAm),
    underOdds: americanToDecimal(underAm),
    overAmerican: overAm ? String(overAm) : null,
    underAmerican: underAm ? String(underAm) : null,
    spreadHomeLine: shLineRaw !== null && Number.isFinite(Number(shLineRaw)) ? Number(shLineRaw) : null,
    spreadHomeOdds: americanToDecimal(shAm),
    spreadAwayLine: saLineRaw !== null && Number.isFinite(Number(saLineRaw)) ? Number(saLineRaw) : null,
    spreadAwayOdds: americanToDecimal(saAm),
    spreadHomeAmerican: shAm ? String(shAm) : null,
    spreadAwayAmerican: saAm ? String(saAm) : null,
    details: o?.details ?? null,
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
