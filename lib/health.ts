import { resolveLedgerDb, type D1Like } from "./ledger-store";

export interface HealthBody {
  ok: boolean;
  status: "ok" | "degraded";
  storage: "d1" | "memory";
  checkedAt: string;
  error?: string;
}

export async function readHealth(
  now = new Date(),
  resolveDb: () => Promise<D1Like | null> = resolveLedgerDb,
): Promise<{ status: number; body: HealthBody }> {
  const checkedAt = now.toISOString();
  try {
    const db = await resolveDb();
    if (db) await db.prepare("SELECT 1 AS ok").first();
    return { status: 200, body: { ok: true, status: "ok", storage: db ? "d1" : "memory", checkedAt } };
  } catch {
    return {
      status: 503,
      body: { ok: false, status: "degraded", storage: "d1", error: "database_unavailable", checkedAt },
    };
  }
}
