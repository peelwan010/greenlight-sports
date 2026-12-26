import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "./basketball";
import type { Fixture, FootballBoard, Selection } from "./football";
import { footballLine, gradePrediction, outcomeLabel, teamLine, type Grade, type MatchResult } from "./ledger";
import { basketballResult, footballResult } from "./ledger-settle";
import { statmuseMatchScore, statmusePlayerLine, statmusePlayerNameFromLabel } from "./statmuse";
import { resolveLedgerDb, type D1Like } from "./ledger-store";
import { reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf, rowsWrittenSum } from "./d1-budget";
import { completionMsOf, matchDurationMs } from "./tab-window";

export const IST_TZ = "Asia/Kolkata";
export type DayKey = "yesterday" | "today" | "tomorrow";
export type DaySport = "football" | "basketball";

const DAY_KEYS: DayKey[] = ["yesterday", "today", "tomorrow"];

const istDayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Calendar day (YYYY-MM-DD) of an instant in IST. */
export function istDayOf(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  const parts = istDayFormat.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Shift a YYYY-MM-DD calendar day without touching time zones. */
export function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * A sports day rolls over at 15:00 IST (09:30 UTC). NBA games tip off on US
 * evenings, which are early morning IST the next calendar day; a 15:00 IST
 * cutoff keeps a night's NBA with the previous day's European football so both
 * sports land on the same Yesterday tab once every match is finished.
 */
export const SPORTS_DAY_CUTOFF_HOUR_IST = 15;
const SPORTS_DAY_CUTOFF_UTC = "09:30";

/** Sports-day label (YYYY-MM-DD) of an instant: the IST date it falls on after shifting back by the 15:00 IST cutoff. */
export function sportsDayOf(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  return istDayOf(new Date(d.getTime() - SPORTS_DAY_CUTOFF_HOUR_IST * 3600 * 1000));
}

export function dayDates(now = new Date()): Record<DayKey, string> {
  const today = sportsDayOf(now);
  return { yesterday: shiftDay(today, -1), today, tomorrow: shiftDay(today, 1) };
}

export function isDayKey(value: string | null | undefined): value is DayKey {
  return value === "yesterday" || value === "today" || value === "tomorrow";
}

export interface ArchivedTip {
  key: string;
  group: string;
  label: string;
  verdict: Selection["verdict"];
  prob: number;
  odds: number | null;
  line: number | null;
  playerId?: string;
  stat?: string;
  side?: "over" | "under";
  /** Settled result carried over from the prospective ledger when scores are not available yet. */
  ledgerOutcome?: number | null;
  ledgerDetail?: string | null;
  ledgerActual?: number | null;
}

export interface DayTip extends ArchivedTip {
  /** 0 loss, 0.5 half loss, 1 win, 0.75 half win; null when not graded yet. */
  outcome: number | null;
  outcomeLabel: string | null;
  detail: string | null;
  actualValue: number | null;
}

export interface DayFixture {
  sport: DaySport;
  id: string;
  dayIst: string;
  league: string;
  leagueShort: string | null;
  kickoff: string;
  homeTeam: string;
  awayTeam: string;
  statusState: string;
  homeScore: number | null;
  awayScore: number | null;
  homeHtScore: number | null;
  awayHtScore: number | null;
  /** Official completion instant used for the rolling 24-hour Finished window. */
  completedAt: string | null;
  tips: DayTip[];
  archivedAt: string;
}

export interface DayBoard {
  day: DayKey;
  dayIst: string;
  fixtures: DayFixture[];
  archivedAt: string | null;
  storage: "d1" | "memory";
}

interface ArchivedRow {
  sport: DaySport;
  match_id: string;
  day_ist: string;
  league: string;
  league_short: string | null;
  kickoff: string;
  home_team: string;
  away_team: string;
  status_state: string;
  home_score: number | null;
  away_score: number | null;
  home_ht_score: number | null;
  away_ht_score: number | null;
  completed_at?: string | null;
  tips_json: string;
  players_json: string | null;
  tips_captured_at: string;
  updated_at: string;
}

const globalStore = globalThis as unknown as { __glDayArchive?: Map<string, ArchivedRow> };
const memoryRows: Map<string, ArchivedRow> = (globalStore.__glDayArchive ??= new Map());

function rowKey(r: { sport: string; match_id?: string; matchId?: string; day_ist: string }): string {
  return `${r.sport}:${r.match_id ?? r.matchId}:${r.day_ist}`;
}

function selectionTip(s: Selection, line: number | null): ArchivedTip {
  return {
    key: s.key,
    group: s.group,
    label: s.label,
    verdict: s.verdict,
    prob: s.prob,
    odds: s.odds ?? s.bestOdds ?? null,
    line,
  };
}

/** All non-avoid football predictions for a fixture, in board order. */
export function footballFixtureTips(fx: Fixture): ArchivedTip[] {
  const picked = new Set(fx.topPicks.map((p) => p.key));
  if (fx.marketGap) picked.add(fx.marketGap.key);
  const out: ArchivedTip[] = [];
  for (const s of fx.markets) {
    if (s.verdict === "avoid" && !picked.has(s.key)) continue;
    out.push(selectionTip(s, footballLine(s.key)));
  }
  return out;
}

function propTip(player: BballPlayer, p: PropPick): ArchivedTip {
  return {
    key: `player:${player.id}:${p.stat}:${p.side}:${p.line}`,
    group: `Player props / ${p.statLabel}`,
    label: `${player.name} ${p.side} ${p.line} ${p.statLabel}`,
    verdict: p.verdict,
    prob: p.prob,
    odds: null,
    line: p.line,
    playerId: player.id,
    stat: p.stat,
    side: p.side,
  };
}

/** All non-avoid basketball predictions for a game (team markets + player props). */
export function basketballGameTips(g: BballGame, players: BballPlayer[]): ArchivedTip[] {
  const picked = new Set([...g.topPicks.map((p) => p.key), g.marketGap?.key].filter(Boolean) as string[]);
  const out: ArchivedTip[] = [];
  for (const s of g.markets) {
    if (s.verdict === "avoid" && !picked.has(s.key)) continue;
    out.push(selectionTip(s, teamLine(s.key, g.odds)));
  }
  for (const player of players) {
    if (player.gameId !== g.id) continue;
    const seen = new Set<string>();
    for (const p of player.recommended) {
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      out.push(propTip(player, p));
    }
  }
  return out;
}

function completionStamp(sport: DaySport, kickoff: string, statusState: string, completedAt: string | null | undefined, nowMs: number): string | null {
  if (statusState !== "post" && statusState !== "final") return completedAt ?? null;
  if (completedAt) return completedAt;
  const kickoffMs = Date.parse(kickoff);
  if (!Number.isFinite(kickoffMs)) return null;
  return new Date(Math.min(nowMs, kickoffMs + matchDurationMs(sport))).toISOString();
}

export function footballArchiveRows(board: FootballBoard): ArchivedRow[] {
  const now = new Date().toISOString();
  const nowMs = Date.parse(board.fetchedAt || now);
  return board.fixtures
    .map((fx): ArchivedRow | null => {
      const day = sportsDayOf(fx.kickoff);
      if (!day) return null;
      const status = fx.statusState || "pre";
      return {
        sport: "football",
        match_id: fx.id,
        day_ist: day,
        league: fx.league,
        league_short: fx.leagueShort ?? null,
        kickoff: fx.kickoff,
        home_team: fx.home.name,
        away_team: fx.away.name,
        status_state: status,
        home_score: status === "in" || status === "post" ? fx.homeScore ?? null : null,
        away_score: status === "in" || status === "post" ? fx.awayScore ?? null : null,
        home_ht_score: status === "post" ? fx.homeHtScore ?? null : null,
        away_ht_score: status === "post" ? fx.awayHtScore ?? null : null,
        completed_at: completionStamp("football", fx.kickoff, status, fx.completedAt, Number.isFinite(nowMs) ? nowMs : Date.now()),
        tips_json: JSON.stringify(footballFixtureTips(fx)),
        players_json: null,
        tips_captured_at: board.fetchedAt || now,
        updated_at: now,
      };
    })
    .filter((r): r is ArchivedRow => Boolean(r));
}

export function basketballArchiveRows(board: BasketballBoard): ArchivedRow[] {
  const now = new Date().toISOString();
  const nowMs = Date.parse(board.fetchedAt || now);
  return board.games
    .map((g): ArchivedRow | null => {
      const day = sportsDayOf(g.kickoff);
      if (!day) return null;
      const status = g.statusState || "pre";
      return {
        sport: "basketball",
        match_id: g.id,
        day_ist: day,
        league: "nba",
        league_short: "NBA",
        kickoff: g.kickoff,
        home_team: g.home.name,
        away_team: g.away.name,
        status_state: status,
        home_score: status === "in" || status === "post" ? g.homeScore ?? null : null,
        away_score: status === "in" || status === "post" ? g.awayScore ?? null : null,
        home_ht_score: status === "post" ? g.homeHtScore ?? null : null,
        away_ht_score: status === "post" ? g.awayHtScore ?? null : null,
        completed_at: completionStamp("basketball", g.kickoff, status, g.completedAt, Number.isFinite(nowMs) ? nowMs : Date.now()),
        tips_json: JSON.stringify(basketballGameTips(g, board.players)),
        players_json: null,
        tips_captured_at: board.fetchedAt || now,
        updated_at: now,
      };
    })
    .filter((r): r is ArchivedRow => Boolean(r));
}

const UPSERT_SQL = `INSERT INTO day_fixtures
  (sport, match_id, day_ist, league, league_short, kickoff, home_team, away_team, status_state,
   home_score, away_score, home_ht_score, away_ht_score, completed_at,
   tips_json, tips_captured_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(sport, match_id, day_ist) DO UPDATE SET
  league = excluded.league,
  league_short = excluded.league_short,
  kickoff = excluded.kickoff,
  home_team = excluded.home_team,
  away_team = excluded.away_team,
  status_state = CASE WHEN day_fixtures.status_state = 'post' THEN 'post' ELSE excluded.status_state END,
  home_score = CASE WHEN day_fixtures.status_state = 'post' THEN day_fixtures.home_score ELSE COALESCE(excluded.home_score, day_fixtures.home_score) END,
  away_score = CASE WHEN day_fixtures.status_state = 'post' THEN day_fixtures.away_score ELSE COALESCE(excluded.away_score, day_fixtures.away_score) END,
  home_ht_score = CASE WHEN day_fixtures.status_state = 'post' THEN day_fixtures.home_ht_score ELSE COALESCE(excluded.home_ht_score, day_fixtures.home_ht_score) END,
  away_ht_score = CASE WHEN day_fixtures.status_state = 'post' THEN day_fixtures.away_ht_score ELSE COALESCE(excluded.away_ht_score, day_fixtures.away_ht_score) END,
  completed_at = COALESCE(day_fixtures.completed_at, excluded.completed_at),
  updated_at = excluded.updated_at`;

function mergeArchiveRow(existing: ArchivedRow, row: ArchivedRow): ArchivedRow {
  // Predictions are frozen forever; results and status advance until full time.
  const frozenPost = existing.status_state === "post";
  return {
    ...row,
    tips_json: existing.tips_json,
    tips_captured_at: existing.tips_captured_at,
    status_state: frozenPost ? "post" : row.status_state,
    home_score: frozenPost ? existing.home_score : (row.home_score ?? existing.home_score),
    away_score: frozenPost ? existing.away_score : (row.away_score ?? existing.away_score),
    home_ht_score: frozenPost ? existing.home_ht_score : (row.home_ht_score ?? existing.home_ht_score),
    away_ht_score: frozenPost ? existing.away_ht_score : (row.away_ht_score ?? existing.away_ht_score),
    completed_at: existing.completed_at ?? row.completed_at,
    players_json: existing.players_json ?? row.players_json,
  };
}

function upsertMemory(row: ArchivedRow): void {
  const k = rowKey(row);
  const existing = memoryRows.get(k);
  memoryRows.set(k, existing ? mergeArchiveRow(existing, row) : { ...row });
}

const ARCHIVE_CHANGE_KEYS = [
  "league", "league_short", "kickoff", "home_team", "away_team",
  "status_state", "home_score", "away_score", "home_ht_score", "away_ht_score", "completed_at",
] as const;

function sameArchiveRow(a: ArchivedRow, b: ArchivedRow): boolean {
  return ARCHIVE_CHANGE_KEYS.every((k) => (a[k] ?? null) === (b[k] ?? null));
}

async function onlyChangedRows(db: D1Like, rows: ArchivedRow[]): Promise<ArchivedRow[]> {
  const days = [...new Set(rows.map((r) => r.day_ist))];
  const existing = new Map<string, ArchivedRow>();
  const cols = `sport, match_id, day_ist, ${ARCHIVE_CHANGE_KEYS.join(", ")}`;
  for (let i = 0; i < days.length; i += 20) {
    const chunk = days.slice(i, i + 20);
    try {
      const res = await db
        .prepare(`SELECT ${cols} FROM day_fixtures WHERE day_ist IN (${chunk.map(() => "?").join(",")})`)
        .bind(...chunk)
        .all<ArchivedRow>();
      for (const row of res.results ?? []) existing.set(rowKey(row), row);
    } catch {
      // If the existing rows cannot be read, fall back to upserting as before.
      return rows;
    }
  }
  return rows.filter((row) => {
    const prev = existing.get(rowKey(row));
    if (!prev) return true;
    return !sameArchiveRow(prev, mergeArchiveRow(prev, row));
  });
}

async function upsertRows(db: D1Like | null, rows: ArchivedRow[]): Promise<void> {
  if (!rows.length) return;
  if (!db) {
    for (const r of rows) {
      const k = rowKey(r);
      const existing = memoryRows.get(k);
      const next = existing ? mergeArchiveRow(existing, r) : { ...r };
      if (existing && sameArchiveRow(existing, next)) continue;
      memoryRows.set(k, next);
    }
    return;
  }
  const changed = await onlyChangedRows(db, rows);
  if (!changed.length) return;
  for (let i = 0; i < changed.length; i += 50) {
    const chunk = changed.slice(i, i + 50);
    const estimated = chunk.length * 5;
    const budget = await reserveD1WritesBudget(db, estimated, { live: false });
    if (!budget.allowed) break;
    const stmts = chunk.map((r) =>
      db.prepare(UPSERT_SQL).bind(
        r.sport, r.match_id, r.day_ist, r.league, r.league_short, r.kickoff, r.home_team, r.away_team,
        r.status_state, r.home_score, r.away_score, r.home_ht_score, r.away_ht_score, r.completed_at,
        r.tips_json, r.tips_captured_at, r.updated_at,
      ),
    );
    const results = await db.batch(stmts);
    await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenSum(results), live: false });
  }
}

