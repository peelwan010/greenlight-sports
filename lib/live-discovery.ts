import { ESPN_BASE, eventStatus, istDateString, parseCompetitors } from "./espn";
import { footballData } from "./data";
import { fixtureCompetitions } from "./competitions";

export interface DiscoveryGame {
  sport: "football" | "basketball" | "mlb" | "tennis";
  league: string;
  leagueName: string;
  id: string;
  home: string;
  away: string;
  homeScore: number;
  awayScore: number;
  state: "pre" | "in" | "post";
  detail: string;
  startUTC: string | null;
}

export interface LiveDiscovery {
  checkedAt: string;
  live: number;
  counts: { football: number; basketball: number; mlb: number; tennis: number };
  games: DiscoveryGame[];
  errors: string[];
  /** True when the check itself failed, so live: 0 is not a real "no games" answer. */
  failed?: boolean;
}

const TIMEOUT_MS = 8_000;

async function getJson(fetchImpl: typeof fetch, url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function teamName(c: any): string {
  return String(c?.displayName ?? c?.team?.displayName ?? c?.team?.name ?? c?.name ?? "Unknown");
}

function teamScore(c: any): number {
  const s = c?.score;
  const n = Number(typeof s === "object" ? (s?.value ?? s?.displayValue) : s);
  return Number.isFinite(n) ? n : 0;
}

function gameFrom(sport: DiscoveryGame["sport"], league: string, leagueName: string, ev: any): DiscoveryGame | null {
  const comp = ev?.competitions?.[0];
  if (!comp) return null;
  const { home, away } = parseCompetitors(comp);
  if (!home || !away) return null;
  const st = eventStatus(ev);
  return {
    sport,
    league,
    leagueName,
    id: String(ev.id ?? ""),
    home: teamName(home),
    away: teamName(away),
    homeScore: teamScore(home),
    awayScore: teamScore(away),
    state: st.state === "in" ? "in" : st.state === "post" ? "post" : "pre",
    detail: st.detail,
    startUTC: typeof comp.date === "string" ? comp.date : null,
  };
}

/** Fetches today's (and last IST day's) ESPN scoreboards directly. Never touches D1 or snapshots. */
export async function discoverLiveGames(fetchImpl: typeof fetch = fetch, now = new Date()): Promise<LiveDiscovery> {
  const errors: string[] = [];

  const footballLeagues: { espn: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const lg of ((footballData().leagues as any[]) ?? [])) {
    const espn = String(lg?.espn ?? "");
    if (espn && !seen.has(espn)) {
      seen.add(espn);
      footballLeagues.push({ espn, name: String(lg.name ?? espn) });
    }
  }
  for (const c of fixtureCompetitions()) {
    if (c.primary && c.espn && !seen.has(c.espn)) {
      seen.add(c.espn);
      footballLeagues.push({ espn: c.espn, name: c.name });
    }
  }

  const today = istDateString(0, now);
  const yesterday = istDateString(-1, now);
  const urls: { sport: DiscoveryGame["sport"]; league: string; leagueName: string; url: string }[] = [];
  for (const lg of footballLeagues) {
    for (const d of [yesterday, today]) {
      urls.push({ sport: "football", league: lg.espn, leagueName: lg.name, url: `${ESPN_BASE}/soccer/${lg.espn}/scoreboard?dates=${d}` });
    }
  }
  urls.push({ sport: "basketball", league: "nba", leagueName: "NBA", url: `${ESPN_BASE}/basketball/nba/scoreboard?dates=${today}` });
  urls.push({ sport: "basketball", league: "nba", leagueName: "NBA", url: `${ESPN_BASE}/basketball/nba/scoreboard?dates=${yesterday}` });
  urls.push({ sport: "mlb", league: "mlb", leagueName: "MLB", url: `${ESPN_BASE}/baseball/mlb/scoreboard?dates=${today}` });
  urls.push({ sport: "tennis", league: "atp", leagueName: "ATP", url: `${ESPN_BASE}/tennis/atp/scoreboard` });
  urls.push({ sport: "tennis", league: "wta", leagueName: "WTA", url: `${ESPN_BASE}/tennis/wta/scoreboard` });

  const results = await Promise.all(
    urls.map(async (u) => {
      try {
        const json = await getJson(fetchImpl, u.url);
        const events = Array.isArray(json?.events) ? json.events : [];
        return events.map((ev: any) => gameFrom(u.sport, u.league, u.leagueName, ev)).filter((g: DiscoveryGame | null): g is DiscoveryGame => g !== null);
      } catch (e) {
        errors.push(`${u.sport} ${u.league}: ${(e as Error).message}`);
        return [];
      }
    }),
  );

  const deduped = new Map<string, DiscoveryGame>();
  for (const list of results) {
    for (const g of list) {
      const key = `${g.sport}:${g.league}:${g.id}`;
      const prev = deduped.get(key);
      if (!prev || (prev.state !== "in" && g.state === "in")) deduped.set(key, g);
    }
  }
  const games = Array.from(deduped.values());

  const counts = { football: 0, basketball: 0, mlb: 0, tennis: 0 };
  let live = 0;
  for (const g of games) {
    if (g.state !== "in") continue;
    counts[g.sport]++;
    live++;
  }
  games.sort((a, b) => (a.state === b.state ? String(a.startUTC).localeCompare(String(b.startUTC)) : a.state === "in" ? -1 : 1));
  return { checkedAt: now.toISOString(), live, counts, games, errors };
}
