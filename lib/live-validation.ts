import type { D1Like } from "./ledger-store";
import { LIVE_PREDICTION_WRITE_ESTIMATE, reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf } from "./d1-budget";
import { mlbResult, tennisResult } from "./ledger-settle";
import type { LiveBoard } from "./live";

/** First in-play snapshot logged for an MLB or tennis game, settled against the final result. */
export interface LiveSnapshot {
  sport: "mlb" | "tennis";
  matchId: string;
  gameDate: string;
  homeTeam: string;
  awayTeam: string;
  clock: string;
  homeProb: number;
  awayProb: number;
  preHomeProb: number;
  homeScore: number;
  awayScore: number;
  firstSeenAt: string;
}

export interface LiveValidationSummary {
  n: number;
  hits: number;
  hitRate: number | null;
  meanProb: number | null;
  brier: number | null;
  pending: number;
}

const recorded = new Set<string>();

export function resetLiveValidationMemory(): void {
  recorded.clear();
}

export function liveSnapshotFingerprint(s: Pick<LiveSnapshot, "sport" | "matchId" | "gameDate">): string {
  return `${s.sport}:${s.matchId}:${s.gameDate}`;
}

/** Extract first-snapshot entries from a live board. Tennis ids carry the tour prefix; settlement needs the ESPN competition id. */
export function snapshotsFromBoard(board: Pick<LiveBoard, "mlb" | "tennis">, now = new Date()): LiveSnapshot[] {
  const firstSeenAt = now.toISOString();
  const out: LiveSnapshot[] = [];
  for (const g of board.mlb ?? []) {
    out.push({
      sport: "mlb",
      matchId: g.id,
      gameDate: g.kickoff.slice(0, 10),
      homeTeam: g.home.name,
      awayTeam: g.away.name,
      clock: g.clock,
      homeProb: g.homeProb,
      awayProb: g.awayProb,
      preHomeProb: g.preHome,
      homeScore: g.home.score,
      awayScore: g.away.score,
      firstSeenAt,
    });
  }
  for (const m of board.tennis ?? []) {
    const parts = m.id.split(":");
    const espnId = parts.length >= 3 ? parts.slice(2).join(":") : m.id;
    out.push({
      sport: "tennis",
      matchId: espnId,
      gameDate: m.kickoff.slice(0, 10),
      homeTeam: m.home.name,
      awayTeam: m.away.name,
      clock: m.clock,
      homeProb: m.homeProb,
      awayProb: m.awayProb,
      preHomeProb: m.preHome,
      homeScore: m.home.score,
      awayScore: m.away.score,
      firstSeenAt,
    });
  }
  return out;
}

