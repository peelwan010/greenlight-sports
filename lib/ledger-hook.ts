import { basketballData, footballData } from "./data";
import { basketballLedgerRows, footballLedgerRows, sportsBoardLedgerRows, type NewPrediction } from "./ledger";
import { recordPredictions, resolveLedgerDb } from "./ledger-store";
import { isSportEnabled } from "./sport-settings";
import type { SportsBoard } from "./sports/types";

export interface LedgerWriteResult {
  storage: "d1" | "memory";
  recorded: number;
  settled: number;
  rows: number;
}

// Recording runs inside the board response path, which has a very small CPU budget
// on Cloudflare Workers. Settlement grading is heavier and runs from the scheduled
// ledger refresh (POST /api/ledger) instead, so it is not done here.
export async function recordFootballBoard(board: Parameters<typeof footballLedgerRows>[0]): Promise<LedgerWriteResult> {
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await footballLedgerRows(board, footballData()?.generatedAt ?? null);
  const recorded = await recordPredictions(db, rows);
  return { storage: db ? "d1" : "memory", recorded, settled: 0, rows: rows.length };
}

export async function recordBasketballBoard(board: Parameters<typeof basketballLedgerRows>[0]): Promise<LedgerWriteResult> {
  if (!(await isSportEnabled("nba"))) return { storage: "memory", recorded: 0, settled: 0, rows: 0 };
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await basketballLedgerRows(board, basketballData()?.generatedAt ?? null);
  const recorded = await recordPredictions(db, rows);
  return { storage: db ? "d1" : "memory", recorded, settled: 0, rows: rows.length };
}

export async function recordSportsBoard(board: SportsBoard): Promise<LedgerWriteResult> {
  if (!(await isSportEnabled(board.sport)) || board.disabled) return { storage: "memory", recorded: 0, settled: 0, rows: 0 };
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await sportsBoardLedgerRows(board, board.generatedAt);
  const recorded = await recordPredictions(db, rows);
  return { storage: db ? "d1" : "memory", recorded, settled: 0, rows: rows.length };
}