export async function archiveFootballBoard(board: FootballBoard, db?: D1Like | null): Promise<void> {
  const conn = db === undefined ? await resolveLedgerDb() : db;
  await upsertRows(conn, footballArchiveRows(board));
}

export async function archiveBasketballBoard(board: BasketballBoard, db?: D1Like | null): Promise<void> {
  const conn = db === undefined ? await resolveLedgerDb() : db;
  await upsertRows(conn, basketballArchiveRows(board));
}

export async function queryArchivedRows(
  dayIst: string,
  opts: { sport?: DaySport | "all"; db?: D1Like | null } = {},
): Promise<{ rows: ArchivedRow[]; storage: "d1" | "memory" }> {
  const db = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  if (!db) {
    const rows = [...memoryRows.values()]
      .filter((r) => r.day_ist === dayIst && (!opts.sport || opts.sport === "all" || r.sport === opts.sport))
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
    return { rows, storage: "memory" };
  }
  const sql = opts.sport && opts.sport !== "all"
    ? "SELECT * FROM day_fixtures WHERE day_ist = ? AND sport = ? ORDER BY kickoff ASC"
    : "SELECT * FROM day_fixtures WHERE day_ist = ? ORDER BY kickoff ASC";
  const stmt = opts.sport && opts.sport !== "all" ? db.prepare(sql).bind(dayIst, opts.sport) : db.prepare(sql).bind(dayIst);
  const res = await stmt.all<ArchivedRow>();
  return { rows: res.results ?? [], storage: "d1" };
}

