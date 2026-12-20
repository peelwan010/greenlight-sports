import { normalizePlayerName } from "./ledger";

/**
 * StatMuse fallback source. Uses the public answer pages under
 * https://www.statmuse.com/{nba|fc}/ask/<question> and reads the answer from
 * the page's meta description / title. Never throws: any miss returns null.
 */

export interface StatMuseScore {
  homeScore: number;
  awayScore: number;
}

export interface StatMusePlayerLine {
  pts: number;
  reb: number;
  ast: number;
  tpm: number | null;
}

const STATMUSE_CACHE_LIMIT = 400;
const pageCache = new Map<string, { title: string; desc: string } | null>();

export function statmuseSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function statmuseDateSlug(iso: string, timeZone: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "long", day: "numeric" }).formatToParts(d);
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    const year = parts.find((p) => p.type === "year")?.value;
    if (!month || !day || !year) return null;
    return `${month.toLowerCase()}-${Number(day)}-${year}`;
  } catch {
    return null;
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

async function statmusePage(domain: "nba" | "fc", question: string): Promise<{ title: string; desc: string } | null> {
  const slug = statmuseSlug(question);
  if (!slug) return null;
  const key = `${domain}:${slug}`;
  const cached = pageCache.get(key);
  if (cached !== undefined) return cached;
  let result: { title: string; desc: string } | null = null;
  try {
    const res = await fetch(`https://www.statmuse.com/${domain}/ask/${slug}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; GreenLight/1.0)", Accept: "text/html" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (res.ok) {
      const html = await res.text();
      const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
      const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
      const title = decodeEntities(titleMatch?.[1] ?? "");
      const desc = decodeEntities(descMatch?.[1] ?? "");
      if (desc && !desc.startsWith("Instant answers to your")) result = { title, desc };
    }
  } catch {
    result = null;
  }
  if (pageCache.size >= STATMUSE_CACHE_LIMIT) {
    const first = pageCache.keys().next().value;
    if (first !== undefined) pageCache.delete(first);
  }
  pageCache.set(key, result);
  return result;
}

function teamMatches(name: string, team: string): boolean {
  const a = normalizePlayerName(name);
  const b = normalizePlayerName(team);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const aLast = a.split(" ").slice(-1)[0];
  const bLast = b.split(" ").slice(-1)[0];
  return aLast === bLast;
}

/** Parse a StatMuse score title such as "Lakers 114-106 Nuggets (Dec 19, 2026)" or "Liverpool 2-1 Tottenham (Dec 19, 2026)". */
export function parseStatmuseScore(title: string, homeTeam: string, awayTeam: string): StatMuseScore | null {
  const m = title.match(/^(.+?)\s+(\d+)-(\d+)\s+(.+?)\s*\((?:[^)]*)\)/);
  if (!m) return null;
  const leftName = m[1].trim();
  const leftScore = Number(m[2]);
  const rightScore = Number(m[3]);
  const rightName = m[4].trim();
  if (teamMatches(leftName, homeTeam) && teamMatches(rightName, awayTeam)) return { homeScore: leftScore, awayScore: rightScore };
  if (teamMatches(leftName, awayTeam) && teamMatches(rightName, homeTeam)) return { homeScore: rightScore, awayScore: leftScore };
  return null;
}

/** Parse a StatMuse single-game player answer, e.g. "averaged 18.0 points, 7.0 assists and 4.0 rebounds in 1 game". */
export function parseStatmusePlayerStats(desc: string): StatMusePlayerLine | null {
  if (!desc) return null;
  const games = desc.match(/in\s+(\d+)\s+games?/i);
  if (/averaged/i.test(desc) && (!games || Number(games[1]) !== 1)) return null;
  const num = (re: RegExp) => {
    const m = desc.match(re);
    return m ? Number(m[1]) : null;
  };
  const pts = num(/(\d+(?:\.\d+)?)\s+points?\b/i);
  if (pts === null) return null;
  const reb = num(/(\d+(?:\.\d+)?)\s+rebounds?\b/i) ?? 0;
  const ast = num(/(\d+(?:\.\d+)?)\s+assists?\b/i) ?? 0;
  const tpm = num(/(\d+)\s+three[- ]?pointers?\b/i) ?? num(/(\d+)\s+threes?\b/i);
  return { pts, reb, ast, tpm };
}

export async function statmuseMatchScore(
  sport: "football" | "basketball",
  homeTeam: string,
  awayTeam: string,
  kickoffIso: string,
): Promise<StatMuseScore | null> {
  const domain = sport === "basketball" ? "nba" : "fc";
  const timeZone = sport === "basketball" ? "America/New_York" : "UTC";
  const dateSlug = statmuseDateSlug(kickoffIso, timeZone);
  if (!dateSlug) return null;
  const page = await statmusePage(domain, `${homeTeam} vs ${awayTeam} score ${dateSlug}`);
  if (!page) return null;
  return parseStatmuseScore(page.title, homeTeam, awayTeam);
}

export async function statmusePlayerLine(
  playerName: string,
  opponentTeam: string,
  kickoffIso: string,
): Promise<StatMusePlayerLine | null> {
  const dateSlug = statmuseDateSlug(kickoffIso, "America/New_York");
  if (!dateSlug || !playerName || !opponentTeam) return null;
  const page = await statmusePage("nba", `${playerName} stats vs ${opponentTeam} ${dateSlug}`);
  if (!page) return null;
  const line = parseStatmusePlayerStats(page.desc);
  if (!line) return null;
  if (line.tpm === null) {
    const threes = await statmusePage("nba", `${playerName} threes vs ${opponentTeam} ${dateSlug}`);
    const m = threes?.desc.match(/(\d+)\s+(?:three[- ]?pointers?|threes?)\b/i);
    if (m) line.tpm = Number(m[1]);
    else if (threes && /(no|0)\s+three|did not (make|hit)/i.test(threes.desc)) line.tpm = 0;
  }
  return line;
}

export function statmusePlayerNameFromLabel(label: string): string | null {
  const m = label.match(/^(.+?)\s+(?:over|under)\s+/i);
  return m ? m[1].trim() : null;
}
