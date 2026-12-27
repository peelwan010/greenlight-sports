import type { NewPrediction, Prediction } from "./ledger";
import {
  isMaterialPredictionChange, MAX_PREDICTION_ROWS_PER_SELECTION_PER_DAY, predictionSelectionKey,
} from "./ledger";
import {
  PREDICTION_WRITE_ESTIMATE, reconcileD1WritesBudget, refundD1WritesBudget, reserveD1WritesBudget,
  rowsWrittenOf, rowsWrittenSum,
} from "./d1-budget";
import { invalidReasonFor } from "./prediction-flags";

export interface D1Result<T = any> {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number; rows_written?: number; rows_read?: number };
}

export interface D1Stmt {
  bind(...values: any[]): D1Stmt;
  first<T = any>(): Promise<T | null>;
  all<T = any>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<D1Result[]>;
}

const COLUMNS = [
  "prediction_id", "fingerprint", "predicted_at", "sport", "league", "match_id", "match_date", "home_team", "away_team",
  "market_group", "selection_key", "selection_label", "line", "player_id", "stat", "side", "verdict", "raw_prob",
  "calibrated_prob", "model_version", "rule_version", "ratings_through", "data_generated_at", "board_fetched_at",
  "odds_decimal", "odds_implied", "odds_american", "odds_provider", "closing_odds_decimal", "closing_odds_implied",
  "market_no_vig_prob", "closing_market_no_vig_prob",
  "settled_at", "outcome", "actual_value", "settlement_detail", "settlement_source",
] as const;

const INSERT_SQL = `INSERT OR IGNORE INTO predictions (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`;

function rowValues(p: Prediction): any[] {
  return ([
    p.predictionId, p.fingerprint, p.predictedAt, p.sport, p.league, p.matchId, p.matchDate, p.homeTeam, p.awayTeam,
    p.marketGroup, p.selectionKey, p.selectionLabel, p.line, p.playerId, p.stat, p.side, p.verdict, p.rawProb,
    p.calibratedProb, p.modelVersion, p.ruleVersion, p.ratingsThrough, p.dataGeneratedAt, p.boardFetchedAt,
    p.oddsDecimal, p.oddsImplied, p.oddsAmerican, p.oddsProvider, p.closingOddsDecimal ?? null, p.closingOddsImplied ?? null,
    p.marketNoVigProb ?? null, p.closingMarketNoVigProb ?? null,
    p.settledAt, p.outcome, p.actualValue, p.settlementDetail, p.settlementSource,
  ] as any[]).map((v) => (v === undefined ? null : v));
}

const UPDATE_SQL = `UPDATE predictions SET settled_at = ?, outcome = ?, actual_value = ?, settlement_detail = ?, settlement_source = ?,
  closing_odds_decimal = COALESCE(closing_odds_decimal, ?), closing_odds_implied = COALESCE(closing_odds_implied, ?),
  closing_market_no_vig_prob = COALESCE(closing_market_no_vig_prob, ?)
  WHERE prediction_id = ? AND settled_at IS NULL`;

type MemoryStore = { rows: Map<string, Prediction> };
const memoryKey = "__greenlightLedgerMemory";
function memory(): MemoryStore {
  const g = globalThis as any;
  if (!g[memoryKey]) g[memoryKey] = { rows: new Map<string, Prediction>() };
  return g[memoryKey] as MemoryStore;
}

export function resetMemoryLedger(): void {
  memory().rows.clear();
}

/** The D1 binding when available (Cloudflare Workers and local dev with the binding); null in plain Node/tests where no binding exists. */
export async function resolveLedgerDb(): Promise<D1Like | null> {
  try {
    const mod = await import("@opennextjs/cloudflare");
    const ctx: any = await (mod as any).getCloudflareContext({ async: true });
    const db = ctx?.env?.LEDGER;
    return db && typeof db.prepare === "function" ? (db as D1Like) : null;
  } catch {
    return null;
  }
}

