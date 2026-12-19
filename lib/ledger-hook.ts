import { basketballData, footballData } from "./data";
import { basketballLedgerRows, footballLedgerRows, type NewPrediction } from "./ledger";
import { settleDuePredictions } from "./ledger-settle";
import { recordPredictions, resolveLedgerDb } from "./ledger-store";

export interface LedgerWriteResult {
  storage: "d1" | "memory";
  recorded: number;
  settled: number;
  rows: number;
}

export async function recordFootballBoard(board: Parameters<typeof footballLedgerRows>[0]): Promise<LedgerWriteResult> {
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await footballLedgerRows(board, footballData()?.generatedAt ?? null);
  const recorded = await recordPredictions(db, rows);
  const settle = await settleDuePredictions(db);
  return { storage: db ? "d1" : "memory", recorded, settled: settle.settled, rows: rows.length };
}

export async function recordBasketballBoard(board: Parameters<typeof basketballLedgerRows>[0]): Promise<LedgerWriteResult> {
  const db = await resolveLedgerDb();
  const rows: NewPrediction[] = await basketballLedgerRows(board, basketballData()?.generatedAt ?? null);
  const recorded = await recordPredictions(db, rows);
  const settle = await settleDuePredictions(db);
  return { storage: db ? "d1" : "memory", recorded, settled: settle.settled, rows: rows.length };
}
