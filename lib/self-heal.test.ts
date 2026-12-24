import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like } from "./ledger-store";
import { diagnoseHealth, isHealAction, performHeal, type HealAction, type HealResult } from "./self-heal";
import { invalidateSportSettingsCache, resetMemorySportSettings } from "./sport-settings";

interface FakeState {
  tables: string[];
  pending: number;
  livePending: number;
  overviewPending: number;
  settledCount: number;
  lastSettled: string | null;
  lastExperiment: string | null;
  quotaUsed: number | null;
  sportModes: { sport: string; mode: string }[];
  budgetColumns: string[];
}

function baseState(over: Partial<FakeState> = {}): FakeState {
  return {
    tables: [
      "predictions",
      "actual_bets",
      "sport_settings",
      "live_predictions",
      "overview_picks",
      "model_settings",
      "model_experiments",
      "provider_quota",
    ],
    pending: 0,
    livePending: 0,
    overviewPending: 0,
    settledCount: 120,
    lastSettled: "2026-12-24T10:00:00.000Z",
    lastExperiment: "2026-12-24T10:30:00.000Z",
    quotaUsed: 12,
    sportModes: [],
    budgetColumns: ["used", "reset_at", "regular_used", "live_used", "live_until"],
    ...over,
  };
}

function fakeDb(state: FakeState): D1Like {
  const make = (sql: string) => {
    const stmt = {
      _args: [] as unknown[],
      bind(...args: unknown[]) {
        stmt._args = args;
        return stmt;
      },
      async first() {
        if (/FROM predictions WHERE settled_at IS NULL/i.test(sql)) return { n: state.pending };
        if (/FROM live_predictions WHERE settled_at IS NULL/i.test(sql)) return { n: state.livePending };
        if (/FROM overview_picks WHERE settled_at IS NULL/i.test(sql)) return { n: state.overviewPending };
        if (/COUNT\(\*\)[\s\S]*settled_at IS NOT NULL/i.test(sql)) return { n: state.settledCount };
        if (/MAX\(settled_at\)/i.test(sql)) return state.lastSettled ? { last: state.lastSettled } : null;
        if (/MAX\(created_at\)/i.test(sql)) return state.lastExperiment ? { last: state.lastExperiment } : null;
        if (/SELECT used FROM provider_quota/i.test(sql)) return state.quotaUsed === null ? null : { used: state.quotaUsed };
        return null;
      },
      async all() {
        if (/sqlite_master/i.test(sql)) return { results: state.tables.map((name) => ({ name })) };
        if (/PRAGMA table_info\(provider_quota\)/i.test(sql)) {
          return { results: state.budgetColumns.map((name) => ({ name })) };
        }
        if (/FROM sport_settings/i.test(sql)) return { results: state.sportModes };
        return { results: [] };
      },
      async run() {
        if (/DELETE FROM provider_quota/i.test(sql)) {
          state.quotaUsed = null;
          return { success: true, meta: { changes: 1 } };
        }
        const alter = /ALTER TABLE provider_quota ADD COLUMN (\w+)/i.exec(sql);
        if (alter) {
          state.budgetColumns.push(alter[1]);
          return { success: true, meta: { changes: 0 } };
        }
        if (/UPDATE provider_quota SET regular_used/i.test(sql)) return { success: true, meta: { changes: 1 } };
        return { success: true, meta: { changes: 0 } };
      },
    };
    return stmt;
  };
  return { prepare: (sql: string) => make(sql) } as unknown as D1Like;
}

const NOW = new Date("2026-12-24T12:00:00.000Z");

beforeEach(() => {
  resetMemorySportSettings();
  invalidateSportSettingsCache();
});

describe("isHealAction", () => {
  it("accepts every known action and rejects anything else", () => {
    expect(isHealAction("settle")).toBe(true);
    expect(isHealAction("learn")).toBe(true);
    expect(isHealAction("clear-quota")).toBe(true);
    expect(isHealAction("apply-budget-migration")).toBe(true);
    expect(isHealAction("sport:nba")).toBe(true);
    expect(isHealAction("sport:tennis")).toBe(true);
    expect(isHealAction("refresh:football")).toBe(true);
    expect(isHealAction("refresh:live")).toBe(true);
    expect(isHealAction("sport:hockey")).toBe(false);
    expect(isHealAction("refresh:curling")).toBe(false);
    expect(isHealAction("delete-everything")).toBe(false);
    expect(isHealAction(null)).toBe(false);
    expect(isHealAction(42)).toBe(false);
  });
});