export function newPredictionId(fingerprint: string): string {
  return `pred_${fingerprint.slice(0, 24)}`;
}

export interface LedgerWriteOutcome {
  changed: number;
  requested: number;
  limited: boolean;
}

/**
 * Append predictions. Existing fingerprints are ignored, so re-recording the same
 * board is a no-op and a stored prediction is never overwritten. Rows for matches
 * that have already kicked off are skipped so only prospective calls are stored.
 */
interface SelectionDayStat {
  count: number;
  latest: Pick<Prediction, "verdict" | "rawProb" | "predictedAt"> | null;
}

function selectionDayKey(day: string, p: Pick<NewPrediction, "sport" | "matchId" | "selectionKey" | "line" | "modelVersion" | "ruleVersion">): string {
  return `${day}|${predictionSelectionKey(p)}`;
}

function noteSelectionDay(map: Map<string, SelectionDayStat>, p: Pick<Prediction, "sport" | "matchId" | "selectionKey" | "line" | "modelVersion" | "ruleVersion" | "verdict" | "rawProb" | "predictedAt">): void {
  const key = selectionDayKey(String(p.predictedAt).slice(0, 10), p);
  const cur = map.get(key) ?? { count: 0, latest: null };
  cur.count += 1;
  if (!cur.latest || String(p.predictedAt) >= String(cur.latest.predictedAt)) {
    cur.latest = { verdict: p.verdict, rawProb: p.rawProb, predictedAt: p.predictedAt };
  }
  map.set(key, cur);
}

/**
 * Drop rows that are not a material change (same verdict and under 10 points of
 * probability movement) or would exceed the small per-selection daily cap.
 */
function filterMaterialChanges(
  candidates: Prediction[],
  stats: Map<string, SelectionDayStat>,
): Prediction[] {
  const accepted: Prediction[] = [];
  for (const p of candidates) {
    const day = String(p.predictedAt).slice(0, 10);
    const key = selectionDayKey(day, p);
    const stat = stats.get(key);
    if (stat) {
      if (stat.latest && !isMaterialPredictionChange(stat.latest, p)) continue;
      if (stat.count >= MAX_PREDICTION_ROWS_PER_SELECTION_PER_DAY) continue;
    }
    accepted.push(p);
    noteSelectionDay(stats, p);
  }
  return accepted;
}

