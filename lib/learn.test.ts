import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { evaluateGroup, evaluateSegment, makeExperimentId, segmentOf, settledLedgerRows, splitChronological, type SettledRow } from "./learn";
import type { D1Like } from "./ledger-store";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => any };
import { DEFAULT_SETTINGS } from "./model-settings";

const row = (i: number, prob: number, outcome: number, extra: Partial<SettledRow> = {}): SettledRow => ({
  id: `p${i}`, sport: "football", selectionKey: "home", stat: null,
  rawProb: prob, outcome, predictedAt: new Date(Date.UTC(2026, 10, 1) + i * 3600_000).toISOString(),
  ...extra,
});

describe("chronological split", () => {
  it("keeps the newest rows for validation and never mixes order", () => {
    const rows = Array.from({ length: 100 }, (_, i) => row(i, 0.6, i % 2));
    const { train, validation } = splitChronological(rows, 0.65);
    expect(train.length).toBe(65);
    expect(validation.length).toBe(35);
    expect(train[train.length - 1].id).toBe("p64");
    expect(validation[0].id).toBe("p65");
  });

  it("shuffled input is sorted by predictedAt first", () => {
    const rows = [row(2, 0.6, 1), row(0, 0.6, 0), row(1, 0.6, 1)];
    const { train, validation } = splitChronological(rows, 0.6);
    expect(train.map((r) => r.id)).toEqual(["p0"]);
    expect(validation.map((r) => r.id)).toEqual(["p1", "p2"]);
  });
});

describe("champion vs challenger evaluation", () => {
  // Under the champion threshold (0.60) the confident football picks hit 55%.
  // Raising the threshold to 0.66 selects picks that actually hit 90% of the time.
  const build = (n: number, startDay: number) => {
    const rows: SettledRow[] = [];
    for (let i = 0; i < n; i++) {
      const day = 1 + Math.floor((startDay + i) / 30);
      const at = `2026-12-${String(day).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00.000Z`;
      // 50 rows at prob 0.62 (hit 45%), 30 rows at 0.68 (hit 90%)
      const high = i % 80 >= 50;
      rows.push({
        id: `row${i}`, sport: "football", selectionKey: "home", stat: null,
        rawProb: high ? 0.68 : 0.62, outcome: high ? (i % 10 === 0 ? 0 : 1) : (i % 20 < 9 ? 1 : 0), predictedAt: at,
      });
    }
    return rows;
  };

  it("accepts a challenger that beats the champion on the holdout and raises the green threshold", () => {
    const rows = build(480, 0);
    const result = evaluateGroup("football", rows, DEFAULT_SETTINGS, 480);
    expect(result.accepted).toBe(true);
    expect(result.challenger.hitRate).toBeGreaterThan(result.champion.hitRate);
    expect(result.challenger.threshold).toBeGreaterThan(DEFAULT_SETTINGS.football.greenProb);
    expect(result.challenger.coverage).toBeGreaterThanOrEqual(24);
  });

  it("keeps the champion when the challenger is not better on the holdout", () => {
    // Flat data: 400 rows in full 10-row cycles where every probability bucket wins exactly
    // half the time (outcome parity flips each cycle), so no threshold or recalibration can
    // beat the champion's 50% on the 140-row holdout by the 1pt margin.
    const rows: SettledRow[] = Array.from({ length: 400 }, (_, i) => ({
      id: `f${i}`, sport: "football", selectionKey: "home", stat: null,
      rawProb: 0.6 + (i % 10) * 0.005, outcome: (Math.floor(i / 10) + i) % 2,
      predictedAt: `2026-12-${String(1 + Math.floor(i / 30)).padStart(2, "0")}T12:00:00.000Z`,
    }));
    const result = evaluateGroup("football", rows, DEFAULT_SETTINGS, 400);
    expect(result.accepted).toBe(false);
    expect(result.champion.threshold).toBe(DEFAULT_SETTINGS.football.greenProb);
  });

  it("skips groups with too little settled history", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i, 0.65, 1));
    const result = evaluateGroup("football", rows, DEFAULT_SETTINGS, 40);
    expect(result.accepted).toBe(false);
    expect(result.reason).toMatch(/insufficient/);
  });

  it("experiment ids are unique", () => {
    const a = makeExperimentId("football", "2026-12-20T00:00:00.000Z");
    const b = makeExperimentId("football", "2026-12-20T00:00:01.000Z");
    expect(a).not.toBe(b);
  });
});