/** Store the first in-play snapshot for each match once; later polls for the same match are skipped. */
export async function recordLivePredictions(entries: LiveSnapshot[], db: D1Like | null): Promise<number> {
  if (!db) return 0;
  const sql = `INSERT OR IGNORE INTO live_predictions
    (fingerprint, sport, match_id, game_date, home_team, away_team, first_seen_at, clock, home_prob, away_prob, pre_home_prob, home_score, away_score)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  let inserted = 0;
  const fresh = entries.filter((e) => !recorded.has(liveSnapshotFingerprint(e)));
  if (!fresh.length) return 0;
  const estimated = fresh.length * LIVE_PREDICTION_WRITE_ESTIMATE;
  const budget = await reserveD1WritesBudget(db, estimated, { live: true });
  if (!budget.allowed) return 0;
  let actual = 0;
  for (const e of fresh) {
    const fp = liveSnapshotFingerprint(e);
    try {
      const res = await db
        .prepare(sql)
        .bind(fp, e.sport, e.matchId, e.gameDate, e.homeTeam, e.awayTeam, e.firstSeenAt, e.clock, e.homeProb, e.awayProb, e.preHomeProb, e.homeScore, e.awayScore)
        .run();
      if (res?.success !== false) {
        actual += rowsWrittenOf(res, 1);
        recorded.add(fp);
        inserted += 1;
      }
    } catch {
      // A missing table or transient D1 error must not break the live page.
    }
  }
  await reconcileD1WritesBudget(db, { reserved: estimated, actual, live: true });
  return inserted;
}

export interface LiveSettleReport {
  checked: number;
  settled: number;
  remaining: number;
}

interface LiveRow {
  fingerprint: string;
  sport: string;
  match_id: string;
  game_date: string;
  home_prob: number;
  away_prob: number;
  first_seen_at: string;
}

/** Grade logged live snapshots once their game is final (via the same result helpers as the prediction ledger). */
export async function settleLivePredictions(db: D1Like | null, now = new Date()): Promise<LiveSettleReport> {
  if (!db) return { checked: 0, settled: 0, remaining: 0 };
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - 90 * 60 * 1000).toISOString();
  const staleCutoff = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
  try {
    // Close out snapshots whose result never appeared so they stop blocking the queue.
    await db
      .prepare(`UPDATE live_predictions SET settled_at = ?, settlement_detail = 'expired' WHERE settled_at IS NULL AND first_seen_at < ?`)
      .bind(nowIso, staleCutoff)
      .run();
    const pendingResult = await db
      .prepare(`SELECT fingerprint, sport, match_id, game_date, home_prob, away_prob, first_seen_at FROM live_predictions WHERE settled_at IS NULL AND first_seen_at <= ? ORDER BY first_seen_at ASC LIMIT 25`)
      .bind(cutoff)
      .all<LiveRow>();
    const rows = pendingResult?.results ?? [];
    if (!rows.length) {
      const rem = await db.prepare(`SELECT COUNT(*) AS n FROM live_predictions WHERE settled_at IS NULL`).first<{ n: number }>();
      return { checked: 0, settled: 0, remaining: Number(rem?.n ?? 0) };
    }
    const cache = new Map<string, any>();
    let settled = 0;
    for (const row of rows) {
      const res = row.sport === "mlb" ? await mlbResult(row.match_id, row.game_date, cache) : await tennisResult(row.match_id, row.game_date, cache);
      if (!res) continue;
      if (res.homeScore === res.awayScore) continue;
      const outcome = res.homeScore > res.awayScore ? 1 : 0;
      const detail = `${res.homeScore}-${res.awayScore}`;
      await db
        .prepare(`UPDATE live_predictions SET settled_at = ?, outcome = ?, home_won = ?, settlement_detail = ? WHERE fingerprint = ? AND settled_at IS NULL`)
        .bind(nowIso, outcome, outcome, detail, row.fingerprint)
        .run();
      settled += 1;
    }
    const rem = await db.prepare(`SELECT COUNT(*) AS n FROM live_predictions WHERE settled_at IS NULL`).first<{ n: number }>();
    return { checked: rows.length, settled, remaining: Number(rem?.n ?? 0) };
  } catch {
    return { checked: 0, settled: 0, remaining: 0 };
  }
}

/** Accuracy of the logged first in-play snapshots: home-win probability vs actual result. */
export async function liveValidationSummary(db: D1Like | null): Promise<LiveValidationSummary | null> {
  if (!db) return null;
  try {
    const settled = await db
      .prepare(`SELECT home_prob, outcome FROM live_predictions WHERE settled_at IS NOT NULL AND outcome IS NOT NULL`)
      .all<{ home_prob: number; outcome: number }>();
    const pending = await db.prepare(`SELECT COUNT(*) AS n FROM live_predictions WHERE settled_at IS NULL`).first<{ n: number }>();
    const rows = settled?.results ?? [];
    if (!rows.length) return { n: 0, hits: 0, hitRate: null, meanProb: null, brier: null, pending: Number(pending?.n ?? 0) };
    let hits = 0;
    let sumP = 0;
    let brier = 0;
    for (const r of rows) {
      const p = Math.min(1 - 1e-6, Math.max(1e-6, Number(r.home_prob)));
      const y = Number(r.outcome) ? 1 : 0;
      hits += y;
      sumP += p;
      brier += (p - y) ** 2;
    }
    const n = rows.length;
    return { n, hits, hitRate: hits / n, meanProb: sumP / n, brier: brier / n, pending: Number(pending?.n ?? 0) };
  } catch {
    return null;
  }
}