export async function recordPredictionsDetailed(db: D1Like | null, rows: NewPrediction[]): Promise<LedgerWriteOutcome> {
  if (!rows.length) return { changed: 0, requested: 0, limited: false };
  const now = new Date().toISOString();
  const full: Prediction[] = rows.map((r) => ({
    ...r,
    predictionId: newPredictionId(r.fingerprint),
    settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
  }));
  if (!db) {
    const store = memory();
    const stats = new Map<string, SelectionDayStat>();
    for (const p of store.rows.values()) noteSelectionDay(stats, p);
    let inserted = 0;
    for (const p of full) {
      if (store.rows.has(p.fingerprint)) continue;
      // A match that has already kicked off cannot be a prospective prediction.
      if (new Date(p.matchDate).getTime() <= new Date(now).getTime()) continue;
      const stat = stats.get(selectionDayKey(String(p.predictedAt).slice(0, 10), p));
      if (stat) {
        if (stat.latest && !isMaterialPredictionChange(stat.latest, p)) continue;
        if (stat.count >= MAX_PREDICTION_ROWS_PER_SELECTION_PER_DAY) continue;
      }
      store.rows.set(p.fingerprint, p);
      noteSelectionDay(stats, p);
      inserted++;
    }
    return { changed: inserted, requested: full.length, limited: false };
  }
  let inserted = 0;
  let limited = false;
  const candidates = full.filter((p) => new Date(p.matchDate).getTime() > new Date(now).getTime());
  // Look up which fingerprints already exist first: a repeated board read must not spend
  // quota writes or an INSERT batch on rows that cannot change.
  const existing = new Set<string>();
  for (let i = 0; i < candidates.length; i += 40) {
    const chunk = candidates.slice(i, i + 40);
    try {
      const res = await db
        .prepare(`SELECT fingerprint FROM predictions WHERE fingerprint IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk.map((p) => p.fingerprint))
        .all();
      for (const r of (res.results ?? []) as any[]) existing.add(String(r.fingerprint));
    } catch {
      // If the lookup fails, fall through to the INSERT OR IGNORE path.
    }
  }
  const fresh = candidates.filter((p) => !existing.has(p.fingerprint));
  if (!fresh.length) return { changed: 0, requested: 0, limited: false };
  // Enforce the material-change rule and per-selection daily cap against stored rows.
  const stats = new Map<string, SelectionDayStat>();
  const days = [...new Set(fresh.map((p) => String(p.predictedAt).slice(0, 10)))].sort();
  const matchIds = [...new Set(fresh.map((p) => String(p.matchId)))];
  if (days.length && matchIds.length) {
    const startIso = `${days[0]}T00:00:00.000Z`;
    const endIso = new Date(new Date(`${days[days.length - 1]}T00:00:00.000Z`).getTime() + 86_400_000).toISOString();
    for (let i = 0; i < matchIds.length; i += 50) {
      const chunk = matchIds.slice(i, i + 50);
      try {
        const res = await db
          .prepare(
            `SELECT sport, match_id, selection_key, line, model_version, rule_version, verdict, raw_prob, predicted_at
               FROM predictions
              WHERE predicted_at >= ? AND predicted_at < ?
                AND match_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(startIso, endIso, ...chunk)
          .all();
        for (const r of (res.results ?? []) as any[]) {
          noteSelectionDay(stats, {
            sport: r.sport, matchId: r.match_id, selectionKey: r.selection_key, line: r.line ?? null,
            modelVersion: r.model_version, ruleVersion: r.rule_version, verdict: r.verdict,
            rawProb: Number(r.raw_prob), predictedAt: r.predicted_at,
          });
        }
      } catch {
        // If the lookup fails, rely on the fingerprint + INSERT OR IGNORE dedupe.
      }
    }
  }
  const future = filterMaterialChanges(fresh, stats);
  if (!future.length) return { changed: 0, requested: 0, limited: false };
  for (let i = 0; i < future.length; i += 40) {
    const chunk = future.slice(i, i + 40);
    const estimated = chunk.length * PREDICTION_WRITE_ESTIMATE;
    const budget = await reserveD1WritesBudget(db, estimated, { live: false });
    if (!budget.allowed) {
      limited = true;
      console.warn(`prediction writes paused by daily D1 budget after ${inserted} of ${future.length} rows`);
      break;
    }
    const stmts = chunk.map((p) => db.prepare(INSERT_SQL).bind(...rowValues(p)));
    const results = await db.batch(stmts);
    const changed = results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
    inserted += changed;
    await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenSum(results), live: false });
  }
  return { changed: inserted, requested: future.length, limited };
}

export async function recordPredictions(db: D1Like | null, rows: NewPrediction[]): Promise<number> {
  return (await recordPredictionsDetailed(db, rows)).changed;
}