export async function queryArchivedRowsByRange(
  startIso: string,
  endIso: string,
  opts: { sport?: DaySport | "all"; db?: D1Like | null } = {},
): Promise<{ rows: ArchivedRow[]; storage: "d1" | "memory" }> {
  const db = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  if (!db) {
    const rows = [...memoryRows.values()]
      .filter((r) =>
        r.kickoff >= startIso && r.kickoff <= endIso &&
        (!opts.sport || opts.sport === "all" || r.sport === opts.sport))
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
    return { rows, storage: "memory" };
  }
  const sportFilter = opts.sport && opts.sport !== "all" ? " AND sport = ?" : "";
  const sql = `SELECT * FROM day_fixtures WHERE kickoff >= ? AND kickoff <= ?${sportFilter} ORDER BY kickoff ASC`;
  const stmt = opts.sport && opts.sport !== "all"
    ? db.prepare(sql).bind(startIso, endIso, opts.sport)
    : db.prepare(sql).bind(startIso, endIso);
  const res = await stmt.all<ArchivedRow>();
  return { rows: res.results ?? [], storage: "d1" };
}

const RESULT_UPDATE_SQL = `UPDATE day_fixtures SET
  status_state = 'post', home_score = ?, away_score = ?,
  home_ht_score = COALESCE(?, home_ht_score), away_ht_score = COALESCE(?, away_ht_score),
  completed_at = COALESCE(completed_at, ?),
  players_json = COALESCE(?, players_json), updated_at = ?
WHERE sport = ? AND match_id = ? AND day_ist = ?`;

