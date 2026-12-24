import type { D1Like } from "./ledger-store";
import type { ClosingLinesMap, PropStat } from "./live-player-projections";

export interface ClosingLineInput {
  sport: string;
  eventDate: string;
  homeTeam: string;
  awayTeam: string;
  playerName: string;
  playerId?: string | null;
  stat: PropStat;
  line: number;
  overOdds?: number | null;
  underOdds?: number | null;
  bookmaker?: string | null;
  commenceTime?: string | null;
}

export interface ClosingLineRow extends ClosingLineInput {
  key: string;
  books: number;
  capturedAt: string;
}

export function normTeam(raw: string): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const PROP_STATS = new Set<PropStat>(["pts", "reb", "ast", "pra"]);

function median(values: number[]): number | null {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/**
 * Collapse every bookmaker quote for one player/stat into one closing line:
 * the median offered line across books, with the median prices at that line.
 */
export function aggregateClosingLines(rows: ClosingLineInput[], capturedAt = new Date().toISOString()): ClosingLineRow[] {
  const groups = new Map<string, ClosingLineInput[]>();
  for (const r of rows) {
    if (!PROP_STATS.has(r.stat) || !Number.isFinite(r.line) || r.line <= 0) continue;
    if (!r.playerName || !r.eventDate) continue;
    const home = normTeam(r.homeTeam);
    const away = normTeam(r.awayTeam);
    const player = normTeam(r.playerName);
    const key = `${r.sport}:${r.eventDate}:${home}:${away}:${player}:${r.stat}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: ClosingLineRow[] = [];
  for (const [key, list] of groups) {
    const line = median(list.map((x) => x.line));
    if (line === null) continue;
    const atLine = list.filter((x) => Math.abs(x.line - line) < 0.01);
    const sample = atLine[0] ?? list[0];
    const over = median(atLine.map((x) => x.overOdds ?? NaN));
    const under = median(atLine.map((x) => x.underOdds ?? NaN));
    const books = new Set(list.map((x) => x.bookmaker || "consensus")).size;
    out.push({
      ...sample,
      key,
      line,
      overOdds: over,
      underOdds: under,
      books,
      bookmaker: books > 1 ? `${books} books` : sample.bookmaker ?? "consensus",
      capturedAt,
    });
  }
  return out;
}

type MemoryStore = { rows: Map<string, ClosingLineRow> };
const MEMORY_KEY = "__greenlightClosingLinesMemory";

function memory(): MemoryStore {
  const g = globalThis as any;
  if (!g[MEMORY_KEY]) g[MEMORY_KEY] = { rows: new Map<string, ClosingLineRow>() };
  return g[MEMORY_KEY] as MemoryStore;
}

export function resetMemoryClosingLines(): void {
  memory().rows.clear();
}

async function resolveDb(): Promise<D1Like | null> {
  try {
    const mod = await import("@opennextjs/cloudflare");
    const ctx: any = await (mod as any).getCloudflareContext({ async: true });
    const db = ctx?.env?.LEDGER;
    return db && typeof db.prepare === "function" ? (db as D1Like) : null;
  } catch {
    return null;
  }
}

/** Persist the latest pregame snapshot. Re-recording overwrites with the closer-to-tip line. */
export async function recordPlayerClosingLines(
  inputs: ClosingLineInput[],
  now = new Date(),
): Promise<number> {
  const rows = aggregateClosingLines(inputs, now.toISOString());
  if (!rows.length) return 0;
  const db = await resolveDb();
  if (!db) {
    const store = memory();
    for (const r of rows) store.rows.set(r.key, r);
    return rows.length;
  }
  const sql = `INSERT INTO player_closing_lines
    (line_key, sport, event_date, home_team, away_team, player_name, player_id, stat, line, over_odds, under_odds, books, bookmaker, commence_time, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(line_key) DO UPDATE SET
      line = excluded.line,
      over_odds = excluded.over_odds,
      under_odds = excluded.under_odds,
      books = excluded.books,
      bookmaker = excluded.bookmaker,
      player_id = COALESCE(excluded.player_id, player_closing_lines.player_id),
      commence_time = COALESCE(excluded.commence_time, player_closing_lines.commence_time),
      captured_at = excluded.captured_at`;
  let n = 0;
  for (let i = 0; i < rows.length; i += 40) {
    const chunk = rows.slice(i, i + 40);
    const stmts = chunk.map((r) => db.prepare(sql).bind(
      r.key, r.sport, r.eventDate, normTeam(r.homeTeam), normTeam(r.awayTeam),
      normTeam(r.playerName), r.playerId ?? null, r.stat, r.line,
      r.overOdds ?? null, r.underOdds ?? null, r.books, r.bookmaker ?? null,
      r.commenceTime ?? null, r.capturedAt,
    ));
    const results = await db.batch(stmts);
    n += results.reduce((acc, res) => acc + (res?.meta?.changes ?? 0), 0);
  }
  return n;
}

/** Load closing lines for a date window (default yesterday/today/tomorrow) into a name-keyed map. */
export async function loadClosingLines(
  sport: string,
  dates: string[],
  now = new Date(),
): Promise<ClosingLinesMap> {
  const out: ClosingLinesMap = {};
  const push = (r: any) => {
    const player = String(r.player_name ?? "");
    const stat = String(r.stat ?? "") as PropStat;
    if (!PROP_STATS.has(stat)) return;
    const entry = {
      line: Number(r.line),
      overOdds: r.over_odds == null ? null : Number(r.over_odds),
      underOdds: r.under_odds == null ? null : Number(r.under_odds),
      bookmaker: r.bookmaker ?? null,
      capturedAt: r.captured_at ?? null,
    };
    out[player] = { ...(out[player] ?? {}), [stat]: entry };
    if (r.player_id) out[String(r.player_id)] = { ...(out[String(r.player_id)] ?? {}), [stat]: entry };
  };
  const db = await resolveDb();
  if (!db) {
    const wanted = new Set(dates);
    for (const row of memory().rows.values()) {
      if (row.sport !== sport || !wanted.has(row.eventDate)) continue;
      push({ ...row, player_name: normTeam(row.playerName), player_id: row.playerId });
    }
    return out;
  }
  if (!dates.length) return out;
  const marks = dates.map(() => "?").join(", ");
  const res = await db.prepare(
    `SELECT player_name, player_id, stat, line, over_odds, under_odds, bookmaker, captured_at
     FROM player_closing_lines WHERE sport = ? AND event_date IN (${marks})
     ORDER BY captured_at DESC`,
  ).bind(sport, ...dates).all();
  for (const r of (res.results ?? []) as any[]) push(r);
  return out;
}

export function dateWindowAround(isoDate: string, days = 1): string[] {
  const base = new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(base.getTime())) return [isoDate.slice(0, 10)];
  const out: string[] = [];
  for (let d = -days; d <= days; d++) {
    const t = new Date(base.getTime() + d * 86400000);
    out.push(t.toISOString().slice(0, 10));
  }
  return out;
}