function fromDbRow(r: any): Prediction {
  return {
    predictionId: r.prediction_id,
    fingerprint: r.fingerprint,
    predictedAt: r.predicted_at,
    sport: r.sport,
    league: r.league,
    matchId: r.match_id,
    matchDate: r.match_date,
    homeTeam: r.home_team,
    awayTeam: r.away_team,
    marketGroup: r.market_group,
    selectionKey: r.selection_key,
    selectionLabel: r.selection_label,
    line: r.line ?? null,
    playerId: r.player_id ?? null,
    stat: r.stat ?? null,
    side: r.side ?? null,
    verdict: r.verdict,
    rawProb: r.raw_prob,
    calibratedProb: r.calibrated_prob ?? null,
    modelVersion: r.model_version,
    ruleVersion: r.rule_version,
    ratingsThrough: r.ratings_through ?? null,
    dataGeneratedAt: r.data_generated_at ?? null,
    boardFetchedAt: r.board_fetched_at ?? null,
    oddsDecimal: r.odds_decimal ?? null,
    oddsImplied: r.odds_implied ?? null,
    oddsAmerican: r.odds_american ?? null,
    oddsProvider: r.odds_provider ?? null,
    closingOddsDecimal: r.closing_odds_decimal ?? null,
    closingOddsImplied: r.closing_odds_implied ?? null,
    marketNoVigProb: r.market_no_vig_prob ?? null,
    closingMarketNoVigProb: r.closing_market_no_vig_prob ?? null,
    settledAt: r.settled_at ?? null,
    outcome: r.outcome ?? null,
    actualValue: r.actual_value ?? null,
    settlementDetail: r.settlement_detail ?? null,
    settlementSource: r.settlement_source ?? null,
    invalidReason: invalidReasonFor({
      sport: r.sport,
      marketGroup: r.market_group,
      selectionKey: r.selection_key,
      predictedAt: r.predicted_at,
      invalidReason: r.invalid_reason ?? null,
    }),
  };
}

export async function listPredictions(db: D1Like | null, limit = 2000): Promise<Prediction[]> {
  if (!db) {
    return [...memory().rows.values()].sort((a, b) => b.predictedAt.localeCompare(a.predictedAt)).slice(0, limit);
  }
  const res = await db.prepare(`SELECT * FROM predictions ORDER BY predicted_at DESC LIMIT ?`).bind(limit).all();
  return (res.results ?? []).map(fromDbRow);
}

export async function pendingPredictions(db: D1Like | null, beforeIso: string, limit = 250): Promise<Prediction[]> {
  if (!db) {
    return [...memory().rows.values()]
      .filter((p) => p.settledAt === null && p.matchDate < beforeIso)
      .sort((a, b) => a.matchDate.localeCompare(b.matchDate))
      .slice(0, limit);
  }
  const res = await db.prepare(`SELECT * FROM predictions WHERE settled_at IS NULL AND match_date < ? ORDER BY match_date ASC LIMIT ?`)
    .bind(beforeIso, limit).all();
  return (res.results ?? []).map(fromDbRow);
}

export interface PendingMatchKey {
  sport: string;
  league: string;
  matchId: string;
  matchDate: string;
}

const matchKey = (p: { sport: string; league: string; matchId: string }) => `${p.sport}:${p.league}:${p.matchId}`;

/** Pending matches (one row per match) oldest first, so a busy slate is never starved by one game's prop rows. */
export async function pendingMatchKeys(db: D1Like | null, beforeIso: string, limit = 25): Promise<PendingMatchKey[]> {
  if (!db) {
    const seen = new Map<string, PendingMatchKey>();
    for (const p of memory().rows.values()) {
      if (p.settledAt !== null || p.matchDate >= beforeIso) continue;
      const k = matchKey(p);
      const cur = seen.get(k);
      if (!cur || p.matchDate < cur.matchDate) seen.set(k, { sport: p.sport, league: p.league, matchId: p.matchId, matchDate: p.matchDate });
    }
    return [...seen.values()].sort((a, b) => a.matchDate.localeCompare(b.matchDate)).slice(0, limit);
  }
  const res = await db.prepare(
    `SELECT sport, league, match_id AS matchId, MIN(match_date) AS matchDate FROM predictions
     WHERE settled_at IS NULL AND match_date < ? GROUP BY sport, league, match_id ORDER BY matchDate ASC LIMIT ?`,
  ).bind(beforeIso, limit).all();
  return ((res.results ?? []) as any[]).map((r) => ({
    sport: String(r.sport), league: String(r.league), matchId: String(r.matchId), matchDate: String(r.matchDate),
  }));
}