describe("diagnoseHealth", () => {
  it("flags stuck predictions, ungraded live snapshots, stale learning and exhausted quota with working actions", async () => {
    const state = baseState({
      pending: 42,
      livePending: 3,
      overviewPending: 2,
      lastSettled: "2026-12-24T11:00:00.000Z",
      lastExperiment: "2026-12-24T09:00:00.000Z",
      quotaUsed: 990,
    });
    const report = await diagnoseHealth(fakeDb(state), NOW);
    const byId = new Map(report.checks.map((c) => [c.id, c]));

    expect(byId.get("database-tables")?.status).toBe("ok");
    expect(byId.get("pending-settlements")?.status).toBe("warn");
    expect(byId.get("pending-settlements")?.action).toBe("settle");
    expect(byId.get("pending-settlements")?.title).toContain("42");
    expect(byId.get("live-settlements")?.action).toBe("settle");
    expect(byId.get("overview-picks")?.action).toBe("settle");
    expect(byId.get("learning")?.status).toBe("warn");
    expect(byId.get("learning")?.action).toBe("learn");
    expect(byId.get("propline-quota")?.status).toBe("warn");
    expect(byId.get("propline-quota")?.action).toBe("clear-quota");
    expect(report.summary.warn).toBeGreaterThanOrEqual(5);
    expect(report.summary.fixable).toBeGreaterThanOrEqual(5);
    expect(report.checkedAt).toBe(NOW.toISOString());
  });

  it("reports all clear when settlement, learning and quota are healthy", async () => {
    const report = await diagnoseHealth(fakeDb(baseState()), NOW);
    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get("pending-settlements")?.status).toBe("ok");
    expect(byId.get("live-settlements")?.status).toBe("ok");
    expect(byId.get("overview-picks")?.status).toBe("ok");
    expect(byId.get("learning")?.status).toBe("ok");
    expect(byId.get("propline-quota")?.status).toBe("ok");
    expect(report.summary.error).toBe(0);
  });

  it("warns when a sport is manually switched off during its season and offers the season-schedule fix", async () => {
    const state = baseState({ sportModes: [{ sport: "nba", mode: "off" }] });
    const report = await diagnoseHealth(fakeDb(state), NOW);
    const nba = report.checks.find((c) => c.id === "sport-nba");
    expect(nba?.status).toBe("warn");
    expect(nba?.action).toBe("sport:nba");
    const mlb = report.checks.find((c) => c.id === "sport-mlb");
    expect(mlb?.status).toBe("info");
    expect(mlb?.action).toBe("sport:mlb");
    const tennis = report.checks.find((c) => c.id === "sport-tennis");
    expect(tennis?.status).toBe("ok");
  });

  it("flags a missing budget migration and repairs it through the advertised action", async () => {
    const state = baseState({ budgetColumns: ["used", "reset_at"] });
    const before = await diagnoseHealth(fakeDb(state), NOW);
    const check = before.checks.find((c) => c.id === "budget-migration");
    expect(check?.status).toBe("error");
    expect(check?.action).toBe("apply-budget-migration");
    expect(before.summary.fixable).toBeGreaterThanOrEqual(1);

    const result = await performHeal("apply-budget-migration", fakeDb(state), NOW, {});
    expect(result.ok).toBe(true);
    expect(state.budgetColumns).toEqual(["used", "reset_at", "regular_used", "live_used", "live_until"]);

    const after = await diagnoseHealth(fakeDb(state), NOW);
    expect(after.checks.some((c) => c.id === "budget-migration")).toBe(false);
    expect((await performHeal("apply-budget-migration", fakeDb(state), NOW, {})).ok).toBe(true);
  });

  it("reports missing tables as an unrepairable error", async () => {
    const state = baseState({ tables: ["predictions"] });
    const report = await diagnoseHealth(fakeDb(state), NOW);
    const tc = report.checks.find((c) => c.id === "database-tables");
    expect(tc?.status).toBe("error");
    expect(tc?.title).toContain("missing");
    expect(tc?.action).toBeUndefined();
  });

  it("explains the in-memory ledger when no database is bound", async () => {
    const report = await diagnoseHealth(null, NOW);
    expect(report.storage).toBe("memory");
    expect(report.checks[0].status).toBe("info");
    expect(report.checks.some((c) => c.id === "pending-settlements")).toBe(false);
    expect(report.checks.some((c) => c.id === "sport-nba")).toBe(true);
  });
});

describe("performHeal", () => {
  function stubDeps(calls: string[]) {
    const result = (action: HealAction): HealResult => ({ ok: true, action, title: "stub", detail: "ran" });
    return {
      settle: vi.fn(async () => {
        calls.push("settle");
        return result("settle");
      }),
      learn: vi.fn(async () => {
        calls.push("learn");
        return result("learn");
      }),
      clearQuota: vi.fn(async () => {
        calls.push("clear-quota");
        return result("clear-quota");
      }),
      setAuto: vi.fn(async (sport: "nba" | "mlb" | "tennis") => {
        calls.push(`sport:${sport}`);
        return result(`sport:${sport}`);
      }),
      refresh: vi.fn(async (sport: "football" | "basketball" | "mlb" | "tennis" | "live") => {
        calls.push(`refresh:${sport}`);
        return result(`refresh:${sport}`);
      }),
    };
  }

  it("routes every action to its real implementation", async () => {
    const calls: string[] = [];
    const deps = stubDeps(calls);
    const actions: HealAction[] = ["settle", "learn", "clear-quota", "sport:mlb", "sport:tennis", "refresh:football", "refresh:basketball", "refresh:mlb", "refresh:tennis", "refresh:live"];
    for (const action of actions) {
      const out = await performHeal(action, null, NOW, deps);
      expect(out.ok).toBe(true);
    }
    expect(calls).toEqual(actions);
    expect(deps.settle).toHaveBeenCalledTimes(1);
    expect(deps.learn).toHaveBeenCalledTimes(1);
    expect(deps.refresh).toHaveBeenCalledTimes(5);
  });

  it("resets today's PropLine counter against the database", async () => {
    const state = baseState({ quotaUsed: 990 });
    const out = await performHeal("clear-quota", fakeDb(state), NOW);
    expect(out.ok).toBe(true);
    expect(out.detail).toContain("990/990");
    expect(state.quotaUsed).toBeNull();
  });

  it("skips database repairs cleanly when no database is bound", async () => {
    const settle = await performHeal("settle", null, NOW);
    expect(settle.ok).toBe(false);
    expect(settle.detail).toMatch(/no shared database/i);
    const learn = await performHeal("learn", null, NOW);
    expect(learn.ok).toBe(false);
  });
});
