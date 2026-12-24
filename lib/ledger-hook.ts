import { basketballData, footballData } from "./data";
import { basketballLedgerRows, footballLedgerRows, sportsBoardLedgerRows, type NewPrediction } from "./ledger";
import { recordPredictionsDetailed, resolveLedgerDb } from "./ledger-store";
import { isSportEnabled } from "./sport-settings";
import type { SportsBoard } from "./sports/types";

export interface LedgerWriteResult {
  storage: "d1" | "memory";
  recorded: number;
  settled: number;
  rows: number;
  budgetLimited: boolean;
}

// Recording runs inside the board response path, which has a very small CPU budget
// on Cloudflare Workers. Settlement grading is heavier and runs from the scheduled
// ledger refresh (POST /api/ledger) instead, so it is not done here.
export async function recordFootballBoard(board: Parameters<typeof footballLedgerRows>[0]): Promise<LedgerWriteResult> {
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await footballLedgerRows(board, footballData()?.generatedAt ?? null);
  const outcome = await recordPredictionsDetailed(db, rows);
  return { storage: db ? "d1" : "memory", recorded: outcome.changed, settled: 0, rows: rows.length, budgetLimited: outcome.limited };
}

export async function recordBasketballBoard(board: Parameters<typeof basketballLedgerRows>[0]): Promise<LedgerWriteResult> {
  if (!(await isSportEnabled("nba"))) return { storage: "memory", recorded: 0, settled: 0, rows: 0, budgetLimited: false };
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await basketballLedgerRows(board, basketballData()?.generatedAt ?? null);
  const outcome = await recordPredictionsDetailed(db, rows);
  return { storage: db ? "d1" : "memory", recorded: outcome.changed, settled: 0, rows: rows.length, budgetLimited: outcome.limited };
}

export async function recordSportsBoard(board: SportsBoard): Promise<LedgerWriteResult> {
  if (!(await isSportEnabled(board.sport)) || board.disabled) return { storage: "memory", recorded: 0, settled: 0, rows: 0, budgetLimited: false };
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await sportsBoardLedgerRows(board, board.generatedAt);
  const outcome = await recordPredictionsDetailed(db, rows);
  return { storage: db ? "d1" : "memory", recorded: outcome.changed, settled: 0, rows: rows.length, budgetLimited: outcome.limited };
}