/** All unsettled prediction rows belonging to the given pending matches. */
export async function pendingPredictionsForMatches(db: D1Like | null, keys: PendingMatchKey[], beforeIso: string): Promise<Prediction[]> {
  if (!keys.length) return [];
  const wanted = new Set(keys.map(matchKey));
  if (!db) {
    return [...memory().rows.values()]
      .filter((p) => p.settledAt === null && p.matchDate < beforeIso && wanted.has(matchKey(p)))
      .sort((a, b) => a.matchDate.localeCompare(b.matchDate));
  }
  const ids = [...new Set(keys.map((k) => k.matchId))];
  const marks = ids.map(() => "?").join(", ");
  const res = await db.prepare(
    `SELECT * FROM predictions WHERE settled_at IS NULL AND match_date < ? AND match_id IN (${marks}) ORDER BY match_date ASC`,
  ).bind(beforeIso, ...ids).all();
  return (res.results ?? []).map(fromDbRow).filter((p) => wanted.has(matchKey(p)));
}

/** Close out stale unsettled rows whose result can never be found, so they stop blocking the queue. */
export async function expireStalePredictionsDetailed(
  db: D1Like | null,
  beforeIso: string,
  nowIso: string,
  opts: { catchUp?: boolean } = {},
): Promise<LedgerWriteOutcome> {
  if (!db) {
    const store = memory();
    let n = 0;
    for (const [fp, p] of store.rows) {
      if (p.settledAt !== null || p.matchDate >= beforeIso) continue;
      store.rows.set(fp, {
        ...p, settledAt: nowIso, outcome: null, actualValue: null,
        settlementDetail: "expired: no result found within 3 days", settlementSource: "expired",
      });
      n++;
    }
    return { changed: n, requested: n, limited: false };
  }
  const stale = await countPendingPredictions(db, beforeIso);
  if (stale <= 0) return { changed: 0, requested: 0, limited: false };
  let targets = stale;
  let estimated = targets * PREDICTION_WRITE_ESTIMATE;
  let budget = await reserveD1WritesBudget(db, estimated, { live: false, reserve: true });
  if (!budget.allowed) {
    const room = budget.available;
    if (room <= 0) {
      console.warn(`stale prediction expiry paused by daily D1 budget with ${stale} rows waiting`);
      return { changed: 0, requested: stale, limited: true };
    }
    targets = Math.min(stale, Math.max(1, Math.floor(room / PREDICTION_WRITE_ESTIMATE)));
    estimated = targets * PREDICTION_WRITE_ESTIMATE;
    budget = await reserveD1WritesBudget(db, estimated, { live: false, reserve: true });
    if (!budget.allowed) {
      console.warn(`stale prediction expiry paused by daily D1 budget with ${stale} rows waiting`);
      return { changed: 0, requested: stale, limited: true };
    }
  }
  const res = await db.prepare(
    `UPDATE predictions SET settled_at = ?, outcome = NULL, actual_value = NULL, settlement_detail = ?, settlement_source = 'expired'
     WHERE prediction_id IN (
       SELECT prediction_id FROM predictions WHERE settled_at IS NULL AND match_date < ?
       ORDER BY match_date, prediction_id LIMIT ?
     )`,
  ).bind(nowIso, "expired: no result found within 3 days", beforeIso, targets).run();
  const changed = res?.meta?.changes ?? 0;
  await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenOf(res), live: false, reserve: true });
  const limited = targets < stale;
  if (limited) console.warn(`stale prediction expiry paused by daily D1 budget after ${changed} of ${stale} rows`);
  return { changed, requested: stale, limited };
}

export async function expireStalePredictions(db: D1Like | null, beforeIso: string, nowIso: string): Promise<number> {
  return (await expireStalePredictionsDetailed(db, beforeIso, nowIso)).changed;
}

export interface LedgerTotals {
  total: number;
  settled: number;
  pushes: number;
  pending: number;
}

const TOTALS_CACHE_KEY = "__greenlightLedgerTotalsCache";
const TOTALS_CACHE_TTL_MS = 60_000;