async function updateResult(db: D1Like | null, row: ArchivedRow, r: MatchResult, now: string, completedAt: string): Promise<void> {
  if (!db) {
    const k = rowKey(row);
    const cur = memoryRows.get(k);
    if (!cur) return;
    memoryRows.set(k, {
      ...cur,
      status_state: "post",
      home_score: r.homeScore,
      away_score: r.awayScore,
      home_ht_score: r.homeHtScore ?? cur.home_ht_score ?? null,
      away_ht_score: r.awayHtScore ?? cur.away_ht_score ?? null,
      completed_at: cur.completed_at ?? completedAt,
      players_json: r.players && Object.keys(r.players).length ? JSON.stringify(r.players) : cur.players_json,
      updated_at: now,
    });
    return;
  }
  const budget = await reserveD1WritesBudget(db, 5, { live: false, reserve: true });
  if (!budget.allowed) return;
  const res = await db
    .prepare(RESULT_UPDATE_SQL)
    .bind(
      r.homeScore, r.awayScore, r.homeHtScore ?? null, r.awayHtScore ?? null,
      completedAt, r.players ? JSON.stringify(r.players) : null, now, row.sport, row.match_id, row.day_ist,
    )
    .run();
  await reconcileD1WritesBudget(db, { reserved: 5, actual: rowsWrittenOf(res, 1), live: false, reserve: true });
}

