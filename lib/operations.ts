import type { D1Like } from "./ledger-store";
import { allocateDailyBudget } from "./daily-budget";
import { budgetMigrationState, d1WriteBudgetPolicy } from "./d1-budget";
import { DAILY_REQUEST_GUARD } from "./propline";

export interface OperationsBudget {
  day: string;
  proplineUsed: number;
  proplineLimit: number;
  d1Used: number;
  d1Limit: number;
}

export interface OperationsGithub {
  repo: string;
  visibility: "public" | "private" | "unknown";
  lastCommitAt: string | null;
  daysSinceCommit: number | null;
  actionsUrl: string;
  billingUrl: string;
}

export interface OperationsSnapshot {
  generatedAt: string;
  migrationReady: boolean;
  budget: OperationsBudget | null;
  github: OperationsGithub;
}

const DEFAULT_REPO = "peelwan010/greenlight-sports";

export function githubRepo(): string {
  return process.env.GITHUB_REPO?.trim() || DEFAULT_REPO;
}

export function githubLinks(repo: string): { actionsUrl: string; billingUrl: string } {
  return {
    actionsUrl: `https://github.com/${repo}/actions`,
    billingUrl: "https://github.com/settings/billing",
  };
}

export async function readOperationsBudget(db: D1Like | null, nowMs: number): Promise<{ migrationReady: boolean; budget: OperationsBudget | null }> {
  const migration = await budgetMigrationState(db);
  if (!db || migration !== "ready") return { migrationReady: false, budget: null };
  const day = new Date(nowMs).toISOString().slice(0, 10);
  try {
    const rows = (await db.prepare("SELECT provider, used, regular_used, live_used FROM provider_quota WHERE day = ?").bind(day).all()).results ?? [];
    const byProvider = new Map(rows.map((row) => [String((row as { provider?: unknown }).provider ?? ""), row as Record<string, unknown>]));
    const total = (provider: string) => {
      const row = byProvider.get(provider);
      if (!row) return 0;
      return Math.max(0, Number(row.used ?? 0), Number(row.regular_used ?? 0) + Number(row.live_used ?? 0));
    };
    const d1Limit = allocateDailyBudget(d1WriteBudgetPolicy().planLimit, d1WriteBudgetPolicy().regularShare, d1WriteBudgetPolicy().utilization).total;
    return {
      migrationReady: true,
      budget: { day, proplineUsed: total("propline"), proplineLimit: DAILY_REQUEST_GUARD, d1Used: total("d1_writes"), d1Limit },
    };
  } catch {
    return { migrationReady: false, budget: null };
  }
}

export async function readGithubOperations(
  nowMs: number,
  fetcher: typeof fetch = fetch,
  repo: string = githubRepo(),
): Promise<OperationsGithub> {
  const links = githubLinks(repo);
  const base: OperationsGithub = { repo, visibility: "unknown", lastCommitAt: null, daysSinceCommit: null, ...links };
  try {
    const token = process.env.GITHUB_TOKEN?.trim();
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "greenlight-sports-runbook" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetcher(`https://api.github.com/repos/${repo}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return base;
    const data = (await res.json()) as { private?: unknown, pushed_at?: unknown };
    const pushedAt = typeof data.pushed_at === "string" && Number.isFinite(Date.parse(data.pushed_at)) ? data.pushed_at : null;
    const days = pushedAt ? Math.max(0, Math.floor((nowMs - Date.parse(pushedAt)) / 86_400_000)) : null;
    return {
      ...base,
      visibility: data.private === false ? "public" : data.private === true ? "private" : "unknown",
      lastCommitAt: pushedAt,
      daysSinceCommit: days,
    };
  } catch {
    return base;
  }
}

export async function buildOperationsSnapshot(
  db: D1Like | null,
  nowMs: number = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<OperationsSnapshot> {
  const [budget, github] = await Promise.all([readOperationsBudget(db, nowMs), readGithubOperations(nowMs, fetcher)]);
  return { generatedAt: new Date(nowMs).toISOString(), ...budget, github };
}
