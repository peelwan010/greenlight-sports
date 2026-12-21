import type { NewPrediction, Prediction } from "./ledger";

export interface D1Result<T = any> {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number };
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
  "settled_at", "outcome", "actual_value", "settlement_detail", "settlement_source",
] as const;

const INSERT_SQL = `INSERT OR IGNORE INTO predictions (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`;

function rowValues(p: Prediction): any[] {
  return ([
    p.predictionId, p.fingerprint, p.predictedAt, p.sport, p.league, p.matchId, p.matchDate, p.homeTeam, p.awayTeam,
    p.marketGroup, p.selectionKey, p.selectionLabel, p.line, p.playerId, p.stat, p.side, p.verdict, p.rawProb,
    p.calibratedProb, p.modelVersion, p.ruleVersion, p.ratingsThrough, p.dataGeneratedAt, p.boardFetchedAt,
    p.oddsDecimal, p.oddsImplied, p.oddsAmerican, p.oddsProvider, p.closingOddsDecimal ?? null, p.closingOddsImplied ?? null,
    p.settledAt, p.outcome, p.actualValue, p.settlementDetail, p.settlementSource,
  ] as any[]).map((v) => (v === undefined ? null : v));
}

const UPDATE_SQL = `UPDATE predictions SET settled_at = ?, outcome = ?, actual_value = ?, settlement_detail = ?, settlement_source = ?,
  closing_odds_decimal = COALESCE(closing_odds_decimal, ?), closing_odds_implied = COALESCE(closing_odds_implied, ?)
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

/**
 * Append predictions. Existing fingerprints are ignored, so re-recording the same
 * board is a no-op and a stored prediction is never overwritten. Rows for matches
 * that have already kicked off are skipped so only prospective calls are stored.
 * Returns the number of newly inserted rows.
 */
export async function recordPredictions(db: D1Like | null, rows: NewPrediction[]): Promise<number> {
  if (!rows.length) return 0;
  const now = new Date().toISOString();
  const full: Prediction[] = rows.map((r) => ({
    ...r,
    predictionId: newPredictionId(r.fingerprint),
    settledAt: null, outcome: null, actualValue: null, settlementDetail: null, settlementSource: null,
  }));
  if (!db) {
    const store = memory();
    let inserted = 0;
    for (const p of full) {
      if (store.rows.has(p.fingerprint)) continue;
      // A match that has already kicked off cannot be a prospective prediction.
      if (new Date(p.matchDate).getTime() <= new Date(now).getTime()) continue;
      store.rows.set(p.fingerprint, p);
      inserted++;
    }
    return inserted;
  }
  let inserted = 0;
  for (let i = 0; i < full.length; i += 40) {
    const chunk = full.slice(i, i + 40).filter((p) => new Date(p.matchDate).getTime() > new Date(now).getTime());
    if (!chunk.length) continue;
    const stmts = chunk.map((p) => db.prepare(INSERT_SQL).bind(...rowValues(p)));
    const results = await db.batch(stmts);
    inserted += results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
  }
  return inserted;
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
    settledAt: r.settled_at ?? null,
    outcome: r.outcome ?? null,
    actualValue: r.actual_value ?? null,
    settlementDetail: r.settlement_detail ?? null,
    settlementSource: r.settlement_source ?? null,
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

export async function markSettled(db: D1Like | null, updated: Prediction[]): Promise<number> {
  if (!updated.length) return 0;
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
      });
      n++;
    }
    return n;
  }
  let n = 0;
  for (let i = 0; i < updated.length; i += 40) {
    const chunk = updated.slice(i, i + 40);
    const stmts = chunk.map((p) => db.prepare(UPDATE_SQL).bind(
      p.settledAt, p.outcome, p.actualValue, p.settlementDetail, p.settlementSource,
      p.closingOddsDecimal ?? null, p.closingOddsImplied ?? null, p.predictionId,
    ));
    const results = await db.batch(stmts);
    n += results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
  }
  return n;
}
