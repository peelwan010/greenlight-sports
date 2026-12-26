import type { LiveBoard, LiveBasketballGame, LiveFootballMatch, LiveMlbGame, LiveTennisMatch, LiveTip } from "./live";
import type { LiveEvent, PlayEvent } from "./live-feed/types";
import { predictFootballLive } from "./live-football";
import { predictBasketballLive } from "./live-basketball";
import { predictBaseballLive } from "./live-baseball";
import { predictTennisLive } from "./live-tennis";
import { clamp } from "./math";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports";
const DIRECT_POLL_TIMEOUT_MS = 8_000;

export interface DirectPollOptions {
  fetchImpl?: typeof fetch;
  now?: number;
}

export interface DirectPollResult {
  board: LiveBoard;
  checkedAt: string;
  updated: number;
  ended: number;
  errors: string[];
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function scoreNum(v: unknown): number {
  if (v && typeof v === "object") {
    const o = v as { value?: unknown; displayValue?: unknown };
    return num(o.value ?? o.displayValue);
  }
  return num(v);
}

function parseClockSec(display: string): number {
  const m = String(display ?? "").match(/(\d+):(\d+)/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function parseMinute(status: any): number {
  const display = String(status?.displayClock ?? status?.detail ?? "");
  const m = display.match(/(\d+)(?:\+(\d+))?/);
  return m ? Number(m[1]) + Number(m[2] ?? 0) : 0;
}

function liveTip(
  labelFor: (key: "home" | "draw" | "away") => string,
  probs: { home: number; draw: number; away: number },
  pre: { home: number; draw: number; away: number },
): LiveTip {
  const entries: ["home" | "draw" | "away", number][] = [
    ["home", probs.home],
    ["draw", probs.draw],
    ["away", probs.away],
  ];
  entries.sort((a, b) => b[1] - a[1]);
  const [key, prob] = entries[0];
  return {
    label: labelFor(key),
    prob,
    fairOdds: prob > 0 ? 1 / prob : 0,
    delta: prob - pre[key],
    strength: prob >= 0.6 ? "strong" : prob >= 0.45 ? "lean" : "thin",
  };
}

function updatedMeta(
  meta: LiveFootballMatch["meta"],
  nowIso: string,
  quality: Partial<Pick<LiveFootballMatch["meta"], "hasStats" | "hasEvents" | "hasBoxscore">>,
): LiveFootballMatch["meta"] {
  return {
    ...meta,
    sources: Array.from(new Set([...(meta.sources ?? []), "espn-direct"])),
    updatedAt: nowIso,
    ...quality,
  };
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_POLL_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    const err = e as { name?: string; message?: string };
    throw new Error(err?.name === "AbortError" ? "timeout" : String(err?.message ?? "request failed"));
  } finally {
    clearTimeout(timer);
  }
}

function scoreboardEvents(json: any): any[] {
  return Array.isArray(json?.events) ? json.events : [];
}

function eventById(events: any[]): Map<string, any> {
  const map = new Map<string, any>();
  for (const ev of events) {
    if (ev?.id != null) map.set(String(ev.id), ev);
  }
  return map;
}

function sideCompetitors(comp: any): { home: any; away: any; homeId: string; awayId: string } | null {
  const cs: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
  if (cs.length < 2) return null;
  const home = cs.find((c) => c?.homeAway === "home") ?? cs[0];
  const away = cs.find((c) => c?.homeAway === "away") ?? cs.find((c) => c !== home) ?? cs[1];
  return {
    home,
    away,
    homeId: String(home?.team?.id ?? home?.id ?? ""),
    awayId: String(away?.team?.id ?? away?.id ?? ""),
  };
}

function stateOf(status: any): string {
  return String(status?.type?.state ?? status?.state ?? "");
}

function parseFootballStats(summary: any): { home: Record<string, number>; away: Record<string, number> } {
  const out = { home: {} as Record<string, number>, away: {} as Record<string, number> };
  for (const t of summary?.boxscore?.teams ?? []) {
    const side = t?.homeAway === "away" ? "away" : "home";
    for (const s of t?.statistics ?? []) {
      const name = String(s?.name ?? "");
      if (!name) continue;
      out[side][name] = num(String(s?.displayValue ?? "").replace(/%$/, ""));
    }
  }
  return out;
}

function parseFootballEvents(summary: any, homeId: string, awayId: string): { events: LiveEvent[]; redHome: number; redAway: number } {
  const athleteSide = new Map<string, "home" | "away">();
  for (const side of summary?.rosters ?? []) {
    const s = side?.homeAway === "away" ? "away" : "home";
    for (const p of side?.roster ?? []) {
      const id = String(p?.athlete?.id ?? "");
      if (id) athleteSide.set(id, s);
    }
  }
  const events: LiveEvent[] = [];
  let redHome = 0;
  let redAway = 0;
  for (const ke of summary?.keyEvents ?? []) {
    const typeText = String(ke?.type?.text ?? "");
    const low = typeText.toLowerCase();
    const text = String(ke?.text ?? typeText);
    const minute = num(ke?.clock?.value) > 0 ? num(ke?.clock?.value) / 60 : parseMinute({ displayClock: ke?.clock?.displayValue ?? text });
    const period = num(ke?.period?.number, 1);
    const participants: any[] = Array.isArray(ke?.participants) ? ke.participants : [];
    let side: "home" | "away" | "neutral" = "neutral";
    for (const p of participants) {
      const s = athleteSide.get(String(p?.athlete?.id ?? ""));
      if (s) {
        side = s;
        break;
      }
    }
    if (side === "neutral" && ke?.team?.id) {
      if (String(ke.team.id) === String(homeId)) side = "home";
      else if (String(ke.team.id) === String(awayId)) side = "away";
    }
    let type: LiveEvent["type"] = "other";
    if (/own goal/.test(low)) type = "own_goal";
    else if (/penalty/.test(low) && /(goal|scored|converted)/.test(low)) type = "penalty";
    else if (/\bgoal\b/.test(low) || low.startsWith("goal")) type = "goal";
    else if (/yellow/.test(low)) type = "yellow";
    else if (/\bred\b/.test(low) || /red card/.test(low)) type = "red";
    else if (/substitution/.test(low)) type = "sub";
    else if (/\bvar\b/.test(low)) type = "var";
    if (type === "red") {
      if (side === "home") redHome++;
      else if (side === "away") redAway++;
    }
    events.push({
      minute,
      period,
      type,
      side,
      text,
      player: String(participants[0]?.athlete?.displayName ?? "") || undefined,
      clock: String(ke?.clock?.displayValue ?? ""),
    });
  }
  events.sort((a, b) => a.minute - b.minute);
  return { events, redHome, redAway };
}

function parseMadeAttempt(v: unknown): [number, number] {
  const m = String(v ?? "").match(/(\d+)\s*-\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}

function parseBasketballStats(summary: any, homeId: string, awayId: string): { home: Record<string, number>; away: Record<string, number> } {
  const home: Record<string, number> = {};
  const away: Record<string, number> = {};
  for (const t of summary?.boxscore?.teams ?? []) {
    const teamId = String(t?.team?.id ?? "");
    const target = teamId === homeId ? home : teamId === awayId ? away : null;
    if (!target) continue;
    const pairKeys: Record<string, [string, string]> = {
      "fieldGoalsMade-fieldGoalsAttempted": ["fgm", "fga"],
      "threePointFieldGoalsMade-threePointFieldGoalsAttempted": ["tpm", "tpa"],
      "freeThrowsMade-freeThrowsAttempted": ["ftm", "fta"],
    };
    for (const s of t?.statistics ?? []) {
      const name = String(s?.name ?? "");
      const value = String(s?.displayValue ?? "");
      if (pairKeys[name]) {
        const [made, att] = parseMadeAttempt(value);
        target[pairKeys[name][0]] = made;
        target[pairKeys[name][1]] = att;
      } else if (/^\d+-\d+$/.test(value)) {
        const [made, att] = value.split("-").map(Number);
        target[`${name.replace(/[^a-zA-Z]+/g, "_")}_made`] = made;
        target[`${name.replace(/[^a-zA-Z]+/g, "_")}_att`] = att;
      } else {
        target[name] = num(value);
      }
    }
  }
  return { home, away };
}

function parsePlays(summary: any, homeId: string, awayId: string, fallbackPeriod: number): PlayEvent[] {
  return (Array.isArray(summary?.plays) ? summary.plays : []).map((p: any) => {
    const teamId = String(p?.team?.id ?? "");
    const clock = String(p?.clock?.displayValue ?? "");
    return {
      period: num(p?.period?.number ?? p?.period, fallbackPeriod),
      clockSec: parseClockSec(clock),
      clock,
      homeScore: num(p?.homeScore),
      awayScore: num(p?.awayScore),
      scoring: Boolean(p?.scoringPlay),
      scoreValue: num(p?.scoreValue),
      teamSide: teamId === homeId ? "home" : teamId === awayId ? "away" : null,
      text: String(p?.text ?? ""),
    };
  });
}

function parseMlbStatMap(statistics: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of Array.isArray(statistics) ? statistics : []) {
    const name = String((s as any)?.name ?? (s as any)?.abbreviation ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (!name) continue;
    const v = Number((s as any)?.value ?? (s as any)?.displayValue);
    if (Number.isFinite(v)) out[name] = v;
  }
  return out;
}

function parseMlbStats(summary: any, homeId: string, awayId: string): { home: Record<string, number>; away: Record<string, number> } {
  const home: Record<string, number> = {};
  const away: Record<string, number> = {};
  for (const t of summary?.boxscore?.teams ?? []) {
    const teamId = String(t?.team?.id ?? "");
    const target = teamId === homeId ? home : teamId === awayId ? away : null;
    if (!target) continue;
    const m = parseMlbStatMap(t?.statistics);
    target.runs = m.runs ?? 0;
    target.hits = m.hits ?? 0;
    target.errors = m.errors ?? 0;
    target.homeRuns = m.homeruns ?? 0;
    target.strikeOuts = m.strikeouts ?? 0;
    target.baseOnBalls = m.walks ?? m.baseonballs ?? 0;
  }
  return { home, away };
}

function basketballProgress(period: number, clockLeftMin: number): number {
  if (period <= 4) return clamp(((period - 1) * 12 + (12 - clamp(clockLeftMin, 0, 12))) / 48, 0, 1);
  return clamp(1 + ((period - 5) * 5 + (5 - clamp(clockLeftMin, 0, 5))) / 48, 1, 1.25);
}

function parseClockLeftMin(clock: string): number | null {
  const m = String(clock ?? "").match(/(\d+):(\d+)/);
  if (!m) return null;
  return Number(m[1]) + Number(m[2]) / 60;
}

interface TennisCompData {
  id: string;
  state: string;
  detail: string;
  sets: Array<{ a: number; b: number }>;
  setsA: number;
  setsB: number;
  gamesA: number;
  gamesB: number;
  serveFirst: "a" | "b";
  homeName: string;
  awayName: string;
}

function parseTennisComps(json: any, slug: string): Map<string, TennisCompData> {
  const map = new Map<string, TennisCompData>();
  for (const ev of scoreboardEvents(json)) {
    for (const grouping of ev?.groupings ?? []) {
      for (const comp of grouping?.competitions ?? []) {
        const cs: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
        if (cs.length < 2) continue;
        const homeC = cs.find((c) => c?.homeAway === "home") ?? cs[0];
        const awayC = cs.find((c) => c !== homeC) ?? cs[1];
        const toInt = (v: unknown): number | null => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.round(n) : null;
        };
        const la = (homeC?.linescores ?? []).map((l: any) => toInt(l?.value));
        const lb = (awayC?.linescores ?? []).map((l: any) => toInt(l?.value));
        const sets: Array<{ a: number; b: number }> = [];
        let setsA = 0;
        let setsB = 0;
        let gamesA = 0;
        let gamesB = 0;
        const len = Math.max(la.length, lb.length);
        for (let i = 0; i < len; i++) {
          const a = la[i];
          const b = lb[i];
          if (a == null || b == null) break;
          const complete = (Math.max(a, b) >= 6 && Math.abs(a - b) >= 2) || Math.max(a, b) >= 7;
          if (complete) {
            sets.push({ a, b });
            if (a > b) setsA++;
            else setsB++;
          } else {
            gamesA = a;
            gamesB = b;
          }
        }
        const homeName = String(homeC?.athlete?.displayName ?? "Player 1");
        const awayName = String(awayC?.athlete?.displayName ?? "Player 2");
        const id = `${slug}:${ev?.id ?? "event"}:${comp?.id ?? `${homeName}-${awayName}`}`;
        map.set(id, {
          id,
          state: stateOf(comp?.status),
          detail: String(comp?.status?.type?.detail ?? ""),
          sets,
          setsA,
          setsB,
          gamesA,
          gamesB,
          serveFirst: (setsA + setsB) % 2 === 0 ? "a" : "b",
          homeName,
          awayName,
        });
      }
    }
  }
  return map;
}

async function updateFootball(
  matches: LiveFootballMatch[],
  fetchImpl: typeof fetch,
  nowIso: string,
  errors: string[],
  stats: { updated: number; ended: number },
): Promise<LiveFootballMatch[]> {
  const leagues = Array.from(new Set(matches.map((m) => m.league).filter((l) => l && l !== "ol")));
  if (!leagues.length) return matches;
  const byLeague = new Map<string, Map<string, any>>();
  await Promise.all(
    leagues.map(async (league) => {
      try {
        const json = await getJson(fetchImpl, `${ESPN}/soccer/${league}/scoreboard`);
        byLeague.set(league, eventById(scoreboardEvents(json)));
      } catch (e) {
        errors.push(`football ${league} scoreboard: ${(e as Error).message}`);
      }
    }),
  );
  const out: LiveFootballMatch[] = [];
  await Promise.all(
    matches.map(async (m) => {
      const ev = byLeague.get(m.league)?.get(m.id);
      if (!ev) {
        out.push(m);
        return;
      }
      const comp = ev?.competitions?.[0];
      const sides = sideCompetitors(comp);
      if (!sides) {
        out.push(m);
        return;
      }
      const state = stateOf(ev?.status);
      if (state === "post") {
        stats.ended++;
        return;
      }
      if (state !== "in") {
        out.push(m);
        return;
      }
      const homeScore = scoreNum(sides.home?.score);
      const awayScore = scoreNum(sides.away?.score);
      let summary: any = null;
      try {
        summary = await getJson(fetchImpl, `${ESPN}/soccer/${m.league}/summary?event=${m.id}`);
      } catch (e) {
        errors.push(`football ${m.id} summary: ${(e as Error).message}`);
      }
      const parsedStats = summary ? parseFootballStats(summary) : { home: m.homeStats ?? {}, away: m.awayStats ?? {} };
      const parsedEvents = summary
        ? parseFootballEvents(summary, sides.homeId, sides.awayId)
        : { events: m.events ?? [], redHome: m.redHome, redAway: m.redAway };
      const minute = clamp(parseMinute(ev?.status), 0, 130);
      const homeStats = Object.keys(parsedStats.home).length ? parsedStats.home : m.homeStats;
      const awayStats = Object.keys(parsedStats.away).length ? parsedStats.away : m.awayStats;
      const liveInput = m.liveInput ?? { lh: 1.35, la: 1.15 };
      const prediction = predictFootballLive({
        lh: liveInput.lh,
        la: liveInput.la,
        homeScore,
        awayScore,
        minute,
        redHome: parsedEvents.redHome,
        redAway: parsedEvents.redAway,
        homeStats,
        awayStats,
        events: parsedEvents.events,
      });
      const labelFor = (k: "home" | "draw" | "away") => (k === "home" ? `${m.home.short} win` : k === "away" ? `${m.away.short} win` : "Draw");
      const tips = [
        liveTip(
          labelFor,
          { home: prediction.home, draw: prediction.draw, away: prediction.away },
          { home: m.preHome, draw: m.preDraw, away: m.preAway },
        ),
      ];
      const note = `Live model: ${m.home.score}–${m.away.score} at ${minute}'${parsedEvents.redHome + parsedEvents.redAway ? ` (${parsedEvents.redHome + parsedEvents.redAway} red)` : ""}; projects ${prediction.expectedHome.toFixed(2)}–${prediction.expectedAway.toFixed(2)}.`;
      stats.updated++;
      out.push({
        ...m,
        clock: String(ev?.status?.displayClock ?? m.clock),
        minute,
        progress: clamp(minute / 90, 0, 1),
        home: { ...m.home, score: homeScore },
        away: { ...m.away, score: awayScore },
        homeStats,
        awayStats,
        events: parsedEvents.events,
        redHome: parsedEvents.redHome,
        redAway: parsedEvents.redAway,
        homeProb: prediction.home,
        drawProb: prediction.draw,
        awayProb: prediction.away,
        tips,
        note,
        prediction,
        meta: updatedMeta(m.meta, nowIso, { hasStats: Object.keys(homeStats).length > 0, hasEvents: parsedEvents.events.length > 0 }),
      });
    }),
  );
  const order = new Map(matches.map((m, i) => [m.id, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function updateBasketball(
  matches: LiveBasketballGame[],
  fetchImpl: typeof fetch,
  nowIso: string,
  errors: string[],
  stats: { updated: number; ended: number },
): Promise<LiveBasketballGame[]> {
  if (!matches.length) return matches;
  let events: Map<string, any>;
  try {
    events = eventById(scoreboardEvents(await getJson(fetchImpl, `${ESPN}/basketball/nba/scoreboard`)));
  } catch (e) {
    errors.push(`basketball scoreboard: ${(e as Error).message}`);
    return matches;
  }
  const out: LiveBasketballGame[] = [];
  await Promise.all(
    matches.map(async (m) => {
      const ev = events.get(m.id);
      if (!ev) {
        out.push(m);
        return;
      }
      if (stateOf(ev?.status) === "post") {
        stats.ended++;
        return;
      }
      if (stateOf(ev?.status) !== "in") {
        out.push(m);
        return;
      }
      const comp = ev?.competitions?.[0];
      const sides = sideCompetitors(comp);
      if (!sides) {
        out.push(m);
        return;
      }
      const homeScore = scoreNum(sides.home?.score);
      const awayScore = scoreNum(sides.away?.score);
      const period = Math.max(1, num(ev?.status?.period, m.period || 1));
      const clock = String(ev?.status?.displayClock ?? m.clock ?? "");
      const clockLeftMin = parseClockLeftMin(clock);
      const progress = basketballProgress(period, clockLeftMin ?? 0);
      let summary: any = null;
      try {
        summary = await getJson(fetchImpl, `${ESPN}/basketball/nba/summary?event=${m.id}`);
      } catch (e) {
        errors.push(`basketball ${m.id} summary: ${(e as Error).message}`);
      }
      const parsedStats = summary ? parseBasketballStats(summary, sides.homeId, sides.awayId) : { home: m.homeStats, away: m.awayStats };
      const plays = summary ? parsePlays(summary, sides.homeId, sides.awayId, period) : m.plays ?? [];
      const homeStats = Object.keys(parsedStats.home).length ? parsedStats.home : m.homeStats;
      const awayStats = Object.keys(parsedStats.away).length ? parsedStats.away : m.awayStats;
      const liveInput = m.liveInput ?? { predHome: 112, predAway: 110, sigmaMargin: 11.5 };
      const prediction = predictBasketballLive({
        ...liveInput,
        homeScore,
        awayScore,
        period: clockLeftMin != null ? period : undefined,
        clockLeftMin: clockLeftMin ?? undefined,
        elapsedFraction: clockLeftMin != null ? undefined : progress,
        homeStats,
        awayStats,
        plays,
      });
      const labelFor = (k: "home" | "draw" | "away") => (k === "home" ? `${m.home.short} win` : `${m.away.short} win`);
      const tips = [
        liveTip(
          labelFor,
          { home: prediction.home, draw: 0, away: prediction.away },
          { home: m.preHome, draw: 0, away: m.preAway },
        ),
      ];
      const periodLabel = period <= 4 ? `Q${period}` : `OT${period - 4}`;
      const note = `Live model: ${homeScore}–${awayScore} (${periodLabel}${clock ? " " + clock : ""}), using live pace, scoring efficiency, momentum and ${plays.length} plays; projects ${prediction.projectedHome.toFixed(0)}–${prediction.projectedAway.toFixed(0)}.`;
      stats.updated++;
      out.push({
        ...m,
        clock,
        period,
        progress: clamp(progress, 0, 1),
        home: { ...m.home, score: homeScore },
        away: { ...m.away, score: awayScore },
        homeStats,
        awayStats,
        plays,
        homeProb: prediction.home,
        awayProb: prediction.away,
        preHome: m.preHome,
        preAway: m.preAway,
        projectedHome: prediction.projectedHome,
        projectedAway: prediction.projectedAway,
        projectedTotal: prediction.projectedTotal,
        tips,
        note,
        prediction,
        meta: updatedMeta(m.meta, nowIso, { hasStats: Object.keys(homeStats).length > 0, hasEvents: plays.length > 0 }),
      });
    }),
  );
  const order = new Map(matches.map((m, i) => [m.id, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function updateMlb(
  matches: LiveMlbGame[],
  fetchImpl: typeof fetch,
  nowIso: string,
  errors: string[],
  stats: { updated: number; ended: number },
): Promise<LiveMlbGame[]> {
  if (!matches.length) return matches;
  let events: Map<string, any>;
  try {
    events = eventById(scoreboardEvents(await getJson(fetchImpl, `${ESPN}/baseball/mlb/scoreboard`)));
  } catch (e) {
    errors.push(`mlb scoreboard: ${(e as Error).message}`);
    return matches;
  }
  const out: LiveMlbGame[] = [];
  await Promise.all(
    matches.map(async (m) => {
      const ev = events.get(m.id);
      if (!ev) {
        out.push(m);
        return;
      }
      if (stateOf(ev?.status) === "post") {
        stats.ended++;
        return;
      }
      if (stateOf(ev?.status) !== "in") {
        out.push(m);
        return;
      }
      const comp = ev?.competitions?.[0];
      const sides = sideCompetitors(comp);
      if (!sides) {
        out.push(m);
        return;
      }
      const homeScore = scoreNum(sides.home?.score);
      const awayScore = scoreNum(sides.away?.score);
      const status = ev?.status ?? {};
      const detail = String(status?.type?.detail ?? status?.type?.description ?? m.clock ?? "");
      const inning = Math.max(1, num(status?.period, m.period || 1));
      let summary: any = null;
      try {
        summary = await getJson(fetchImpl, `${ESPN}/baseball/mlb/summary?event=${m.id}`);
      } catch (e) {
        errors.push(`mlb ${m.id} summary: ${(e as Error).message}`);
      }
      const situationRaw = summary?.situation ?? comp?.situation ?? null;
      const half: "top" | "bottom" = /^top/i.test(detail) ? "top" : /^(bot|bottom)/i.test(detail) ? "bottom" : m.situation?.half ?? "top";
      const progress = clamp((inning - 1 + (half === "bottom" ? 0.5 : 0)) / 9, 0, 0.99);
      const parsedStats = summary ? parseMlbStats(summary, sides.homeId, sides.awayId) : { home: m.homeStats, away: m.awayStats };
      const homeStats = Object.keys(parsedStats.home).length ? parsedStats.home : m.homeStats;
      const awayStats = Object.keys(parsedStats.away).length ? parsedStats.away : m.awayStats;
      const plays = summary ? parsePlays(summary, sides.homeId, sides.awayId, inning) : m.plays;
      const bases = situationRaw
        ? {
            first: Boolean(situationRaw.onFirst),
            second: Boolean(situationRaw.onSecond),
            third: Boolean(situationRaw.onThird),
          }
        : m.situation?.bases;
      const situation = {
        half,
        outs: clamp(num(situationRaw?.outs, m.situation?.outs ?? 0), 0, 2),
        bases,
        balls: num(situationRaw?.balls, m.situation?.balls ?? 0),
        strikes: num(situationRaw?.strikes, m.situation?.strikes ?? 0),
      };
      const liveInput = m.liveInput ?? { homeRunsPerGame: 4.5, awayRunsPerGame: 4.5 };
      const prediction = predictBaseballLive({
        homeRunsPerGame: liveInput.homeRunsPerGame,
        awayRunsPerGame: liveInput.awayRunsPerGame,
        homeScore,
        awayScore,
        inning,
        half,
        outs: situation.outs,
        bases,
      });
      const labelFor = (k: "home" | "draw" | "away") => (k === "home" ? `${m.home.short} win` : `${m.away.short} win`);
      const tips = [
        liveTip(
          labelFor,
          { home: prediction.home, draw: 0, away: prediction.away },
          { home: m.preHome, draw: 0, away: m.preAway },
        ),
      ];
      const baseText = [situation.bases?.first ? "1B" : "", situation.bases?.second ? "2B" : "", situation.bases?.third ? "3B" : ""].filter(Boolean).join("/");
      const halfLabel = `${half === "top" ? "Top" : "Bot"} ${inning}`;
      const note = `Live model: ${m.home.short} ${homeScore}–${awayScore} ${m.away.short} (${halfLabel}, ${situation.outs} out${situation.outs === 1 ? "" : "s"}, ${baseText || "bases empty"}); projects final ${prediction.homeExpFinal.toFixed(1)}–${prediction.awayExpFinal.toFixed(1)}.`;
      stats.updated++;
      out.push({
        ...m,
        clock: detail || m.clock,
        period: inning,
        progress,
        home: { ...m.home, score: homeScore },
        away: { ...m.away, score: awayScore },
        homeStats,
        awayStats,
        plays,
        situation,
        homeProb: prediction.home,
        awayProb: prediction.away,
        preHome: m.preHome,
        preAway: m.preAway,
        projectedHome: prediction.homeExpFinal,
        projectedAway: prediction.awayExpFinal,
        projectedTotal: prediction.homeExpFinal + prediction.awayExpFinal,
        tips,
        note,
        prediction,
        meta: updatedMeta(m.meta, nowIso, { hasStats: Object.keys(homeStats).length > 0, hasEvents: plays.length > 0 }),
      });
    }),
  );
  const order = new Map(matches.map((m, i) => [m.id, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function updateTennis(
  matches: LiveTennisMatch[],
  fetchImpl: typeof fetch,
  nowIso: string,
  errors: string[],
  stats: { updated: number; ended: number },
): Promise<LiveTennisMatch[]> {
  if (!matches.length) return matches;
  const tours = Array.from(new Set(matches.map((m) => m.league || "atp")));
  const comps = new Map<string, TennisCompData>();
  await Promise.all(
    tours.map(async (slug) => {
      try {
        const json = await getJson(fetchImpl, `${ESPN}/tennis/${slug}/scoreboard`);
        for (const [id, data] of parseTennisComps(json, slug)) comps.set(id, data);
      } catch (e) {
        errors.push(`tennis ${slug} scoreboard: ${(e as Error).message}`);
      }
    }),
  );
  const out: LiveTennisMatch[] = [];
  for (const m of matches) {
    const data = comps.get(m.id);
    if (!data) {
      out.push(m);
      continue;
    }
    if (data.state === "post") {
      stats.ended++;
      continue;
    }
    if (data.state !== "in") {
      out.push(m);
      continue;
    }
    const holdA = m.liveInput?.holdA ?? 0.72;
    const holdB = m.liveInput?.holdB ?? 0.72;
    const preHome = m.liveInput?.homeProb ?? m.preHome;
    const bestOf: 3 | 5 = data.setsA >= 2 || data.setsB >= 2 ? 5 : 3;
    const prediction = predictTennisLive({
      holdA,
      holdB,
      bestOf,
      setsA: data.setsA,
      setsB: data.setsB,
      gamesA: data.gamesA,
      gamesB: data.gamesB,
      pointsA: m.pointsA,
      pointsB: m.pointsB,
      serveFirst: data.serveFirst,
    });
    const labelFor = (k: "home" | "draw" | "away") => (k === "home" ? `${m.home.short} win` : `${m.away.short} win`);
    const tips = [
      liveTip(
        labelFor,
        { home: prediction.home, draw: 0, away: prediction.away },
        { home: preHome, draw: 0, away: 1 - preHome },
      ),
    ];
    const completed = data.sets.map((s) => `${s.a}-${s.b}`).join(", ");
    const scoreLine = `${completed ? completed + ", " : ""}${data.gamesA}-${data.gamesB}`;
    const note = `Live model: ${m.home.short} vs ${m.away.short} ${scoreLine} in set ${data.setsA + data.setsB + 1}; ${m.home.short} ${(prediction.home * 100).toFixed(1)}% to win, likely final sets ${prediction.projectedSetScore.a}-${prediction.projectedSetScore.b}.`;
    stats.updated++;
    out.push({
      ...m,
      clock: data.detail || m.clock,
      progress: clamp((data.setsA + data.setsB) / 3 + (data.gamesA + data.gamesB) / 30, 0, 0.99),
      home: { ...m.home, score: data.setsA },
      away: { ...m.away, score: data.setsB },
      homeProb: prediction.home,
      awayProb: prediction.away,
      preHome,
      preAway: 1 - preHome,
      sets: data.sets,
      gamesA: data.gamesA,
      gamesB: data.gamesB,
      projectedSetScore: prediction.projectedSetScore,
      projectedTotalGames: prediction.projectedTotalGames,
      tips,
      note,
      prediction,
      meta: updatedMeta(m.meta, nowIso, {}),
    });
  }
  return out;
}

/**
 * Polls ESPN scoreboards directly from the browser for matches already live in the board and
 * recalculates their probabilities locally. Only fetches sports/leagues represented in the board.
 */
export async function pollEspnLive(board: LiveBoard, options: DirectPollOptions = {}): Promise<DirectPollResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const errors: string[] = [];
  const stats = { updated: 0, ended: 0 };
  const hasAny = board.football.length + board.basketball.length + board.mlb.length + board.tennis.length > 0;
  if (!hasAny) {
    return { board, checkedAt: nowIso, updated: 0, ended: 0, errors };
  }
  const [football, basketball, mlb, tennis] = await Promise.all([
    updateFootball(board.football, fetchImpl, nowIso, errors, stats),
    updateBasketball(board.basketball, fetchImpl, nowIso, errors, stats),
    updateMlb(board.mlb, fetchImpl, nowIso, errors, stats),
    updateTennis(board.tennis, fetchImpl, nowIso, errors, stats),
  ]);
  const changed = stats.updated > 0 || stats.ended > 0;
  const fresh = errors.length === 0 || changed;
  const next: LiveBoard = {
    ...board,
    fetchedAt: fresh ? nowIso : board.fetchedAt,
    football,
    basketball,
    mlb,
    tennis,
    freshness: {
      ...board.freshness,
      serverTime: nowIso,
      lastAttemptAt: nowIso,
      lastSuccessAt: fresh ? nowIso : board.freshness.lastSuccessAt,
      lastChangeAt: changed ? nowIso : board.freshness.lastChangeAt,
      ageMs: fresh ? 0 : board.freshness.ageMs,
      stale: !fresh,
    },
  };
  return { board: next, checkedAt: nowIso, updated: stats.updated, ended: stats.ended, errors };
}