describe("per-market segment evaluation", () => {
  it("derives segment keys that match the runtime settings lookup", () => {
    expect(segmentOf("football", row(0, 0.6, 1, { marketGroup: "Total goals" }))).toBe("football:Total goals");
    expect(segmentOf("basketball_team", row(0, 0.6, 1, { sport: "basketball", marketGroup: "Moneyline" }))).toBe("basketball_team:Moneyline");
    expect(segmentOf("basketball_prop", row(0, 0.6, 1, { sport: "basketball", stat: "pts", playerId: "p1" }))).toBe("basketball_prop:Player props / Points");
    expect(segmentOf("football", row(0, 0.6, 1))).toBeNull();
  });

  it("raises the Strong threshold for a weak market segment only when the holdout improves", () => {
    const rows: SettledRow[] = [];
    for (let i = 0; i < 480; i++) {
      const day = 1 + Math.floor(i / 30);
      const high = i % 80 >= 50;
      rows.push({
        id: `s${i}`, sport: "football", selectionKey: "home", stat: null, marketGroup: "Both teams to score",
        rawProb: high ? 0.68 : 0.62, outcome: high ? (i % 10 === 0 ? 0 : 1) : (i % 20 < 9 ? 1 : 0),
        predictedAt: `2026-12-${String(day).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00.000Z`,
      });
    }
    const result = evaluateSegment("football:Both teams to score", "football", rows, DEFAULT_SETTINGS, 480);
    expect(result.accepted).toBe(true);
    expect(result.challenger.threshold).toBeGreaterThan(DEFAULT_SETTINGS.football.greenProb);
    expect(result.challenger.hitRate).toBeGreaterThan(result.champion.hitRate);
  });

  it("never learns a market-blend weight from bookmaker odds", () => {
    const rows: SettledRow[] = [];
    for (let i = 0; i < 240; i++) {
      const day = 1 + Math.floor(i / 20);
      const at = `2026-12-${String(day).padStart(2, "0")}T${String(i % 20).padStart(2, "0")}:00:00.000Z`;
      const marketRow = i % 2 === 1;
      if (marketRow) {
        // Model says 62%, market says 85%; outcome follows the market (~95% wins).
        rows.push({
          id: `m${i}`, sport: "football", selectionKey: "home", stat: null, marketGroup: "Match result",
          rawProb: 0.62, oddsImplied: 0.85, outcome: i % 40 === 1 ? 0 : 1, predictedAt: at,
        });
      } else {
        // Model says 66% above the threshold, market says 50%, outcome is a coin flip.
        rows.push({
          id: `m${i}`, sport: "football", selectionKey: "home", stat: null, marketGroup: "Match result",
          rawProb: 0.66, oddsImplied: 0.5, outcome: Math.floor(i / 2) % 2, predictedAt: at,
        });
      }
    }
    const result = evaluateSegment("football:Match result", "football", rows, DEFAULT_SETTINGS, 240);
    // Bookmaker-implied odds are comparison-only and must never enter model tuning.
    expect(result.nextMarketWeight).toBeNull();
    const flipped = rows.map((r) => ({ ...r, oddsImplied: r.oddsImplied == null ? null : 1 - r.oddsImplied }));
    const flippedResult = evaluateSegment("football:Match result", "football", flipped, DEFAULT_SETTINGS, 240);
    expect(flippedResult.accepted).toBe(result.accepted);
    expect(flippedResult.nextThreshold).toBe(result.nextThreshold);
  });
});

describe("training row filter", () => {
  it("drops basketball spreads predicted during the inverted-sign period", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE predictions (
      prediction_id TEXT PRIMARY KEY, sport TEXT, selection_key TEXT, stat TEXT, player_id TEXT,
      market_group TEXT, odds_implied REAL, raw_prob REAL, outcome REAL, settled_at TEXT, predicted_at TEXT, verdict TEXT
    )`);
    const insert = db.prepare(`INSERT INTO predictions VALUES (?, ?, ?, NULL, NULL, ?, 0.5, 0.6, ?, '2026-12-20T18:00:00Z', ?, ?)`);
    insert.run("bad-spread", "basketball", "spread_home", "Spread", 1, "2026-12-20T12:00:00Z", "green");
    insert.run("bad-spread-late-settle", "basketball", "spread_away", "Spread", 0, "2026-12-22T15:00:00Z", "green");
    insert.run("fixed-spread", "basketball", "spread_home", "Spread", 1, "2026-12-25T18:30:00Z", "green");
    insert.run("moneyline", "basketball", "ml_home", "Moneyline", 1, "2026-12-20T12:00:00Z", "lean");
    insert.run("trap-fade", "football", "home", "Total goals", 0, "2026-12-20T12:00:00Z", "trap");
    const d1 = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        const statement = {
          args: [] as unknown[],
          bind: (...values: unknown[]) => { statement.args = values; return statement; },
          all: async () => ({ results: stmt.all(...statement.args) }),
          first: async () => stmt.get(...statement.args) ?? null,
          run: async () => ({ success: true }),
        };
        return statement;
      },
    } as unknown as D1Like;

    const ids = (await settledLedgerRows(d1)).map((r) => r.id).sort();
    expect(ids).toEqual(["fixed-spread", "moneyline"]);
  });
});
