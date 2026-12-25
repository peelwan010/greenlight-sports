import { basketballData, footballData } from "./data";
import { fixtureCompetitions } from "./competitions";
import { ESPN_BASE, istDateString, parseCompetitors } from "./espn";
import { clamp } from "./math";
import { isSportEnabled } from "./sport-settings";

/** Kickoff times seen in provider scoreboards, used to poll often only near kickoff and while live. */
const upcomingKickoffs = new Map<string, number[]>();
const NEAR_KICKOFF_MS = 90 * 60_000;
const RECENT_LIVE_GRACE_MS = 30 * 60_000;

function toTimestamp(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string" || !raw.trim()) return NaN;
  const s = /[zZ]$|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`;
  return Date.parse(s);
}

function noteKickoffs(key: string, dates: unknown[]): void {
  const now = Date.now();
  const kept = new Set<number>();
  for (const raw of dates) {
    const t = toTimestamp(raw);
    if (!Number.isFinite(t)) continue;
    if (t < now - 2 * 60 * 60_000 || t > now + 24 * 60 * 60_000) continue;
    kept.add(t);
  }
  if (kept.size) upcomingKickoffs.set(key, [...kept]);
}

function hasNearMatch(key: string, now: number): boolean {
  const list = upcomingKickoffs.get(key);
  if (!list) return false;
  return list.some((t) => t >= now - RECENT_LIVE_GRACE_MS && t <= now + NEAR_KICKOFF_MS);
}

export type LiveSport = "football" | "basketball" | "mlb" | "tennis";

/** Sport-specific in-game state carried from the feed to the live models. */
export interface MatchDetail {
  /** Baseball: current half inning, outs and runners on base. */
  half?: "top" | "bottom";
  outs?: number;
  bases?: { first?: boolean; second?: boolean; third?: boolean };
  balls?: number;
  strikes?: number;
  /** Tennis: set scores of completed sets and games in the current set. */
  sets?: Array<{ a: number; b: number }>;
  gamesA?: number;
  gamesB?: number;
  pointsFirst?: number | null;
  pointsSecond?: number | null;
  serveFirst?: "first" | "second";
}

export interface NormalizedTeam {
  key: string;
  name: string;
  short: string;
  abbr: string;
  score: number;
}

export interface LiveEvent {
  minute: number;
  period: number;
  type: "goal" | "own_goal" | "penalty" | "yellow" | "red" | "sub" | "var" | "other";
  side: "home" | "away" | "neutral";
  text: string;
  player?: string;
  clock?: string;
}

export interface PlayerBox {
  id: string;
  name: string;
  teamAbbr: string;
  side: "home" | "away";
  starter: boolean;
  active: boolean;
  didNotPlay: boolean;
  reason?: string;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  tpm: number;
  fgm: number;
  fga: number;
  ftm: number;
  fta: number;
  tov: number;
  stl: number;
  blk: number;
  oreb: number;
  dreb: number;
  pf: number;
  plusMinus: number;
  /** Baseball box-score line, e.g. "2-4, HR, 2 RBI" or "6.1 IP, 2 ER, 7 K". */
  statLine?: string;
}

export interface PlayEvent {
  period: number;
  clockSec: number;
  clock: string;
  homeScore: number;
  awayScore: number;
  scoring: boolean;
  scoreValue: number;
  teamSide: "home" | "away" | null;
  text: string;
}

export interface NormalizedMatch {
  sport: LiveSport;
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  status: "in";
  clock: string;
  period: number;
  minute: number;
  progress: number;
  home: NormalizedTeam & { stats: Record<string, number> };
  away: NormalizedTeam & { stats: Record<string, number> };
  redHome: number;
  redAway: number;
  events: LiveEvent[];
  plays: PlayEvent[];
  players: PlayerBox[];
  detail?: MatchDetail;
  provider: string;
  priority: number;
  sources: string[];
  updatedAt: number;
  fetchedAt: number;
  conflicts: Array<{ field: string; from: string; value: string; chosen: string }>;
  quality: {
    hasStats: boolean;
    hasBoxscore: boolean;
    hasEvents: boolean;
    completeness: number;
  };
}

export interface ProviderReport {
  name: string;
  sport: LiveSport;
  ok: boolean;
  latencyMs: number;
  matches: number;
  stale: number;
  error?: string;
  /** Honest operational state derived from real request outcomes, not from code existing. */
  status?: "operational" | "degraded" | "unavailable";
  /** ISO time of the most recent failed request. */
  lastFailureAt?: string | null;
  /** ISO time of the last actual network attempt for this provider. */
  lastAttemptAt: string | null;
  /** ISO time of the last successful provider response (never advanced by a failure). */
  lastSuccessAt: string | null;
  /** ISO time when this provider's payload content last changed. */
  lastChangeAt: string | null;
  /** Provider's own newest data timestamp, when supplied. */
  providerUpdatedAt: string | null;
  consecutiveFailures: number;
  /** True when this poll reused a response because the provider's adaptive cadence was not due. */
  throttled?: boolean;
  /** True when a failed provider is showing its retained last-known-good matches. */
  fellBackToLastGood?: boolean;
  pollIntervalMs?: number;
}

export interface LiveFreshness {
  serverTime: string;
  /** Last time any provider was actually contacted. */
  lastAttemptAt: string | null;
  /** Last time any provider request succeeded. */
  lastSuccessAt: string | null;
  /** Last time any provider payload changed. */
  lastChangeAt: string | null;
  /** Latest timestamp reported by a provider for its current data. */
  providerUpdatedAt: string | null;
  /** Age of the last successful update in milliseconds. */
  ageMs: number | null;
  /** True when the response is a cache hit or no successful update has occurred recently. */
  stale: boolean;
  refreshing: boolean;
}

export interface LiveDataResult {
  fetchedAt: string;
  football: NormalizedMatch[];
  basketball: NormalizedMatch[];
  mlb: NormalizedMatch[];
  tennis: NormalizedMatch[];
  providers: ProviderReport[];
  conflicts: Array<{ matchId: string; field: string; sources: string; chosen: string }>;
  ok: boolean;
  cache?: "hit" | "miss";
  freshness: LiveFreshness;
}

export const PROVIDER_PRIORITY = { espn: 1, openligadb: 2, nba_cdn: 2, thesportsdb: 3 };
const STALE_AFTER_MS = 180_000;
const CACHE_TTL_MS = 1_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_FAILURE_BACKOFF_MS = 15_000;
const STALE_SUCCESS_MS = 60_000;
export const NBA_CDN_SCOREBOARD_URL = "https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json";
export const NBA_CDN_BOXSCORE_URL = "https://cdn.nba.com/static/json/liveData/boxscore/boxscore_";

async function fetchJson(url: string): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: ctrl.signal,
      // cdn.nba.com (Akamai) rejects non-browser clients with 403; it requires a
      // recent Chrome UA plus client hints and a Sec-Fetch-Dest to return 200.
      headers: {
        accept: "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.9",
        referer: "https://www.nba.com/",
        origin: "https://www.nba.com",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "sec-ch-ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-site",
      },
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`) as Error & { retryAfterMs?: number };
      const retryAfter = res.headers.get("retry-after");
      if (retryAfter) {
        const secs = Number(retryAfter);
        const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(retryAfter) - Date.now();
        if (Number.isFinite(ms) && ms > 0) err.retryAfterMs = ms;
      }
      throw err;
    }
    return await res.json();
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw new Error("provider timeout");
    throw e instanceof Error ? e : new Error("provider request failed");
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeTeamName(raw: string): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((t) => !["fc", "cf", "sc", "sv", "ac", "afc", "club", "de", "futbol"].includes(t))
    .join(" ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

export function teamNamesSimilar(a: string, b: string): boolean {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  if (levenshtein(na, nb) <= Math.max(2, Math.floor(Math.max(na.length, nb.length) * 0.25))) return true;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared >= 2 && shared / Math.min(ta.size, tb.size) >= 0.66;
}

const TSDB_FOOTBALL_LEAGUES: Record<string, string> = {
  "English Premier League": "eng.1",
  "Spanish La Liga": "esp.1",
  "Italian Serie A": "ita.1",
  "German Bundesliga": "ger.1",
  "French Ligue 1": "fra.1",
  "Dutch Eredivisie": "ned.1",
  "Portuguese Primeira Liga": "por.1",
  "English Championship": "eng.2",
};

const GER_ALIASES: Record<string, string> = {
  "bayern munchen": "bayern munich",
  "fc bayern munchen": "bayern munich",
  "fc bayern": "bayern munich",
  "bayer 04 leverkusen": "bayer leverkusen",
  "1 fc koln": "cologne",
  "fc koln": "cologne",
  "1 fc union berlin": "1 union berlin",
  "union berlin": "1 union berlin",
  "vfb stuttgart": "stuttgart",
  "sc freiburg": "freiburg",
  "tsg 1899 hoffenheim": "hoffenheim",
  "1 fsv mainz 05": "mainz",
  "mainz 05": "mainz",
  "sv werder bremen": "werder bremen",
  "fc augsburg": "augsburg",
  "borussia monchengladbach": "borussia monchengladbach",
  "borussia m gladbach": "borussia monchengladbach",
  "hamburger sv": "hamburg",
  "fc schalke 04": "schalke",
  "sc paderborn 07": "paderborn",
  "sv elversberg": "elversberg",
  "eintracht frankfurt": "eintracht frankfurt",
  "rb leipzig": "rb leipzig",
  "borussia dortmund": "borussia dortmund",
};

function germanTeamKey(raw: string): string {
  const n = normalizeTeamName(raw);
  return GER_ALIASES[n] ?? n;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseMadeAttempt(v: unknown): [number, number] {
  const m = String(v ?? "").match(/(\d+)\s*-\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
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

function footballTeam(lgKey: string, c: any, fdata: any): NormalizedTeam {
  const name = String(c?.team?.displayName ?? c?.team?.name ?? "Team");
  const maps = fdata.espnMaps?.[lgKey]?.espnToKey ?? {};
  const key = String(maps[name] ?? normalizeTeamName(name));
  const short = String(c?.team?.shortDisplayName ?? name);
  return {
    key,
    name,
    short,
    abbr: String(c?.team?.abbreviation ?? short.slice(0, 3).toUpperCase()),
    score: num(c?.score),
  };
}

function parseFootballStats(summary: any): { home: Record<string, number>; away: Record<string, number> } {
  const out = { home: {} as Record<string, number>, away: {} as Record<string, number> };
  for (const t of summary?.boxscore?.teams ?? []) {
    const side = t?.homeAway === "away" ? "away" : "home";
    for (const s of t?.statistics ?? []) {
      const name = String(s?.name ?? "");
      if (!name) continue;
      const value = num(String(s?.displayValue ?? "").replace(/%$/, ""));
      out[side][name] = value;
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
  for (const side of summary?.rosters ?? []) {
    const s = side?.homeAway === "away" ? "away" : "home";
    const subs = (side?.roster ?? [])
      .filter((p: any) => p?.subbedIn || p?.subbedOut)
      .map((p: any) => String(p?.athlete?.displayName ?? ""));
    for (const name of subs) {
      events.push({
        minute: parseFootballClock(String((side?.roster ?? []).find((p: any) => p?.athlete?.displayName === name)?.subbedIn ?? "")),
        period: 2,
        type: "sub",
        side: s,
        text: `Substitution: ${name}`,
      });
    }
  }
  events.sort((a, b) => a.minute - b.minute);
  return { events, redHome, redAway };
}

function parseFootballClock(raw: string): number {
  const m = raw.match(/(\d+)(?:\+(\d+))?/);
  return m ? Number(m[1]) + Number(m[2] ?? 0) : 0;
}

function countRedCards(summary: any): { home: number; away: number } {
  let home = 0;
  let away = 0;
  for (const side of summary?.rosters ?? []) {
    const isHome = side?.homeAway !== "away";
    for (const p of side?.roster ?? []) {
      for (const st of p?.stats ?? []) {
        if (st?.name === "redCards" && num(st?.value) > 0) {
          if (isHome) home += num(st?.value);
          else away += num(st?.value);
        }
      }
    }
  }
  return { home, away };
}

export async function fetchEspnFootball(): Promise<NormalizedMatch[]> {
  const fdata = footballData();
  const modelLeagues = (fdata.leagues as any[]) ?? [];
  const modelSlugs = new Set(modelLeagues.map((l) => String(l.espn)));
  const leagues = [
    ...modelLeagues.map((lg) => ({ ...lg, days: [-1, 0] })),
    ...fixtureCompetitions()
      .filter((c) => c.primary && c.espn && !modelSlugs.has(c.espn))
      .map((c) => ({ espn: c.espn, name: c.name, short: c.short, days: [0] })),
  ];
  const out: NormalizedMatch[] = [];
  const now = Date.now();
  const hintDates: unknown[] = [];
  await Promise.all(
    leagues.map(async (lg) => {
      const events: any[] = [];
      const seen = new Set<string>();
      for (const d of lg.days) {
        const json = await fetchJson(`${ESPN_BASE}/soccer/${lg.espn}/scoreboard?dates=${istDateString(d)}`);
        if (!json) continue;
        for (const ev of json.events ?? []) {
          hintDates.push(ev?.date);
          if (ev?.status?.type?.state !== "in") continue;
          const id = String(ev.id);
          if (!seen.has(id)) {
            seen.add(id);
            events.push(ev);
          }
        }
      }
      for (const ev of events) {
        const comp = ev.competitions?.[0];
        if (!comp) continue;
        const { home, away } = parseCompetitors(comp);
        if (!home || !away) continue;
        const summary = await fetchJson(`${ESPN_BASE}/soccer/${lg.espn}/summary?event=${ev.id}`);
        const status = ev.status ?? {};
        const period = num(status.period, 1) || 1;
        const minute = clamp(parseMinute(status), 0, 130);
        const stats = parseFootballStats(summary);
        const evParsed = parseFootballEvents(summary, String(home.team?.id ?? ""), String(away.team?.id ?? ""));
        const reds = countRedCards(summary);
        const redHome = Math.max(reds.home, evParsed.redHome);
        const redAway = Math.max(reds.away, evParsed.redAway);
        const h = footballTeam(lg.espn, home, fdata);
        const a = footballTeam(lg.espn, away, fdata);
        const hasStats = Object.keys(stats.home).length > 0 || Object.keys(stats.away).length > 0;
        const hasEvents = evParsed.events.length > 0;
        out.push({
          sport: "football",
          id: String(ev.id),
          league: lg.espn,
          leagueName: lg.name,
          leagueShort: lg.short,
          kickoff: String(ev.date ?? new Date(now).toISOString()),
          status: "in",
          clock: String(status.displayClock ?? ""),
          period,
          minute,
          progress: clamp(minute / 90, 0, 1),
          home: { ...h, stats: stats.home },
          away: { ...a, stats: stats.away },
          redHome,
          redAway,
          events: evParsed.events,
          plays: [],
          players: [],
          provider: "espn",
          priority: PROVIDER_PRIORITY.espn,
          sources: ["espn"],
          updatedAt: now,
          fetchedAt: now,
          conflicts: [],
          quality: {
            hasStats,
            hasBoxscore: false,
            hasEvents,
            completeness: clamp(0.35 + (hasStats ? 0.35 : 0) + (hasEvents ? 0.2 : 0) + Math.min(0.1, minute / 900), 0, 1),
          },
        });
      }
    }),
  );
  noteKickoffs("espn:football", hintDates);
  return dedupeMatches(out);
}

export async function fetchTheSportsDbFootball(): Promise<NormalizedMatch[]> {
  const json = await fetchJson("https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Soccer");
  const rows: any[] = json?.livescore ?? [];
  const now = Date.now();
  const fdata = footballData();
  const leagueMeta = new Map<string, any>(((fdata.leagues as any[]) ?? []).map((l) => [l.espn, l]));
  const out: NormalizedMatch[] = [];
  for (const r of rows) {
    const league = TSDB_FOOTBALL_LEAGUES[String(r?.strLeague ?? "")];
    if (!league) continue;
    const statusRaw = String(r?.strStatus ?? "");
    if (["NS", "FT", "AET", "PEN", "PST", "CANC", "ABD", "AWD", "WO"].includes(statusRaw)) continue;
    const progressRaw = String(r?.strProgress ?? "");
    if (progressRaw.includes("+")) {
      const parts = progressRaw.split("+");
      const base = num(parts[0]);
      const add = num(parts[1]);
      if (base + add > 130) continue;
    }
    const minute = clamp(parseFootballClock(progressRaw), 0, 130);
    const updatedAt = Date.parse(String(r?.updated ?? "").replace(" ", "T") + "Z") || now;
    const homeName = String(r?.strHomeTeam ?? "Home");
    const awayName = String(r?.strAwayTeam ?? "Away");
    const meta = leagueMeta.get(league) ?? { name: league, short: league.toUpperCase() };
    out.push({
      sport: "football",
      id: `tsdb:${r?.idEvent}`,
      league,
      leagueName: meta.name,
      leagueShort: meta.short,
      kickoff: String(r?.strTimestamp ?? r?.dateEvent ?? new Date(now).toISOString()),
      status: "in",
      clock: statusRaw === "HT" ? "HT" : `${minute}'`,
      period: statusRaw === "1H" ? 1 : statusRaw === "HT" ? 1 : 2,
      minute,
      progress: clamp(minute / 90, 0, 1),
      home: { key: normalizeTeamName(homeName), name: homeName, short: homeName, abbr: homeName.slice(0, 3).toUpperCase(), score: num(r?.intHomeScore), stats: {} },
      away: { key: normalizeTeamName(awayName), name: awayName, short: awayName, abbr: awayName.slice(0, 3).toUpperCase(), score: num(r?.intAwayScore), stats: {} },
      redHome: 0,
      redAway: 0,
      events: [],
      plays: [],
      players: [],
      provider: "thesportsdb",
      priority: PROVIDER_PRIORITY.thesportsdb,
      sources: ["thesportsdb"],
      updatedAt,
      fetchedAt: now,
      conflicts: [],
      quality: { hasStats: false, hasBoxscore: false, hasEvents: false, completeness: 0.4 },
    });
  }
  return dedupeMatches(out);
}

export async function fetchOpenLigaFootball(): Promise<NormalizedMatch[]> {
  const json = await fetchJson("https://api.openligadb.de/getmatchdata/bl1");
  const rows: any[] = Array.isArray(json) ? json : [];
  noteKickoffs("openligadb:football", rows.map((m) => m?.matchDateTimeUTC));
  const now = Date.now();
  const fdata = footballData();
  const meta = ((fdata.leagues as any[]) ?? []).find((l) => l.espn === "ger.1") ?? { name: "Bundesliga", short: "Bundesliga" };
  const out: NormalizedMatch[] = [];
  for (const m of rows) {
    if (m?.matchIsFinished) continue;
    const kickoff = Date.parse(String(m?.matchDateTimeUTC ?? "")) || 0;
    const goals: any[] = Array.isArray(m?.goals) ? m.goals : [];
    const results: any[] = Array.isArray(m?.matchResults) ? m.matchResults : [];
    const lastGoal = goals.length ? goals[goals.length - 1] : null;
    const lastResult = results.length ? results[results.length - 1] : null;
    let minute = 0;
    if (lastGoal && Number.isFinite(Number(lastGoal.matchMinute))) minute = Number(lastGoal.matchMinute);
    else if (kickoff) minute = Math.floor((now - kickoff) / 60_000);
    if (!kickoff || minute < 0 || minute > 130) continue;
    const liveNow = now - kickoff <= 130 * 60_000;
    if (!liveNow || minute > 120) continue;
    const homeScore = lastGoal ? num(lastGoal.scoreTeam1) : lastResult ? num(lastResult.pointsTeam1) : 0;
    const awayScore = lastGoal ? num(lastGoal.scoreTeam2) : lastResult ? num(lastResult.pointsTeam2) : 0;
    const homeName = String(m?.team1?.teamName ?? "Home");
    const awayName = String(m?.team2?.teamName ?? "Away");
    const events: LiveEvent[] = goals.map((g) => ({
      minute: num(g?.matchMinute),
      period: num(g?.matchMinute) > 45 ? 2 : 1,
      type: g?.isOwnGoal ? "own_goal" : g?.isPenalty ? "penalty" : "goal",
      side: "neutral",
      text: `Goal: ${g?.goalGetterName ?? "Unknown"} (${g?.scoreTeam1}-${g?.scoreTeam2})`,
      player: String(g?.goalGetterName ?? ""),
    }));
    const updatedAt = Date.parse(String(m?.lastUpdateDateTime ?? "")) || now;
    out.push({
      sport: "football",
      id: `ol:${m?.matchID}`,
      league: "ger.1",
      leagueName: meta.name,
      leagueShort: meta.short,
      kickoff: new Date(kickoff).toISOString(),
      status: "in",
      clock: `${minute}'`,
      period: minute > 45 ? 2 : 1,
      minute,
      progress: clamp(minute / 90, 0, 1),
      home: { key: germanTeamKey(homeName), name: homeName, short: String(m?.team1?.shortName ?? homeName), abbr: String(m?.team1?.shortName ?? homeName).slice(0, 3).toUpperCase(), score: homeScore, stats: {} },
      away: { key: germanTeamKey(awayName), name: awayName, short: String(m?.team2?.shortName ?? awayName), abbr: String(m?.team2?.shortName ?? awayName).slice(0, 3).toUpperCase(), score: awayScore, stats: {} },
      redHome: 0,
      redAway: 0,
      events,
      plays: [],
      players: [],
      provider: "openligadb",
      priority: PROVIDER_PRIORITY.openligadb,
      sources: ["openligadb"],
      updatedAt: Math.min(updatedAt, now),
      fetchedAt: now,
      conflicts: [],
      quality: { hasStats: false, hasBoxscore: false, hasEvents: events.length > 0, completeness: 0.45 },
    });
  }
  return dedupeMatches(out);
}

export function parseEspnPlayers(
  summary: any,
  homeId: string,
  awayId: string,
  homeAbbr: string,
  awayAbbr: string,
): PlayerBox[] {
  const players: PlayerBox[] = [];
  for (const block of summary?.boxscore?.players ?? []) {
    const blockTeamId = String(block?.team?.id ?? "");
    const side: "home" | "away" = blockTeamId === homeId ? "home" : blockTeamId === awayId ? "away" : "home";
    const teamAbbr = side === "home" ? homeAbbr : awayAbbr;
    for (const st of block?.statistics ?? []) {
      const labels: string[] = st?.labels ?? st?.names ?? [];
      for (const a of st?.athletes ?? []) {
        const raw: string[] = a?.stats ?? [];
        const get = (label: string) => {
          const idx = labels.indexOf(label);
          if (idx < 0) return "";
          return String(raw[idx] ?? "");
        };
        const [fgm, fga] = parseMadeAttempt(get("FG"));
        const [tpm] = parseMadeAttempt(get("3PT"));
        const [ftm, fta] = parseMadeAttempt(get("FT"));
        const min = num(String(get("MIN")).replace(":", "."));
        players.push({
          id: String(a?.athlete?.id ?? ""),
          name: String(a?.athlete?.displayName ?? a?.athlete?.shortName ?? "Player"),
          teamAbbr,
          side,
          starter: Boolean(a?.starter),
          active: a?.active !== false,
          didNotPlay: Boolean(a?.didNotPlay),
          reason: a?.reason ? String(a.reason) : undefined,
          min,
          pts: num(get("PTS")),
          reb: num(get("REB")),
          ast: num(get("AST")),
          tpm,
          fgm,
          fga,
          ftm,
          fta,
          tov: num(get("TO")),
          stl: num(get("STL")),
          blk: num(get("BLK")),
          oreb: num(get("OREB")),
          dreb: num(get("DREB")),
          pf: num(get("PF")),
          plusMinus: num(get("+/-")),
        });
      }
    }
  }
  return players;
}

export async function fetchEspnBasketball(): Promise<NormalizedMatch[]> {
  const bdata = basketballData();
  const now = Date.now();
  const events: any[] = [];
  const seen = new Set<string>();
  const hintDates: unknown[] = [];
  for (const d of [-1, 0]) {
    const json = await fetchJson(`${ESPN_BASE}/basketball/nba/scoreboard?dates=${istDateString(d)}`);
    if (!json) continue;
    for (const ev of json.events ?? []) {
      hintDates.push(ev?.date);
      if (ev?.status?.type?.state !== "in") continue;
      const id = String(ev.id);
      if (!seen.has(id)) {
        seen.add(id);
        events.push(ev);
      }
    }
  }
  const out: NormalizedMatch[] = [];
  await Promise.all(
    events.map(async (ev) => {
      const comp = ev.competitions?.[0];
      if (!comp) return;
      const { home, away } = parseCompetitors(comp);
      if (!home || !away) return;
      const homeId = String(home.team?.id ?? "");
      const awayId = String(away.team?.id ?? "");
      const homeAbbr = String(home.team?.abbreviation ?? "HOM");
      const awayAbbr = String(away.team?.abbreviation ?? "AWY");
      const summary = await fetchJson(`${ESPN_BASE}/basketball/nba/summary?event=${ev.id}`);
      const status = ev.status ?? {};
      const period = Math.max(1, num(status.period, 1));
      const clock = String(status.displayClock ?? "");
      const statsHome: Record<string, number> = {};
      const statsAway: Record<string, number> = {};
      for (const t of summary?.boxscore?.teams ?? []) {
        const target = String(t?.team?.id ?? "") === homeId ? statsHome : String(t?.team?.id ?? "") === awayId ? statsAway : null;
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
      const players = parseEspnPlayers(summary, homeId, awayId, homeAbbr, awayAbbr);
      const plays: PlayEvent[] = (summary?.plays ?? []).map((p: any) => ({
        period: num(p?.period?.number, 1),
        clockSec: parseClockSec(String(p?.clock?.displayValue ?? "")),
        clock: String(p?.clock?.displayValue ?? ""),
        homeScore: num(p?.homeScore),
        awayScore: num(p?.awayScore),
        scoring: Boolean(p?.scoringPlay),
        scoreValue: num(p?.scoreValue),
        teamSide: String(p?.team?.id ?? "") === homeId ? "home" : String(p?.team?.id ?? "") === awayId ? "away" : null,
        text: String(p?.text ?? ""),
      }));
      const hKey = normalizeTeamName(String(home.team?.displayName ?? homeAbbr));
      const aKey = normalizeTeamName(String(away.team?.displayName ?? awayAbbr));
      const ht = bdata.teams?.[homeAbbr];
      const at = bdata.teams?.[awayAbbr];
      const progress = basketballProgress(period, parseClockSec(clock) / 60);
      const hasStats = Object.keys(statsHome).length > 0;
      const hasBoxscore = players.length > 0;
      const hasEvents = plays.length > 0;
      out.push({
        sport: "basketball",
        id: String(ev.id),
        league: "nba",
        leagueName: "NBA",
        leagueShort: "NBA",
        kickoff: String(ev.date ?? new Date(now).toISOString()),
        status: "in",
        clock,
        period,
        minute: progress * 48,
        progress,
        home: { key: hKey, name: String(home.team?.displayName ?? homeAbbr), short: String(home.team?.shortDisplayName ?? homeAbbr), abbr: homeAbbr, score: num(home.score), stats: statsHome },
        away: { key: aKey, name: String(away.team?.displayName ?? awayAbbr), short: String(away.team?.shortDisplayName ?? awayAbbr), abbr: awayAbbr, score: num(away.score), stats: statsAway },
        redHome: 0,
        redAway: 0,
        events: [],
        plays,
        players,
        provider: "espn",
        priority: PROVIDER_PRIORITY.espn,
        sources: ["espn"],
        updatedAt: now,
        fetchedAt: now,
        conflicts: [],
        quality: {
          hasStats,
          hasBoxscore,
          hasEvents,
          completeness: clamp(0.3 + (hasStats ? 0.25 : 0) + (hasBoxscore ? 0.25 : 0) + (hasEvents ? 0.15 : 0) + (ht && at ? 0.05 : 0), 0, 1),
        },
      });
    }),
  );
  noteKickoffs("espn:basketball", hintDates);
  return dedupeMatches(out);
}

function basketballProgress(period: number, clockLeftMin: number): number {
  if (period <= 4) return clamp(((period - 1) * 12 + (12 - clamp(clockLeftMin, 0, 12))) / 48, 0, 1);
  return clamp(1 + ((period - 5) * 5 + (5 - clamp(clockLeftMin, 0, 5))) / 48, 1, 1.25);
}

export async function fetchTheSportsDbBasketball(): Promise<NormalizedMatch[]> {
  const json = await fetchJson("https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Basketball");
  const rows: any[] = json?.livescore ?? [];
  const now = Date.now();
  const out: NormalizedMatch[] = [];
  for (const r of rows) {
    if (String(r?.strLeague ?? "") !== "NBA") continue;
    const statusRaw = String(r?.strStatus ?? "");
    if (["NS", "FT", "OT", "AOT", "PST", "CANC"].includes(statusRaw)) continue;
    const progressRaw = String(r?.strProgress ?? "");
    const periodMatch = progressRaw.match(/Q(\d)/i);
    const clockMatch = progressRaw.match(/(\d+:\d+)/);
    const period = periodMatch ? Number(periodMatch[1]) : 1;
    const clock = clockMatch ? clockMatch[1] : "";
    const progress = basketballProgress(period, parseClockSec(clock) / 60);
    const updatedAt = Date.parse(String(r?.updated ?? "").replace(" ", "T") + "Z") || now;
    const homeName = String(r?.strHomeTeam ?? "Home");
    const awayName = String(r?.strAwayTeam ?? "Away");
    out.push({
      sport: "basketball",
      id: `tsdb:${r?.idEvent}`,
      league: "nba",
      leagueName: "NBA",
      leagueShort: "NBA",
      kickoff: String(r?.strTimestamp ?? new Date(now).toISOString()),
      status: "in",
      clock: clock || statusRaw,
      period,
      minute: progress * 48,
      progress,
      home: { key: normalizeTeamName(homeName), name: homeName, short: homeName, abbr: homeName.slice(0, 3).toUpperCase(), score: num(r?.intHomeScore), stats: {} },
      away: { key: normalizeTeamName(awayName), name: awayName, short: awayName, abbr: awayName.slice(0, 3).toUpperCase(), score: num(r?.intAwayScore), stats: {} },
      redHome: 0,
      redAway: 0,
      events: [],
      plays: [],
      players: [],
      provider: "thesportsdb",
      priority: PROVIDER_PRIORITY.thesportsdb,
      sources: ["thesportsdb"],
      updatedAt,
      fetchedAt: now,
      conflicts: [],
      quality: { hasStats: false, hasBoxscore: false, hasEvents: false, completeness: 0.35 },
    });
  }
  return dedupeMatches(out);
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

function parseMlbBoxscorePlayers(summary: any, homeId: string, awayId: string, homeAbbr: string, awayAbbr: string): PlayerBox[] {
  const out: PlayerBox[] = [];
  for (const group of summary?.boxscore?.players ?? []) {
    const teamId = String(group?.team?.id ?? "");
    const side: "home" | "away" | null = teamId === homeId ? "home" : teamId === awayId ? "away" : null;
    if (!side) continue;
    const teamAbbr = side === "home" ? homeAbbr : awayAbbr;
    for (const statGroup of group?.statistics ?? []) {
      const label = String(statGroup?.type ?? statGroup?.name ?? statGroup?.description ?? "").toLowerCase();
      const pitching = /pitch/.test(label);
      const names: string[] = (statGroup?.names ?? statGroup?.labels ?? []).map((n: unknown) => String(n));
      for (const row of statGroup?.athletes ?? []) {
        const name = String(row?.athlete?.displayName ?? row?.athlete?.shortName ?? "").trim();
        if (!name) continue;
        const values: string[] = (row?.stats ?? []).map((v: unknown) => String(v));
        const map = new Map<string, string>();
        names.forEach((n, i) => {
          const key = n.toLowerCase().replace(/[^a-z0-9]+/g, "");
          if (key && !map.has(key)) map.set(key, values[i] ?? "");
        });
        const get = (...keys: string[]) => {
          for (const k of keys) {
            const v = map.get(k);
            if (v !== undefined && v !== "") return v;
          }
          return "";
        };
        let statLine = "";
        if (pitching) {
          const ip = get("ip", "inningspitched", "fullinningspitched");
          if (ip) statLine = `${ip} IP, ${get("er", "earnedruns") || "0"} ER, ${get("k", "strikeouts") || "0"} K`;
        } else {
          const ab = get("ab", "atbats");
          if (ab) {
            const hr = Number(get("hr", "homeruns")) || 0;
            const rbi = Number(get("rbi", "runsbattedin")) || 0;
            const r = Number(get("r", "runs")) || 0;
            statLine = `${get("h", "hits") || "0"}-${ab}${hr > 0 ? `, ${hr} HR` : ""}${rbi > 0 ? `, ${rbi} RBI` : ""}${r > 0 ? `, ${r} R` : ""}`;
          }
        }
        if (!statLine) continue;
        out.push({
          id: String(row?.athlete?.id ?? `${teamAbbr}:${name}`),
          name,
          teamAbbr,
          side,
          starter: false,
          active: !row?.didNotPlay,
          didNotPlay: false,
          min: 0,
          pts: 0,
          reb: 0,
          ast: 0,
          tpm: 0,
          fgm: 0,
          fga: 0,
          ftm: 0,
          fta: 0,
          tov: 0,
          stl: 0,
          blk: 0,
          oreb: 0,
          dreb: 0,
          pf: 0,
          plusMinus: 0,
          statLine,
        });
      }
    }
  }
  return out;
}

const MAX_MLB_LIVE_SUMMARIES = 8;
let mlbSummaryBudget = 0;

/** Per-cycle budgeted summary fetch so a full slate stays inside the subrequest cap. */
async function fetchMlbSummary(eventId: string): Promise<any> {
  if (mlbSummaryBudget <= 0) return null;
  mlbSummaryBudget -= 1;
  try {
    return await fetchJson(`${ESPN_BASE}/baseball/mlb/summary?event=${eventId}`);
  } catch {
    return null;
  }
}

export async function fetchEspnMlbLive(): Promise<NormalizedMatch[]> {
  const json = await fetchJson(`${ESPN_BASE}/baseball/mlb/scoreboard`);
  noteKickoffs("espn:mlb", (json?.events ?? []).map((ev: any) => ev?.date));
  const events: any[] = (json?.events ?? []).filter((ev: any) => ev?.status?.type?.state === "in");
  mlbSummaryBudget = MAX_MLB_LIVE_SUMMARIES;
  const now = Date.now();
  const out: NormalizedMatch[] = [];
  await Promise.all(
    events.map(async (ev) => {
      const comp = ev.competitions?.[0];
      if (!comp) return;
      const { home, away } = parseCompetitors(comp);
      if (!home || !away) return;
      const homeId = String(home.team?.id ?? "");
      const awayId = String(away.team?.id ?? "");
      const homeAbbr = String(home.team?.abbreviation ?? "HOM");
      const awayAbbr = String(away.team?.abbreviation ?? "AWY");
      const summary = await fetchMlbSummary(String(ev.id));
      const status = ev.status ?? {};
      const detail = String(status.type?.detail ?? status.type?.description ?? "");
      const inning = Math.max(1, num(status.period, 1));
      const situation = summary?.situation ?? comp?.situation ?? null;
      const half: "top" | "bottom" = /^top/i.test(detail) ? "top" : /^(bot|bottom)/i.test(detail) ? "bottom" : "top";
      const progress = clamp((inning - 1 + (half === "bottom" ? 0.5 : 0)) / 9, 0, 0.99);
      const statsHome: Record<string, number> = {};
      const statsAway: Record<string, number> = {};
      for (const t of summary?.boxscore?.teams ?? []) {
        const teamId = String(t?.team?.id ?? "");
        const target = teamId === homeId ? statsHome : teamId === awayId ? statsAway : null;
        if (!target) continue;
        const m = parseMlbStatMap(t?.statistics);
        target.runs = m.runs ?? 0;
        target.hits = m.hits ?? 0;
        target.errors = m.errors ?? 0;
        target.homeRuns = m.homeruns ?? 0;
        target.strikeOuts = m.strikeouts ?? 0;
        target.baseOnBalls = m.walks ?? m.baseonballs ?? 0;
      }
      const plays: PlayEvent[] = (Array.isArray(summary?.plays) ? summary.plays : []).map((p: any) => {
        const teamId = String(p?.team?.id ?? "");
        return {
          period: num(p?.period?.number ?? p?.period, inning),
          clockSec: 0,
          clock: String(p?.clock?.displayValue ?? ""),
          homeScore: num(p?.homeScore),
          awayScore: num(p?.awayScore),
          scoring: Boolean(p?.scoringPlay),
          scoreValue: num(p?.scoreValue),
          teamSide: teamId === homeId ? "home" : teamId === awayId ? "away" : null,
          text: String(p?.text ?? ""),
        };
      });
      const players = parseMlbBoxscorePlayers(summary, homeId, awayId, homeAbbr, awayAbbr);
      const bases = situation
        ? { first: Boolean(situation.onFirst), second: Boolean(situation.onSecond), third: Boolean(situation.onThird) }
        : undefined;
      const hasStats = Object.keys(statsHome).length > 0 || Object.keys(statsAway).length > 0;
      const hasBoxscore = players.length > 0;
      const hasEvents = plays.length > 0;
      out.push({
        sport: "mlb",
        id: String(ev.id),
        league: "mlb",
        leagueName: "MLB",
        leagueShort: "MLB",
        kickoff: String(ev.date ?? new Date(now).toISOString()),
        status: "in",
        clock: detail || `${half === "top" ? "Top" : "Bot"} ${inning}`,
        period: inning,
        minute: progress * 54,
        progress,
        home: {
          key: homeId,
          name: String(home.team?.displayName ?? "Home"),
          short: String(home.team?.shortDisplayName ?? home.team?.name ?? "Home"),
          abbr: homeAbbr,
          score: num(home.score),
          stats: statsHome,
        },
        away: {
          key: awayId,
          name: String(away.team?.displayName ?? "Away"),
          short: String(away.team?.shortDisplayName ?? away.team?.name ?? "Away"),
          abbr: awayAbbr,
          score: num(away.score),
          stats: statsAway,
        },
        redHome: 0,
        redAway: 0,
        events: [],
        plays,
        players,
        detail: situation
          ? {
              half,
              outs: clamp(num(situation.outs), 0, 2),
              bases,
              balls: num(situation.balls),
              strikes: num(situation.strikes),
            }
          : { half },
        provider: "espn",
        priority: PROVIDER_PRIORITY.espn,
        sources: ["espn_mlb"],
        updatedAt: now,
        fetchedAt: now,
        conflicts: [],
        quality: {
          hasStats,
          hasBoxscore,
          hasEvents,
          completeness: clamp(0.4 + (hasStats ? 0.2 : 0) + (hasBoxscore ? 0.25 : 0) + (hasEvents ? 0.15 : 0), 0, 1),
        },
      });
    }),
  );
  return dedupeMatches(out);
}

export async function fetchEspnTennisLive(): Promise<NormalizedMatch[]> {
  const now = Date.now();
  const out: NormalizedMatch[] = [];
  const hintDates: unknown[] = [];
  let anyOk = false;
  let firstError: unknown = null;
  for (const tour of [
    { slug: "atp", name: "ATP" },
    { slug: "wta", name: "WTA" },
  ]) {
    let json: any = null;
    try {
      json = await fetchJson(`${ESPN_BASE}/tennis/${tour.slug}/scoreboard`);
      anyOk = true;
    } catch (e) {
      if (!firstError) firstError = e;
      json = null;
    }
    if (!json?.events) continue;
    for (const ev of json.events) {
      hintDates.push(ev?.date);
      for (const grouping of ev?.groupings ?? []) {
        for (const comp of grouping?.competitions ?? []) {
          if (comp?.status?.type?.state !== "in") continue;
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
          const serveFirst: "first" | "second" = (setsA + setsB) % 2 === 0 ? "first" : "second";
          const homeName = String(homeC?.athlete?.displayName ?? "Player 1");
          const awayName = String(awayC?.athlete?.displayName ?? "Player 2");
          const progress = clamp((setsA + setsB) / 3 + (gamesA + gamesB) / 30, 0, 0.99);
          const detail = String(comp?.status?.type?.detail ?? "");
          out.push({
            sport: "tennis",
            id: `${tour.slug}:${ev?.id ?? "event"}:${comp?.id ?? `${homeName}-${awayName}`}`,
            league: tour.slug,
            leagueName: `${tour.name} Tour`,
            leagueShort: tour.name,
            kickoff: String(ev?.date ?? new Date(now).toISOString()),
            status: "in",
            clock: detail || `${setsA}-${setsB} · ${gamesA}-${gamesB}`,
            period: setsA + setsB + 1,
            minute: 0,
            progress,
            home: {
              key: String(homeC?.athlete?.id ?? homeName),
              name: homeName,
              short: String(homeC?.athlete?.shortName ?? homeName),
              abbr: String(homeC?.athlete?.shortName ?? homeName).toUpperCase(),
              score: setsA,
              stats: {},
            },
            away: {
              key: String(awayC?.athlete?.id ?? awayName),
              name: awayName,
              short: String(awayC?.athlete?.shortName ?? awayName),
              abbr: String(awayC?.athlete?.shortName ?? awayName).toUpperCase(),
              score: setsB,
              stats: {},
            },
            redHome: 0,
            redAway: 0,
            events: [],
            plays: [],
            players: [],
            detail: {
              sets,
              gamesA,
              gamesB,
              pointsFirst: null,
              pointsSecond: null,
              serveFirst,
            },
            provider: "espn",
            priority: PROVIDER_PRIORITY.espn,
            sources: [`espn_tennis_${tour.slug}`],
            updatedAt: now,
            fetchedAt: now,
            conflicts: [],
            quality: { hasStats: true, hasBoxscore: false, hasEvents: false, completeness: 0.7 },
          });
        }
      }
    }
  }
  if (!anyOk) throw firstError instanceof Error ? firstError : new Error("tennis feeds unavailable");
  noteKickoffs("espn:tennis", hintDates);
  return dedupeMatches(out);
}

function dedupeMatches(matches: NormalizedMatch[]): NormalizedMatch[] {
  const seen = new Set<string>();
  const out: NormalizedMatch[] = [];
  for (const m of matches) {
    const key = `${m.sport}:${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

export function isStale(match: { updatedAt: number }, now = Date.now()): boolean {
  return now - match.updatedAt > STALE_AFTER_MS;
}

function sameMatch(a: NormalizedMatch, b: NormalizedMatch): boolean {
  if (a.sport !== b.sport || a.league !== b.league) return false;
  const homeSimilar = teamNamesSimilar(a.home.name, b.home.name) || teamNamesSimilar(a.home.key, b.home.key);
  const awaySimilar = teamNamesSimilar(a.away.name, b.away.name) || teamNamesSimilar(a.away.key, b.away.key);
  return homeSimilar && awaySimilar;
}

function freshnessScore(m: NormalizedMatch, now: number): number {
  const age = Math.max(0, now - m.updatedAt);
  return age <= STALE_AFTER_MS ? 1 : 0;
}

/**
 * Merge match records across providers. Higher priority (lower number) wins conflicts
 * among fresh sources; stale providers are ignored unless every source is stale.
 * Freshness, score, clock and card conflicts are recorded for diagnostics.
 */
export function mergeProviderMatches(
  inputs: Array<{ provider: string; priority: number; matches: NormalizedMatch[] }>,
  now = Date.now(),
): { matches: NormalizedMatch[]; conflicts: Array<{ matchId: string; field: string; sources: string; chosen: string }> } {
  const clusters: NormalizedMatch[][] = [];
  const sourcesFlat = inputs
    .flatMap((g) => g.matches.map((m) => ({ ...m, priority: g.priority, provider: g.provider })))
    .sort((a, b) => a.priority - b.priority || b.updatedAt - a.updatedAt);
  for (const m of sourcesFlat) {
    const cluster = clusters.find((c) => sameMatch(c[0], m));
    if (cluster) cluster.push(m);
    else clusters.push([m]);
  }
  const conflicts: Array<{ matchId: string; field: string; sources: string; chosen: string }> = [];
  const merged: NormalizedMatch[] = [];
  for (const cluster of clusters) {
    const fresh = cluster.filter((m) => freshnessScore(m, now) === 1);
    const pool = fresh.length ? fresh : cluster;
    const sorted = [...pool].sort((a, b) => a.priority - b.priority || b.updatedAt - a.updatedAt);
    const base: NormalizedMatch = {
      ...sorted[0],
      home: { ...sorted[0].home, stats: { ...sorted[0].home.stats } },
      away: { ...sorted[0].away, stats: { ...sorted[0].away.stats } },
      events: [...sorted[0].events],
      plays: [...sorted[0].plays],
      players: [...sorted[0].players],
      sources: Array.from(new Set(pool.map((m) => m.provider))),
      conflicts: [],
      quality: { ...sorted[0].quality },
    };
    const record = (field: string, candidates: Array<{ provider: string; value: string }>, chosen: string) => {
      const uniq = Array.from(new Set(candidates.map((c) => c.value)));
      if (uniq.length <= 1) return;
      const entry = { matchId: base.id, field, sources: candidates.map((c) => `${c.provider}=${c.value}`).join(" | "), chosen };
      conflicts.push(entry);
      base.conflicts.push({ field, from: candidates.map((c) => `${c.provider}=${c.value}`).join(" | "), value: candidates.map((c) => c.value).join(" | "), chosen });
    };
    record(
      "homeScore",
      pool.map((m) => ({ provider: m.provider, value: String(m.home.score) })),
      String(base.home.score),
    );
    record(
      "awayScore",
      pool.map((m) => ({ provider: m.provider, value: String(m.away.score) })),
      String(base.away.score),
    );
    if (base.sport === "football") {
      const maxMinute = Math.max(...pool.map((m) => m.minute));
      if (maxMinute > base.minute + 2) {
        const m = pool.find((x) => x.minute === maxMinute);
        if (m) {
          record("minute", pool.map((x) => ({ provider: x.provider, value: String(x.minute) })), String(maxMinute));
          base.minute = maxMinute;
          base.clock = m.clock || `${maxMinute}'`;
          base.progress = clamp(maxMinute / 90, 0, 1);
          base.period = m.period;
        }
      }
      const redH = Math.max(...pool.map((m) => m.redHome));
      const redA = Math.max(...pool.map((m) => m.redAway));
      if (redH > base.redHome) {
        record("redHome", pool.map((x) => ({ provider: x.provider, value: String(x.redHome) })), String(redH));
        base.redHome = redH;
      }
      if (redA > base.redAway) {
        record("redAway", pool.map((x) => ({ provider: x.provider, value: String(x.redAway) })), String(redA));
        base.redAway = redA;
      }
    }
    const hasStatsPayload = (m: NormalizedMatch) =>
      m.quality.hasStats || Object.keys(m.home.stats).length > 0 || Object.keys(m.away.stats).length > 0;
    const withStats = sorted.find(hasStatsPayload);
    if (withStats) {
      if (!hasStatsPayload(base) || withStats.priority < base.priority) {
        base.home.stats = { ...withStats.home.stats };
        base.away.stats = { ...withStats.away.stats };
      }
      base.quality.hasStats = true;
    }
    const withEvents = sorted.find((m) => m.events.length > 0);
    if (withEvents) {
      if (withEvents.priority < base.priority && base.events.length === 0) base.events = [...withEvents.events];
      base.quality.hasEvents = base.events.length > 0;
    }
    const withBox = sorted.find((m) => m.players.length > 0);
    if (withBox) {
      if (withBox.priority < base.priority && base.players.length === 0) {
        base.players = [...withBox.players];
        base.plays = [...withBox.plays];
      }
      base.quality.hasBoxscore = base.players.length > 0;
    }
    base.updatedAt = Math.min(now, Math.max(...pool.map((m) => m.updatedAt)));
    base.sources = Array.from(new Set([...base.sources, ...cluster.map((m) => m.provider)]));
    merged.push(base);
  }
  return { matches: merged, conflicts };
}

function parseNbaMinutes(raw: unknown): number {
  const m = String(raw ?? "").match(/PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/i);
  if (!m) return 0;
  return num(m[1]) + num(m[2]) / 60;
}

/** NBA's public static live CDN: independent basketball feed used for failover and cross-checking. */
export async function fetchNbaCdnBasketball(): Promise<NormalizedMatch[]> {
  const bdata = basketballData();
  const scoreboard = await fetchJson(NBA_CDN_SCOREBOARD_URL);
  if (!scoreboard) throw new Error("NBA CDN unavailable");
  const games: any[] = scoreboard?.scoreboard?.games ?? [];
  noteKickoffs("nba_cdn:basketball", games.map((g) => g?.gameEt));
  const now = Date.now();
  const live = games.filter((g) => num(g?.gameStatus) === 2);
  const out: NormalizedMatch[] = [];
  await Promise.all(
    live.map(async (g) => {
      const gameId = String(g?.gameId ?? "");
      if (!gameId) return;
      const homeAbbr = String(g?.homeTeam?.teamTricode ?? "HOM");
      const awayAbbr = String(g?.awayTeam?.teamTricode ?? "AWY");
      const homeName = `${g?.homeTeam?.teamCity ?? ""} ${g?.homeTeam?.teamName ?? ""}`.trim() || homeAbbr;
      const awayName = `${g?.awayTeam?.teamCity ?? ""} ${g?.awayTeam?.teamName ?? ""}`.trim() || awayAbbr;
      const period = Math.max(1, num(g?.period, 1));
      const clock = String(g?.gameClock ?? "");
      const progress = basketballProgress(period, parseClockSec(clock) / 60);
      const statsHome: Record<string, number> = {};
      const statsAway: Record<string, number> = {};
      const players: PlayerBox[] = [];
      const box = await fetchJson(`${NBA_CDN_BOXSCORE_URL}${gameId}.json`).catch(() => null);
      const game = box?.game;
      for (const side of ["home", "away"] as const) {
        const team = game?.[side]?.statistics;
        const target = side === "home" ? statsHome : statsAway;
        if (team) {
          target.fgm = num(team.fieldGoalsMade);
          target.fga = num(team.fieldGoalsAttempted);
          target.tpm = num(team.threePointersMade);
          target.tpa = num(team.threePointersAttempted);
          target.ftm = num(team.freeThrowsMade);
          target.fta = num(team.freeThrowsAttempted);
          target.rebounds = num(team.reboundsTotal);
          target.turnovers = num(team.turnoversTotal);
          target.fouls = num(team.foulsTeam);
          target.assists = num(team.assists);
        }
        for (const p of game?.[side]?.players ?? []) {
          const st = p?.statistics ?? {};
          const played = String(st?.minutes ?? "") !== "" && parseNbaMinutes(st?.minutes) > 0;
          players.push({
            id: String(p?.personId ?? ""),
            name: String(p?.name ?? ""),
            teamAbbr: side === "home" ? homeAbbr : awayAbbr,
            side,
            starter: Boolean(p?.position && String(p.position) !== ""),
            active: true,
            didNotPlay: !played,
            min: parseNbaMinutes(st?.minutes),
            pts: num(st?.points),
            reb: num(st?.reboundsTotal),
            ast: num(st?.assists),
            tpm: num(st?.threePointersMade),
            fgm: num(st?.fieldGoalsMade),
            fga: num(st?.fieldGoalsAttempted),
            ftm: num(st?.freeThrowsMade),
            fta: num(st?.freeThrowsAttempted),
            tov: num(st?.turnovers),
            stl: num(st?.steals),
            blk: num(st?.blocks),
            oreb: num(st?.reboundsOffensive),
            dreb: num(st?.reboundsDefensive),
            pf: num(st?.foulsPersonal),
            plusMinus: num(st?.plusMinusPoints),
          });
        }
      }
      const h = bdata.teams?.[homeAbbr];
      const a = bdata.teams?.[awayAbbr];
      const hasStats = Object.keys(statsHome).length > 0;
      const hasBoxscore = players.length > 0;
      out.push({
        sport: "basketball",
        id: `nba_cdn:${gameId}`,
        league: "nba",
        leagueName: "NBA",
        leagueShort: "NBA",
        kickoff: String(g?.gameEt ?? new Date(now).toISOString()),
        status: "in",
        clock,
        period,
        minute: progress * 48,
        progress,
        home: { key: normalizeTeamName(homeName), name: homeName, short: g?.homeTeam?.teamName ?? homeAbbr, abbr: homeAbbr, score: num(g?.homeTeam?.score), stats: statsHome },
        away: { key: normalizeTeamName(awayName), name: awayName, short: g?.awayTeam?.teamName ?? awayAbbr, abbr: awayAbbr, score: num(g?.awayTeam?.score), stats: statsAway },
        redHome: 0,
        redAway: 0,
        events: [],
        plays: [],
        players,
        provider: "nba_cdn",
        priority: PROVIDER_PRIORITY.nba_cdn,
        sources: ["nba_cdn"],
        updatedAt: now,
        fetchedAt: now,
        conflicts: [],
        quality: {
          hasStats,
          hasBoxscore,
          hasEvents: false,
          completeness: clamp(0.3 + (hasStats ? 0.25 : 0) + (hasBoxscore ? 0.3 : 0) + (h && a ? 0.05 : 0), 0, 1),
        },
      });
    }),
  );
  return dedupeMatches(out);
}

let cache: { at: number; data: LiveDataResult } | null = null;

interface ProviderConfig {
  name: string;
  sport: LiveSport;
  priority: number;
  fn: () => Promise<NormalizedMatch[]>;
  /** Polling interval while the provider reports live matches. */
  liveIntervalMs: number;
  /** Faster cadence near a kickoff or just after a match ends. */
  idleIntervalMs: number;
  /** Slow cadence when nothing is live or starting soon. */
  quietIntervalMs: number;
}

const PROVIDERS: ProviderConfig[] = [
  { name: "espn", sport: "football", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnFootball, liveIntervalMs: 3_000, idleIntervalMs: 12_000, quietIntervalMs: 600_000 },
  { name: "openligadb", sport: "football", priority: PROVIDER_PRIORITY.openligadb, fn: fetchOpenLigaFootball, liveIntervalMs: 8_000, idleIntervalMs: 30_000, quietIntervalMs: 1_200_000 },
  { name: "thesportsdb", sport: "football", priority: PROVIDER_PRIORITY.thesportsdb, fn: fetchTheSportsDbFootball, liveIntervalMs: 45_000, idleIntervalMs: 180_000, quietIntervalMs: 3_600_000 },
  { name: "espn", sport: "basketball", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnBasketball, liveIntervalMs: 3_000, idleIntervalMs: 12_000, quietIntervalMs: 600_000 },
  { name: "nba_cdn", sport: "basketball", priority: PROVIDER_PRIORITY.nba_cdn, fn: fetchNbaCdnBasketball, liveIntervalMs: 2_500, idleIntervalMs: 15_000, quietIntervalMs: 600_000 },
  { name: "thesportsdb", sport: "basketball", priority: PROVIDER_PRIORITY.thesportsdb, fn: fetchTheSportsDbBasketball, liveIntervalMs: 45_000, idleIntervalMs: 180_000, quietIntervalMs: 3_600_000 },
  { name: "espn", sport: "mlb", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnMlbLive, liveIntervalMs: 10_000, idleIntervalMs: 60_000, quietIntervalMs: 900_000 },
  { name: "espn", sport: "tennis", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnTennisLive, liveIntervalMs: 12_000, idleIntervalMs: 90_000, quietIntervalMs: 1_200_000 },
];

interface ProviderState {
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastChangeAt: number | null;
  providerUpdatedAt: number | null;
  lastHash: string | null;
  lastMatches: NormalizedMatch[];
  lastReport: ProviderReport | null;
  nextDueAt: number;
  consecutiveFailures: number;
  pollIntervalMs: number;
}

const providerStates = new Map<string, ProviderState>();
const providerKey = (c: { name: string; sport: LiveSport }) => `${c.name}:${c.sport}`;

function providerState(c: { name: string; sport: LiveSport }): ProviderState {
  const key = providerKey(c);
  let st = providerStates.get(key);
  if (!st) {
    st = {
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastChangeAt: null,
      providerUpdatedAt: null,
      lastHash: null,
      lastMatches: [],
      lastReport: null,
      nextDueAt: 0,
      consecutiveFailures: 0,
      pollIntervalMs: 0,
    };
    providerStates.set(key, st);
  }
  return st;
}

function matchesHash(matches: NormalizedMatch[]): string {
  return JSON.stringify(
    [...matches]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((m) => [m.id, m.home.score, m.away.score, m.clock, m.period, m.minute, m.redHome, m.redAway, m.players.length, m.events.length, m.plays.length, m.home.stats, m.away.stats]),
  );
}

function iso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

function freshnessOf(reports: ProviderReport[], now: number, cacheMode: "hit" | "miss"): LiveFreshness {
  const attempts = reports.map((r) => (r.lastAttemptAt ? Date.parse(r.lastAttemptAt) : NaN)).filter(Number.isFinite);
  const successes = reports.map((r) => (r.lastSuccessAt ? Date.parse(r.lastSuccessAt) : NaN)).filter(Number.isFinite);
  const changes = reports.map((r) => (r.lastChangeAt ? Date.parse(r.lastChangeAt) : NaN)).filter(Number.isFinite);
  const updates = reports.map((r) => (r.providerUpdatedAt ? Date.parse(r.providerUpdatedAt) : NaN)).filter(Number.isFinite);
  const lastSuccessAt = successes.length ? Math.max(...successes) : null;
  const ageMs = lastSuccessAt == null ? null : Math.max(0, now - lastSuccessAt);
  return {
    serverTime: new Date(now).toISOString(),
    lastAttemptAt: iso(attempts.length ? Math.max(...attempts) : null),
    lastSuccessAt: iso(lastSuccessAt),
    lastChangeAt: iso(changes.length ? Math.max(...changes) : null),
    providerUpdatedAt: iso(updates.length ? Math.max(...updates) : null),
    ageMs,
    stale: cacheMode === "hit" || lastSuccessAt == null || (ageMs ?? Infinity) > STALE_SUCCESS_MS,
    refreshing: false,
  };
}


export async function getLiveData(opts: { force?: boolean; now?: number } = {}): Promise<LiveDataResult> {
  const now = opts.now ?? Date.now();
  if (!opts.force && cache && now - cache.at < CACHE_TTL_MS) {
    const cached = cache.data;
    return { ...cached, cache: "hit", freshness: { ...cached.freshness, serverTime: new Date(now).toISOString(), stale: true } };
  }
  const nbaEnabled = await isSportEnabled("nba");
  const mlbEnabled = await isSportEnabled("mlb");
  const tennisEnabled = await isSportEnabled("tennis");
  const activeProviders = PROVIDERS.filter((cfg) => {
    if (cfg.sport === "basketball") return nbaEnabled;
    if (cfg.sport === "mlb") return mlbEnabled;
    if (cfg.sport === "tennis") return tennisEnabled;
    return true;
  });
  const settled = await Promise.all(activeProviders.map((cfg) => runProvider(cfg, now, Boolean(opts.force))));
  const reports = settled.map((s) => s.report);
  const inputsFor = (sport: LiveSport) =>
    settled
      .filter((s) => s.report.sport === sport)
      .map((s) => ({ provider: s.report.name, priority: s.priority, matches: s.returned }));
  const fb = mergeProviderMatches(inputsFor("football"), now);
  const bb = mergeProviderMatches(inputsFor("basketball"), now);
  const mlb = mergeProviderMatches(inputsFor("mlb"), now);
  const tennis = mergeProviderMatches(inputsFor("tennis"), now);
  const ok = reports.some((r) => r.ok);
  const freshness = freshnessOf(reports, now, "miss");
  freshness.refreshing = reports.some((r) => r.throttled);
  const data: LiveDataResult = {
    fetchedAt: new Date(now).toISOString(),
    football: fb.matches,
    basketball: bb.matches,
    mlb: mlb.matches,
    tennis: tennis.matches,
    providers: reports,
    conflicts: [...fb.conflicts, ...bb.conflicts, ...mlb.conflicts, ...tennis.conflicts],
    ok,
    cache: "miss",
    freshness,
  };
  cache = { at: now, data };
  return data;
}

async function runProvider(
  cfg: ProviderConfig,
  now: number,
  force: boolean,
): Promise<{ report: ProviderReport; returned: NormalizedMatch[]; priority: number }> {
  const st = providerState(cfg);
  if (!force && now < st.nextDueAt && st.lastReport) {
    return {
      report: { ...st.lastReport, throttled: true },
      returned: st.lastMatches,
      priority: cfg.priority,
    };
  }
  const t0 = Date.now();
  const prev = st.lastReport;
  try {
    const matches = await fnInternal(cfg.fn);
    const attemptAt = t0;
    const doneAt = Date.now();
    const providerKey = `${cfg.name}:${cfg.sport}`;
    let intervalMs = cfg.quietIntervalMs;
    if (matches.length > 0) intervalMs = cfg.liveIntervalMs;
    else if (hasNearMatch(providerKey, doneAt)) intervalMs = cfg.idleIntervalMs;
    const hash = matchesHash(matches);
    if (hash !== st.lastHash) {
      st.lastChangeAt = doneAt;
      st.lastHash = hash;
    }
    st.lastMatches = matches;
    st.lastSuccessAt = doneAt;
    st.consecutiveFailures = 0;
    const providerTime = matches.reduce((max, m) => Math.max(max, m.updatedAt || 0), 0);
    if (providerTime > 0) st.providerUpdatedAt = Math.min(doneAt, providerTime);
    st.pollIntervalMs = intervalMs;
    st.nextDueAt = doneAt + intervalMs;
    const report: ProviderReport = {
      name: cfg.name,
      sport: cfg.sport,
      ok: true,
      latencyMs: doneAt - t0,
      matches: matches.length,
      stale: matches.filter((m) => isStale(m, doneAt)).length,
      lastAttemptAt: iso(attemptAt),
      lastSuccessAt: iso(st.lastSuccessAt),
      lastChangeAt: iso(st.lastChangeAt),
      providerUpdatedAt: iso(st.providerUpdatedAt ?? st.lastSuccessAt),
      consecutiveFailures: 0,
      pollIntervalMs: intervalMs,
      status: "operational",
      lastFailureAt: st.lastReport?.ok === false ? st.lastReport.lastAttemptAt : prev?.lastFailureAt ?? null,
    };
    st.lastAttemptAt = attemptAt;
    st.lastReport = report;
    return { report, returned: matches, priority: cfg.priority };
  } catch (e) {
    st.lastAttemptAt = t0;
    st.consecutiveFailures += 1;
    const retryAfterMs = typeof (e as { retryAfterMs?: unknown })?.retryAfterMs === "number" ? (e as { retryAfterMs: number }).retryAfterMs : 0;
    const backoff = Math.min(
      Math.max(MAX_FAILURE_BACKOFF_MS, retryAfterMs ? 300_000 : 0),
      Math.max(Math.max(cfg.liveIntervalMs * 2, cfg.idleIntervalMs) * st.consecutiveFailures, retryAfterMs),
    );
    st.pollIntervalMs = backoff;
    st.nextDueAt = Date.now() + backoff;
    const report: ProviderReport = {
      name: cfg.name,
      sport: cfg.sport,
      ok: false,
      latencyMs: Date.now() - t0,
      matches: 0,
      stale: st.lastMatches.length,
      error: e instanceof Error ? e.message : "provider failed",
      lastAttemptAt: iso(t0),
      // A failure never advances lastSuccessAt; last-known-good data stays available.
      lastSuccessAt: iso(st.lastSuccessAt ?? (prev?.lastSuccessAt ? Date.parse(prev.lastSuccessAt) : null)),
      lastChangeAt: iso(st.lastChangeAt ?? (prev?.lastChangeAt ? Date.parse(prev.lastChangeAt) : null)),
      providerUpdatedAt: iso(st.providerUpdatedAt ?? st.lastSuccessAt),
      consecutiveFailures: st.consecutiveFailures,
      fellBackToLastGood: st.lastMatches.length > 0,
      pollIntervalMs: backoff,
      status: "unavailable",
      lastFailureAt: iso(t0),
    };
    st.lastReport = report;
    return { report, returned: st.lastMatches, priority: cfg.priority };
  }
}

async function fnInternal(fn: () => Promise<NormalizedMatch[]>): Promise<NormalizedMatch[]> {
  const res = await fn();
  // fetchJson returns null on HTTP/network failure; providers that found nothing return [].
  // A null feed is a failure, not an empty success, so lastSuccessAt does not advance.
  if (res == null) throw new Error("provider request failed");
  return res;
}

export function resetLiveDataCache(): void {
  cache = null;
  providerStates.clear();
  upcomingKickoffs.clear();
}
