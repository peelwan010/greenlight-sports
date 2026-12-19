import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "./basketball";
import type { Fixture, FootballBoard, Selection } from "./football";
import { footballLine, gradePrediction, outcomeLabel, teamLine, type Grade, type MatchResult } from "./ledger";
import { basketballResult, footballResult } from "./ledger-settle";
import { resolveLedgerDb, type D1Like } from "./ledger-store";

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

export function dayDates(now = new Date()): Record<DayKey, string> {
  const today = istDayOf(now);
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

export function footballArchiveRows(board: FootballBoard): ArchivedRow[] {
  const now = new Date().toISOString();
  return board.fixtures
    .map((fx): ArchivedRow | null => {
      const day = istDayOf(fx.kickoff);
      if (!day) return null;
      return {
        sport: "football",
        match_id: fx.id,
        day_ist: day,
        league: fx.league,
        league_short: fx.leagueShort ?? null,
        kickoff: fx.kickoff,
        home_team: fx.home.name,
        away_team: fx.away.name,
        status_state: fx.statusState || "pre",
        home_score: null,
        away_score: null,
        home_ht_score: null,
        away_ht_score: null,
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
  return board.games
    .map((g): ArchivedRow | null => {
      const day = istDayOf(g.kickoff);
      if (!day) return null;
      return {
        sport: "basketball",
        match_id: g.id,
        day_ist: day,
        league: "nba",
        league_short: "NBA",
        kickoff: g.kickoff,
        home_team: g.home.name,
        away_team: g.away.name,
        status_state: g.statusState || "pre",
        home_score: null,
        away_score: null,
        home_ht_score: null,
        away_ht_score: null,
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
   tips_json, tips_captured_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(sport, match_id, day_ist) DO UPDATE SET
  league = excluded.league,
  league_short = excluded.league_short,
  kickoff = excluded.kickoff,
  home_team = excluded.home_team,
  away_team = excluded.away_team,
  updated_at = excluded.updated_at`;

function upsertMemory(row: ArchivedRow): void {
  const k = rowKey(row);
  const existing = memoryRows.get(k);
  if (existing) {
    // Predictions and results already captured for this match-day are frozen.
    memoryRows.set(k, {
      ...row,
      tips_json: existing.tips_json,
      tips_captured_at: existing.tips_captured_at,
      status_state: existing.status_state === "post" ? "post" : row.status_state,
      home_score: existing.home_score,
      away_score: existing.away_score,
      home_ht_score: existing.home_ht_score,
      away_ht_score: existing.away_ht_score,
      players_json: existing.players_json,
    });
  } else {
    memoryRows.set(k, { ...row });
  }
}

async function upsertRows(db: D1Like | null, rows: ArchivedRow[]): Promise<void> {
  if (!rows.length) return;
  if (!db) {
    for (const r of rows) upsertMemory(r);
    return;
  }
  const stmts = rows.map((r) =>
    db.prepare(UPSERT_SQL).bind(
      r.sport, r.match_id, r.day_ist, r.league, r.league_short, r.kickoff, r.home_team, r.away_team,
      r.status_state, r.tips_json, r.tips_captured_at, r.updated_at,
    ),
  );
  await db.batch(stmts);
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

const RESULT_UPDATE_SQL = `UPDATE day_fixtures SET
  status_state = 'post', home_score = ?, away_score = ?, home_ht_score = ?, away_ht_score = ?,
  players_json = COALESCE(?, players_json), updated_at = ?
WHERE sport = ? AND match_id = ? AND day_ist = ?`;

async function updateResult(db: D1Like | null, row: ArchivedRow, r: MatchResult, now: string): Promise<void> {
  if (!db) {
    const k = rowKey(row);
    const cur = memoryRows.get(k);
    if (!cur) return;
    memoryRows.set(k, {
      ...cur,
      status_state: "post",
      home_score: r.homeScore,
      away_score: r.awayScore,
      home_ht_score: r.homeHtScore ?? null,
      away_ht_score: r.awayHtScore ?? null,
      players_json: r.players ? JSON.stringify(r.players) : cur.players_json,
      updated_at: now,
    });
    return;
  }
  await db
    .prepare(RESULT_UPDATE_SQL)
    .bind(
      r.homeScore, r.awayScore, r.homeHtScore ?? null, r.awayHtScore ?? null,
      r.players ? JSON.stringify(r.players) : null, now, row.sport, row.match_id, row.day_ist,
    )
    .run();
}

/**
 * Fill final scores (and NBA box-score lines for player props) into archived rows
 * for one IST day. Only result columns change; tips stay exactly as captured.
 */
export async function refreshDayResults(
  dayIst: string,
  opts: { sport?: DaySport | "all"; db?: D1Like | null } = {},
): Promise<number> {
  const conn = opts.db === undefined ? await resolveLedgerDb() : opts.db;
  const { rows } = await queryArchivedRows(dayIst, { sport: opts.sport, db: conn });
  const cache = new Map<string, any>();
  let updated = 0;
  for (const row of rows) {
    if (row.status_state === "post" && row.home_score !== null && row.away_score !== null) continue;
    let tips: ArchivedTip[] = [];
    try { tips = JSON.parse(row.tips_json) as ArchivedTip[]; } catch { tips = []; }
    const needPlayers = tips.some((t) => Boolean(t.playerId));
    const result = row.sport === "football"
      ? await footballResult(row.league, row.match_id, row.kickoff, cache)
      : await basketballResult(row.match_id, row.kickoff, needPlayers, cache);
    if (!result) continue;
    await updateResult(conn, row, result, new Date().toISOString());
    updated++;
  }
  return updated;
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
          },
          result,
        );
      } catch {
        g = null;
      }
    }
    return {
      ...t,
      outcome: g?.outcome ?? null,
      outcomeLabel: g ? outcomeLabel(g.outcome) : null,
      detail: g?.detail ?? null,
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
  const existing = await queryArchivedRows(dayIst, { sport: opts.sport, db: conn });
  if (existing.rows.length) return 0;

  const start = `${shiftDay(dayIst, -1)}T18:30Z`; // 00:00 IST
  const end = `${dayIst}T18:30Z`; // 24:00 IST
  const sportSql = opts.sport && opts.sport !== "all" ? " AND sport = ?" : "";
  const binds = opts.sport && opts.sport !== "all" ? [start, end, opts.sport] : [start, end];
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