/** Exact row totals for the ledger, independent of the row sample returned to APIs. */
export async function countLedgerTotals(db: D1Like | null): Promise<LedgerTotals> {
  if (!db) {
    const rows = [...memory().rows.values()];
    const pending = rows.filter((r) => r.outcome === null || r.outcome === undefined).length;
    const pushes = rows.filter((r) => r.outcome !== null && r.outcome !== undefined && Math.abs(r.outcome - 0.5) < 1e-9).length;
    return { total: rows.length, settled: rows.length - pending - pushes, pushes, pending };
  }
  const now = Date.now();
  const cached = (globalThis as any)[TOTALS_CACHE_KEY] as { at: number; totals: LedgerTotals } | undefined;
  if (cached && now - cached.at < TOTALS_CACHE_TTL_MS) return cached.totals;
  const row = await db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN outcome IS NULL THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN outcome IS NOT NULL AND ABS(outcome - 0.5) < 0.000001 THEN 1 ELSE 0 END) AS pushes
       FROM predictions`,
  ).first<any>();
  const total = Number(row?.total ?? 0);
  const pending = Number(row?.pending ?? 0);
  const pushes = Number(row?.pushes ?? 0);
  const totals = { total, settled: Math.max(0, total - pending - pushes), pushes, pending };
  (globalThis as any)[TOTALS_CACHE_KEY] = { at: now, totals };
  return totals;
}

export async function countPendingPredictions(db: D1Like | null, beforeIso: string): Promise<number> {
  if (!db) {
    let n = 0;
    for (const p of memory().rows.values()) if (p.settledAt === null && p.matchDate < beforeIso) n++;
    return n;
  }
  const res = await db.prepare(`SELECT COUNT(*) AS n FROM predictions WHERE settled_at IS NULL AND match_date < ?`).bind(beforeIso).first<any>();
  return Number(res?.n ?? 0);
}

export async function markSettledDetailed(
  db: D1Like | null,
  updated: Prediction[],
  opts: { catchUp?: boolean } = {},
): Promise<LedgerWriteOutcome> {
  if (!updated.length) return { changed: 0, requested: 0, limited: false };
  if (!db) {
    const store = memory();
    let n = 0;
    for (const p of updated) {
      const cur = store.rows.get(p.fingerprint);
      if (!cur || cur.settledAt) continue;
      store.rows.set(p.fingerprint, {
        ...p,
        closingOddsDecimal: cur.closingOddsDecimal ?? p.closingOddsDecimal ?? null,
        closingOddsImplied: cur.closingOddsImplied ?? p.closingOddsImplied ?? null,
        closingMarketNoVigProb: cur.closingMarketNoVigProb ?? p.closingMarketNoVigProb ?? null,
      });
      n++;
    }
    return { changed: n, requested: updated.length, limited: false };
  }
  let n = 0;
  let limited = false;
  for (let i = 0; i < updated.length; i += 100) {
    const chunk = updated.slice(i, i + 100);
    const estimated = chunk.length * PREDICTION_WRITE_ESTIMATE;
    const budget = await reserveD1WritesBudget(db, estimated, { live: false, reserve: true });
    if (!budget.allowed) {
      limited = true;
      console.warn(`settlement writes paused by daily D1 budget after ${n} of ${updated.length} rows`);
      break;
    }
    const stmts = chunk.map((p) => db.prepare(UPDATE_SQL).bind(
      p.settledAt, p.outcome, p.actualValue, p.settlementDetail, p.settlementSource,
      p.closingOddsDecimal ?? null, p.closingOddsImplied ?? null, p.closingMarketNoVigProb ?? null, p.predictionId,
    ));
    const results = await db.batch(stmts);
    const changed = results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
    n += changed;
    await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenSum(results), live: false, reserve: true });
  }
  return { changed: n, requested: updated.length, limited };
}

export async function markSettled(db: D1Like | null, updated: Prediction[]): Promise<number> {
  return (await markSettledDetailed(db, updated)).changed;
}