/**
 * Fill final scores (and NBA box-score lines for player props) into archived rows
 * for one IST day. Only result columns change; tips stay exactly as captured.
 */
export async function refreshDayResults(
  dayIst: string,
  opts: { sport?: DaySport | "all"; db?: D1Like | null; now?: Date } = {},
): Promise<number> {
  const conn = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  const { rows } = await queryArchivedRows(dayIst, { sport: opts.sport, db: conn });
  const cache = new Map<string, any>();
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  let updated = 0;
  await mapLimit(rows, 6, async (row) => {
    let tips: ArchivedTip[] = [];
    try { tips = JSON.parse(row.tips_json) as ArchivedTip[]; } catch { tips = []; }
    let storedPlayers: MatchResult["players"] = undefined;
    try { storedPlayers = row.players_json ? (JSON.parse(row.players_json) as MatchResult["players"]) : undefined; } catch { storedPlayers = undefined; }
    const hasPlayers = Boolean(storedPlayers && Object.keys(storedPlayers).length);
    const needPlayers = tips.some((t) => Boolean(t.playerId));
    const needBox = needPlayers && !hasPlayers;
    const needHt = row.sport === "football"
      && tips.some((t) => t.key.startsWith("ht_") || t.key.startsWith("htft_"))
      && (row.home_ht_score === null || row.away_ht_score === null);
    if (row.status_state === "post" && row.home_score !== null && row.away_score !== null && !needBox && !needHt) return;
    let result: MatchResult | null = row.sport === "football"
      ? await footballResult(row.league, row.match_id, row.kickoff, cache)
      : await basketballResult(row.match_id, row.kickoff, needBox, cache);
    if (!result) {
      const kickoffAt = Date.parse(row.kickoff);
      const shouldBeFinal = Number.isFinite(kickoffAt) && kickoffAt + matchDurationMs(row.sport) <= now.getTime();
      const score = shouldBeFinal ? await statmuseMatchScore(row.sport, row.home_team, row.away_team, row.kickoff) : null;
      if (score) {
        result = {
          sport: row.sport,
          matchId: row.match_id,
          homeScore: score.homeScore,
          awayScore: score.awayScore,
          homeHtScore: row.home_ht_score,
          awayHtScore: row.away_ht_score,
        };
      }
    }
    if (result && row.sport === "basketball" && needBox) {
      const merged: NonNullable<MatchResult["players"]> = {
        ...(storedPlayers ?? {}),
        ...(result.players ?? {}),
      };
      if (Object.keys(merged).length === 0) {
        const wanted: { id: string; name: string }[] = [];
        const seen = new Set<string>();
        for (const t of tips) {
          if (!t.playerId || seen.has(t.playerId)) continue;
          seen.add(t.playerId);
          const playerName = statmusePlayerNameFromLabel(t.label);
          if (playerName) wanted.push({ id: t.playerId, name: playerName });
        }
        const lookups = await mapLimit(wanted, 6, async (p) => {
          const line = (await statmusePlayerLine(p.name, row.home_team, row.kickoff))
            ?? (await statmusePlayerLine(p.name, row.away_team, row.kickoff));
          return line ? ([p.id, line] as const) : null;
        });
        for (const item of lookups) {
          if (!item) continue;
          const [id, line] = item;
          merged[id] = { pts: line.pts, reb: line.reb, ast: line.ast, tpm: line.tpm ?? 0 };
        }
      }
      if (Object.keys(merged).length) result = { ...result, players: merged };
    }
    if (!result) return;
    const kickoffMs = Date.parse(row.kickoff);
    const completedAt = Number.isFinite(kickoffMs)
      ? new Date(Math.min(now.getTime(), kickoffMs + matchDurationMs(row.sport))).toISOString()
      : nowIso;
    await updateResult(conn, row, result, nowIso, completedAt);
    updated++;
  });
  return updated;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
  return out;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export function rowToFixture(row: ArchivedRow): DayFixture {
  const tips = parseJson<ArchivedTip[]>(row.tips_json, []);
  const players = parseJson<MatchResult["players"]>(row.players_json, undefined);
  const result: MatchResult | null =
    row.status_state === "post" && row.home_score !== null && row.away_score !== null
      ? {
          sport: row.sport,
          matchId: row.match_id,
          homeScore: row.home_score,
          awayScore: row.away_score,
          homeHtScore: row.home_ht_score,
          awayHtScore: row.away_ht_score,
          players,
        }
      : null;
  const graded: DayTip[] = tips.map((t) => {
    if (!result && t.ledgerOutcome !== null && t.ledgerOutcome !== undefined) {
      return {
        ...t,
        outcome: t.ledgerOutcome,
        outcomeLabel: outcomeLabel(t.ledgerOutcome),
        detail: t.ledgerDetail ?? null,
        actualValue: t.ledgerActual ?? null,
      };
    }
    let g: Grade | null = null;
    if (result) {
      try {
        g = gradePrediction(
          {
            sport: row.sport,
            selectionKey: t.key,
            line: t.line,
            playerId: t.playerId ?? null,
            stat: (t.stat as any) ?? null,
            side: (t.side as any) ?? null,
            selectionLabel: t.label,
          },
          result,
        );
      } catch {
        g = null;
      }
    }
    const dnp = !g && Boolean(t.playerId) && Boolean(result?.players) && Object.keys(result?.players ?? {}).length > 0;
    return {
      ...t,
      outcome: g?.outcome ?? null,
      outcomeLabel: g ? outcomeLabel(g.outcome) : dnp ? "void" : null,
      detail: g?.detail ?? (dnp ? "Did not play" : null),
      actualValue: g?.actualValue ?? null,
    };
  });
  return {
    sport: row.sport,
    id: row.match_id,
    dayIst: row.day_ist,
    league: row.league,
    leagueShort: row.league_short,
    kickoff: row.kickoff,
    homeTeam: row.home_team,
    awayTeam: row.away_team,
    statusState: row.status_state,
    homeScore: row.home_score,
    awayScore: row.away_score,
    homeHtScore: row.home_ht_score,
    awayHtScore: row.away_ht_score,
    completedAt: row.completed_at ?? null,
    tips: graded,
    archivedAt: row.updated_at,
  };
}

interface LedgerRow {
  sport: DaySport;
  league: string | null;
  match_id: string;
  match_date: string;
  home_team: string | null;
  away_team: string | null;
  market_group: string | null;
  selection_key: string;
  selection_label: string | null;
  line: number | null;
  player_id: string | null;
  stat: string | null;
  side: string | null;
  verdict: string;
  raw_prob: number | null;
  odds_decimal: number | null;
  outcome: number | null;
  actual_value: number | null;
  settlement_detail: string | null;
  predicted_at: string | null;
}

const VERDICT_RANK: Record<string, number> = { green: 0, lean: 1, trap: 2, neutral: 3 };
const LEDGER_TIP_CAP = 80;

/**
 * Seed an empty day from the prospective prediction ledger (which has been
 * recording calls before the day archive existed). Only non-avoid calls are
 * kept; basketball is capped at the 80 strongest so one slate cannot produce a
 * thousand-row table. Existing archive rows always win.
 */
export async function backfillDayFromLedger(
  dayIst: string,
  opts: { sport?: DaySport | "all"; db?: D1Like | null } = {},
): Promise<number> {
  const conn = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  if (!conn) return 0;
  if (!opts.sport || opts.sport === "all") {
    // Check each sport on its own so one seeded archive cannot hide the other sport's backfill.
    let seeded = 0;
    for (const sport of ["football", "basketball"] as DaySport[]) {
      seeded += await backfillDayFromLedger(dayIst, { sport, db: conn });
    }
    return seeded;
  }
  const existing = await queryArchivedRows(dayIst, { sport: opts.sport, db: conn });
  if (existing.rows.length) return 0;

  const start = `${dayIst}T${SPORTS_DAY_CUTOFF_UTC}Z`; // 15:00 IST on dayIst
  const end = `${shiftDay(dayIst, 1)}T${SPORTS_DAY_CUTOFF_UTC}Z`; // 15:00 IST the next day
  const sportSql = " AND sport = ?";
  const binds = [start, end, opts.sport];
  let rows: LedgerRow[] = [];
  try {
    const res = await conn
      .prepare(
        `SELECT sport, league, match_id, match_date, home_team, away_team, market_group,
                selection_key, selection_label, line, player_id, stat, side, verdict,
                raw_prob, odds_decimal, outcome, actual_value, settlement_detail, predicted_at
         FROM predictions
         WHERE match_date >= ? AND match_date < ?${sportSql}
         ORDER BY match_date ASC, predicted_at ASC`,
      )
      .bind(...binds)
      .all<LedgerRow>();
    rows = res.results ?? [];
  } catch {
    return 0; // ledger table unavailable: leave the archive empty rather than failing the page
  }
  if (!rows.length) return 0;

  const groups = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    if (r.verdict === "avoid") continue;
    const k = `${r.sport}:${r.match_id}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }

  let leagueNames: Record<string, string> = {};
  try {
    const { footballData } = await import("./data");
    for (const l of footballData().leagues as { espn: string; short: string }[]) leagueNames[l.espn] = l.short;
  } catch {
    leagueNames = {};
  }
  const archived: ArchivedRow[] = [];
  const now = new Date().toISOString();
  for (const list of groups.values()) {
    const first = list[0];
    const seen = new Set<string>();
    const tips: ArchivedTip[] = [];
    const sorted = [...list].sort(
      (a, b) => (VERDICT_RANK[a.verdict] ?? 9) - (VERDICT_RANK[b.verdict] ?? 9) || (b.raw_prob ?? 0) - (a.raw_prob ?? 0),
    );
    for (const r of sorted) {
      if (seen.has(r.selection_key)) continue;
      seen.add(r.selection_key);
      tips.push({
        key: r.selection_key,
        group: r.market_group ?? "",
        label: r.selection_label ?? r.selection_key,
        verdict: (r.verdict as Selection["verdict"]) ?? "neutral",
        prob: r.raw_prob ?? 0,
        odds: r.odds_decimal ?? null,
        line: r.line ?? null,
        ...(r.player_id ? { playerId: r.player_id, stat: r.stat ?? undefined, side: (r.side as "over" | "under") ?? undefined } : {}),
        ...(r.outcome !== null ? { ledgerOutcome: r.outcome, ledgerDetail: r.settlement_detail, ledgerActual: r.actual_value } : {}),
      });
      if (first.sport === "basketball" && tips.length >= LEDGER_TIP_CAP) break;
    }
    if (!tips.length) continue;
    const captured = list.reduce((min, r) => (r.predicted_at && r.predicted_at < min ? r.predicted_at : min), list[0].predicted_at ?? now);
    archived.push({
      sport: first.sport,
      match_id: first.match_id,
      day_ist: dayIst,
      league: first.league ?? (first.sport === "basketball" ? "nba" : ""),
      league_short: first.sport === "basketball" ? "NBA" : leagueNames[first.league ?? ""] ?? null,
      kickoff: first.match_date,
      home_team: first.home_team ?? "Home",
      away_team: first.away_team ?? "Away",
      status_state: "pre",
      home_score: null,
      away_score: null,
      home_ht_score: null,
      away_ht_score: null,
      completed_at: null,
      tips_json: JSON.stringify(tips),
      players_json: null,
      tips_captured_at: captured,
      updated_at: now,
    });
  }
  await upsertRows(conn, archived);
  return archived.length;
}

export async function getArchivedDayBoard(
  day: DayKey,
  opts: { sport?: DaySport | "all"; now?: Date; refreshResults?: boolean; db?: D1Like | null } = {},
): Promise<DayBoard> {
  const dates = dayDates(opts.now);
  const dayIst = dates[day];
  const conn = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  if (opts.refreshResults) {
    try {
      await backfillDayFromLedger(dayIst, { sport: opts.sport, db: conn });
    } catch {
      // Backfill is a seed only; the archive below is still served if it fails.
    }
  }
  if (opts.refreshResults) {
    try {
      await refreshDayResults(dayIst, { sport: opts.sport, db: conn });
    } catch {
      // Serving what was archived matters more than a transient result fetch failure.
    }
  }
  const { rows, storage } = await queryArchivedRows(dayIst, { sport: opts.sport, db: conn });
  const fixtures = rows.map(rowToFixture);
  const archivedAt = fixtures.reduce<string | null>((max, f) => (!max || f.archivedAt > max ? f.archivedAt : max), null);
  return { day, dayIst, fixtures, archivedAt, storage };
}

export { DAY_KEYS };
