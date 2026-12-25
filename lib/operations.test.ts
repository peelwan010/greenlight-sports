import { describe, expect, it, vi } from "vitest";
import type { D1Like } from "./ledger-store";
import { readHealth } from "./health";
import { securityHeaders } from "./security-headers";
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

describe("health endpoint", () => {
  const NOW_DATE = new Date(NOW);

  it("reports ok with the ledger storage in use", async () => {
    const memory = await readHealth(NOW_DATE, async () => null);
    expect(memory.status).toBe(200);
    expect(memory.body).toEqual({ ok: true, status: "ok", storage: "memory", checkedAt: NOW_DATE.toISOString() });

    const db = {
      prepare: (sql: string) => ({
        first: async () => {
          expect(sql).toBe("SELECT 1 AS ok");
          return { ok: 1 };
        },
      }),
    } as unknown as D1Like;
    const d1 = await readHealth(NOW_DATE, async () => db);
    expect(d1.status).toBe(200);
    expect(d1.body.storage).toBe("d1");
    expect(d1.body.ok).toBe(true);
  });

  it("returns 503 degraded when the database check fails", async () => {
    const db = {
      prepare: () => ({
        first: async () => {
          throw new Error("D1 unavailable");
        },
      }),
    } as unknown as D1Like;
    const result = await readHealth(NOW_DATE, async () => db);
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ ok: false, status: "degraded", storage: "d1", error: "database_unavailable" });
  });
});

describe("security headers", () => {
  it("sets the baseline browser hardening headers", () => {
    const headers = Object.fromEntries(securityHeaders.map((h) => [h.key.toLowerCase(), h.value]));
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toContain("camera=()");
    expect(headers["strict-transport-security"]).toContain("max-age=31536000");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  });
});
