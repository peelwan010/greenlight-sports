import { beforeEach, describe, expect, it } from "vitest";
import {
  getResolvedSportSettings,
  isSportEnabled,
  loadSportSettings,
  resetMemorySportSettings,
  resolveSportSetting,
  saveSportSetting,
  seasonInfo,
} from "./sport-settings";

const dec23 = new Date("2026-12-23T12:00:00Z");
const jul10 = new Date("2026-07-10T12:00:00Z");

beforeEach(() => {
  resetMemorySportSettings();
});

describe("sport setting defaults", () => {
  it("keeps NBA on and leaves new sports off by default", async () => {
    const modes = await loadSportSettings(null, { force: true });
    expect(modes).toEqual({ nba: "on", mlb: "off", nhl: "off", nfl: "off" });
    expect(await isSportEnabled("nba", { now: dec23 })).toBe(true);
    expect(await isSportEnabled("nhl", { now: dec23 })).toBe(false);
    expect(await isSportEnabled("nfl", { now: dec23 })).toBe(false);
    expect(await isSportEnabled("mlb", { now: dec23 })).toBe(false);
  });

  it("persists manual switches across cache invalidation", async () => {
    await saveSportSetting("nhl", "on", null);
    const modes = await loadSportSettings(null, { force: true });
    expect(modes.nhl).toBe("on");
    expect(await isSportEnabled("nhl", { now: dec23 })).toBe(true);
    await saveSportSetting("nhl", "off", null);
    expect(await isSportEnabled("nhl", { now: dec23 })).toBe(false);
  });

  it("rejects unknown sports and invalid modes", async () => {
    await expect(saveSportSetting("cricket" as any, "on", null)).rejects.toThrow();
    await expect(saveSportSetting("mlb", "maybe" as any, null)).rejects.toThrow();
  });

  it("creates the sport_settings table when an older database lacks it", async () => {
    let created = false;
    const rows: { sport: string; mode: string }[] = [];
    let pending: any[] = [];
    const db = {
      prepare(sql: string) {
        const stmt: any = {
          bind: (...values: any[]) => {
            pending = values;
            return stmt;
          },
          first: async () => null,
          all: async () => ({ results: rows }),
          run: async () => {
            if (/INSERT INTO sport_settings/i.test(sql)) {
              if (!created) throw new Error("D1_ERROR: no such table: sport_settings: SQLITE_ERROR");
              rows.push({ sport: pending[0], mode: pending[1] });
              return { success: true, meta: { changes: 1 } };
            }
            if (/CREATE TABLE IF NOT EXISTS sport_settings/i.test(sql)) created = true;
            return { success: true };
          },
        };
        return stmt;
      },
      batch: async () => [],
    };
    await saveSportSetting("nfl", "on", db as any);
    expect(created).toBe(true);
    expect(await isSportEnabled("nfl", { now: dec23, db: db as any })).toBe(true);
  });
});

describe("season awareness", () => {
  it("detects in-season and off-season windows by calendar", () => {
    expect(seasonInfo("nba", dec23).inSeason).toBe(true);
    expect(seasonInfo("nhl", dec23).inSeason).toBe(true);
    expect(seasonInfo("nfl", dec23).inSeason).toBe(true);
    expect(seasonInfo("mlb", dec23).inSeason).toBe(false);
    expect(seasonInfo("nba", jul10).inSeason).toBe(false);
    expect(seasonInfo("mlb", jul10).inSeason).toBe(true);
  });

  it("handles windows that wrap across the new year (NFL, NBA, NHL)", () => {
    expect(seasonInfo("nfl", new Date("2027-01-20T00:00:00Z")).inSeason).toBe(true);
    expect(seasonInfo("nfl", new Date("2027-03-20T00:00:00Z")).inSeason).toBe(false);
    expect(seasonInfo("nhl", new Date("2027-01-05T00:00:00Z")).inSeason).toBe(true);
  });

  it("lets the provider season signal override the calendar fallback", () => {
    const info = seasonInfo("mlb", dec23, { slug: "postseason", year: 2026 });
    expect(info.inSeason).toBe(true);
    expect(info.label).toContain("provider phase");
    const off = seasonInfo("nhl", dec23, { slug: "off-season", year: 2027 });
    expect(off.inSeason).toBe(false);
  });
});

describe("manual override priority", () => {
  it("auto mode follows the season window", () => {
    expect(resolveSportSetting("mlb", "auto", jul10).enabled).toBe(true);
    expect(resolveSportSetting("mlb", "auto", dec23).enabled).toBe(false);
    expect(resolveSportSetting("mlb", "auto", dec23).source).toBe("Season schedule (off-season)");
  });

  it("manual on beats off-season and manual off beats in-season", () => {
    const forcedOn = resolveSportSetting("mlb", "on", dec23);
    expect(forcedOn.enabled).toBe(true);
    expect(forcedOn.source).toBe("Manual override (on)");
    const forcedOff = resolveSportSetting("nba", "off", dec23);
    expect(forcedOff.enabled).toBe(false);
    expect(forcedOff.source).toBe("Manual override (off)");
  });

  it("does not auto-enable a sport the user disabled", async () => {
    await saveSportSetting("nhl", "off", null);
    expect(await isSportEnabled("nhl", { now: dec23 })).toBe(false);
    const settings = await getResolvedSportSettings({ now: dec23 });
    const nhl = settings.find((s) => s.key === "nhl");
    expect(nhl?.mode).toBe("off");
    expect(nhl?.enabled).toBe(false);
  });
});
