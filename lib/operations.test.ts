import { describe, expect, it, vi } from "vitest";
import type { D1Like } from "./ledger-store";
import { githubLinks, readGithubOperations, readOperationsBudget } from "./operations";

const NOW = Date.parse("2026-12-24T13:00:00Z");

describe("operations snapshot", () => {
  it("reads public repo visibility and commit age without a token", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ private: false, pushed_at: "2026-12-22T13:00:00Z" }),
    }) as unknown as typeof fetch;
    const result = await readGithubOperations(NOW, fetcher, "owner/repo");
    expect(result).toMatchObject({ visibility: "public", daysSinceCommit: 2 });
    expect(result.actionsUrl).toBe(githubLinks("owner/repo").actionsUrl);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reports unknown when GitHub cannot be reached", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetch;
    const result = await readGithubOperations(NOW, fetcher, "owner/repo");
    expect(result).toMatchObject({ visibility: "unknown", lastCommitAt: null, daysSinceCommit: null });
  });

  it("returns migrationReady false when the budget columns are missing", async () => {
    const db = {
      prepare: (sql: string) => ({
        all: async () => (sql.includes("PRAGMA") ? { results: [{ name: "used" }] } : { results: [] }),
        bind: () => ({ all: async () => ({ results: [] }) }),
      }),
    } as unknown as D1Like;
    expect(await readOperationsBudget(db, NOW)).toEqual({ migrationReady: false, budget: null });
  });

  it("reads daily bucket usage when the migration is present", async () => {
    const db = {
      prepare: (sql: string) => ({
        all: async () => {
          if (sql.includes("PRAGMA")) return { results: [{ name: "regular_used" }, { name: "live_used" }, { name: "live_until" }] };
          return {
            results: [
              { provider: "propline", used: 20, regular_used: 5, live_used: 15 },
              { provider: "d1_writes", used: 1000, regular_used: 400, live_used: 600 },
            ],
          };
        },
        bind: () => ({
          all: async () => ({ results: [{ provider: "propline", used: 20, regular_used: 5, live_used: 15 }, { provider: "d1_writes", used: 1000, regular_used: 400, live_used: 600 }] }),
          first: async () => (sql.includes("MAX(live_used)") ? { peak: 20_000 } : { provider: "propline", used: 20, regular_used: 5, live_used: 15 }),
        }),
      }),
    } as unknown as D1Like;
    const result = await readOperationsBudget(db, NOW);
    expect(result.migrationReady).toBe(true);
    expect(result.budget).toMatchObject({ day: "2026-12-24", proplineUsed: 20, d1Used: 1000 });
    expect(result.budget?.proplineLimit).toBe(900);
    expect(result.budget?.d1RegularLimit).toBe(27_000);
    expect(result.budget?.d1NewWritesPaused).toBe(false);
  });

  it("flags paused D1 writes when the regular bucket is full before the live release", async () => {
    const rows = [
      { provider: "propline", used: 20, regular_used: 5, live_used: 15 },
      { provider: "d1_writes", used: 27_000, regular_used: 27_000, live_used: 0 },
    ];
    const db = {
      prepare: (sql: string) => ({
        all: async () => (sql.includes("PRAGMA") ? { results: [{ name: "regular_used" }, { name: "live_used" }, { name: "live_until" }] } : { results: rows }),
        bind: () => ({
          all: async () => ({ results: rows }),
          first: async () => (sql.includes("MAX(live_used)") ? { peak: 20_000 } : rows[0]),
        }),
      }),
    } as unknown as D1Like;
    const result = await readOperationsBudget(db, NOW);
    expect(result.budget?.d1NewWritesPaused).toBe(true);
    expect(result.budget?.d1BacklogPaused).toBe(true);
  });
});
