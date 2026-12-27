import type { D1Like } from "./ledger-store";
import { resolveLedgerDb } from "./ledger-store";
import { reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf } from "./d1-budget";

export type SwitchableSport = "nba" | "mlb" | "tennis";
export type SportSettingMode = "auto" | "on" | "off";

export interface SwitchableSportMeta {
  key: SwitchableSport;
  label: string;
  league: string;
  boardPath: string;
  scheduleNote: string;
  /** Inclusive calendar window (month-day in UTC) when the league normally plays meaningful games. */
  seasonStart: [number, number];
  seasonEnd: [number, number];
}

export const SWITCHABLE_SPORTS: SwitchableSportMeta[] = [
  {
    key: "nba",
    label: "Basketball",
    league: "NBA",
    boardPath: "/basketball",
    scheduleNote: "October to June (regular season, play-in and playoffs)",
    seasonStart: [10, 1],
    seasonEnd: [6, 30],
  },
  {
    key: "mlb",
    label: "Baseball",
    league: "MLB",
    boardPath: "/baseball",
    scheduleNote: "March to November (regular season and playoffs)",
    seasonStart: [3, 15],
    seasonEnd: [11, 10],
  },
  {
    key: "tennis",
    label: "Tennis",
    league: "ATP & WTA",
    boardPath: "/tennis",
    scheduleNote: "Year-round (ATP and WTA tours run all season)",
    seasonStart: [1, 1],
    seasonEnd: [12, 31],
  },
];

export const FIXED_SPORTS = [
  { key: "football", label: "Football", league: "Soccer", boardPath: "/football", alwaysOn: true },
] as const;

export type AnySportKey = SwitchableSport | "football";

const META_BY_KEY = new Map(SWITCHABLE_SPORTS.map((s) => [s.key, s]));

export function isSwitchableSport(value: string): value is SwitchableSport {
  return META_BY_KEY.has(value as SwitchableSport);
}

export function sportMeta(key: SwitchableSport): SwitchableSportMeta {
  const meta = META_BY_KEY.get(key);
  if (!meta) throw new Error(`Unknown sport: ${key}`);
  return meta;
}

function monthDay(now: Date): number {
  return (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
}

function ymd([m, d]: [number, number]): number {
  return m * 100 + d;
}

export interface SeasonInfo {
  inSeason: boolean;
  phase: "in-season" | "off-season";
  label: string;
  window: string;
}

export interface ProviderSeasonSignal {
  slug: string | null;
  year: number | null;
}

/**
 * Season awareness layer. The authoritative signal when a sport is active is the
 * provider's own season metadata (ESPN season slug/year on the fixture calendar).
 * Until a provider payload is available this falls back to the league's normal
 * calendar window in UTC. Either way a manual switch always overrides it.
 */
export function seasonInfo(sport: SwitchableSport, now: Date = new Date(), provider?: ProviderSeasonSignal | null): SeasonInfo {
  const meta = sportMeta(sport);
  const today = monthDay(now);
  const start = ymd(meta.seasonStart);
  const end = ymd(meta.seasonEnd);
  const calendarInSeason = start <= end ? today >= start && today <= end : today >= start || today <= end;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const window = `${monthNames[meta.seasonStart[0] - 1]} ${meta.seasonStart[1]} – ${monthNames[meta.seasonEnd[0] - 1]} ${meta.seasonEnd[1]}`;
  const slug = provider?.slug?.toLowerCase() ?? null;
  let inSeason = calendarInSeason;
  let phase: SeasonInfo["phase"] = calendarInSeason ? "in-season" : "off-season";
  let label = calendarInSeason ? `${meta.league} season window is open` : `${meta.league} is in its off-season window`;
  let evidence = `calendar window ${window}`;
  if (slug) {
    const providerActive = /regular|post|playoff|preseason|all-star/.test(slug);
    const providerOff = /off|postponed/.test(slug) && !/postseason/.test(slug);
    if (providerActive) {
      inSeason = true;
      phase = "in-season";
    } else if (providerOff) {
      inSeason = false;
      phase = "off-season";
    }
    label = provider?.year ? `${meta.league} ${provider.year} · provider phase: ${slug.replace(/-/g, " ")}` : `${meta.league} · provider phase: ${slug.replace(/-/g, " ")}`;
    evidence = `provider season signal (${slug})`;
  }
  return { inSeason, phase, label, window: evidence === `calendar window ${window}` ? window : `${window}; ${evidence}` };
}

export type ResolvedSettingSource = "Manual override (on)" | "Manual override (off)" | "Season schedule (active)" | "Season schedule (off-season)";

export interface ResolvedSportSetting {
  key: SwitchableSport;
  label: string;
  league: string;
  boardPath: string;
  mode: SportSettingMode;
  enabled: boolean;
  source: ResolvedSettingSource;
  inSeason: boolean;
  seasonLabel: string;
  seasonWindow: string;
  scheduleNote: string;
}

export function resolveSportSetting(key: SwitchableSport, mode: SportSettingMode, now: Date = new Date()): ResolvedSportSetting {
  const meta = sportMeta(key);
  const season = seasonInfo(key, now);
  const enabled = mode === "on" ? true : mode === "off" ? false : season.inSeason;
  const source: ResolvedSettingSource =
    mode === "on" ? "Manual override (on)" : mode === "off" ? "Manual override (off)" : season.inSeason ? "Season schedule (active)" : "Season schedule (off-season)";
  return {
    key,
    label: meta.label,
    league: meta.league,
    boardPath: meta.boardPath,
    mode,
    enabled,
    source,
    inSeason: season.inSeason,
    seasonLabel: season.label,
    seasonWindow: season.window,
    scheduleNote: meta.scheduleNote,
  };
}

// NBA, MLB and tennis are all switchable from Sports settings; manual on/off always wins.
const DEFAULTS: Record<SwitchableSport, SportSettingMode> = { nba: "on", mlb: "on", tennis: "on" };
const CACHE_TTL_MS = 10_000;

interface SettingsCache {
  at: number;
  modes: Record<SwitchableSport, SportSettingMode>;
}
const CACHE_KEY = "__greenlightSportSettingsCache";
const MEMORY_KEY = "__greenlightSportSettingsMemory";

function cache(): SettingsCache | null {
  return (globalThis as any)[CACHE_KEY] ?? null;
}

function memory(): Partial<Record<SwitchableSport, SportSettingMode>> {
  const g = globalThis as any;
  if (!g[MEMORY_KEY]) g[MEMORY_KEY] = {};
  return g[MEMORY_KEY];
}

export function invalidateSportSettingsCache(): void {
  (globalThis as any)[CACHE_KEY] = null;
}

export function resetMemorySportSettings(): void {
  (globalThis as any)[MEMORY_KEY] = {};
  invalidateSportSettingsCache();
}

async function resolveDb(db?: D1Like | null): Promise<D1Like | null> {
  if (db !== undefined) return db;
  return resolveLedgerDb();
}

async function readStoredModes(db: D1Like | null): Promise<Partial<Record<SwitchableSport, SportSettingMode>>> {
  if (!db) return { ...memory() };
  try {
    const res = await db.prepare("SELECT sport, mode FROM sport_settings").all<{ sport: string; mode: string }>();
    const out: Partial<Record<SwitchableSport, SportSettingMode>> = {};
    for (const row of res?.results ?? []) {
      if (isSwitchableSport(row.sport) && (row.mode === "auto" || row.mode === "on" || row.mode === "off")) {
        out[row.sport] = row.mode;
      }
    }
    return out;
  } catch {
    // Table may not exist yet on an older deployment; fall back to process memory.
    return { ...memory() };
  }
}

export async function loadSportSettings(
  db?: D1Like | null,
  opts: { now?: number; force?: boolean } = {},
): Promise<Record<SwitchableSport, SportSettingMode>> {
  const now = opts.now ?? Date.now();
  const cached = cache();
  if (!opts.force && cached && now - cached.at < CACHE_TTL_MS) return { ...cached.modes };
  const stored = await readStoredModes(await resolveDb(db));
  const modes = { ...DEFAULTS, ...stored } as Record<SwitchableSport, SportSettingMode>;
  (globalThis as any)[CACHE_KEY] = { at: now, modes };
  return { ...modes };
}

export async function saveSportSetting(
  sport: SwitchableSport,
  mode: SportSettingMode,
  db?: D1Like | null,
): Promise<Record<SwitchableSport, SportSettingMode>> {
  if (!isSwitchableSport(sport)) throw new Error(`Unknown sport: ${sport}`);
  if (mode !== "auto" && mode !== "on" && mode !== "off") throw new Error("mode must be auto, on or off");
  const handle = await resolveDb(db);
  if (handle) {
    const budget = await reserveD1WritesBudget(handle, 1, { live: false, essential: true });
    if (!budget.allowed && budget.reason !== "migration_missing") {
      throw new Error(`Daily write budget exhausted; try again after 00:00 UTC (${budget.reason ?? "exhausted"})`);
    }
  }
  memory()[sport] = mode;
  if (handle) {
    const upsert = () =>
      handle
        .prepare(
          `INSERT INTO sport_settings (sport, mode, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(sport) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
        )
        .bind(sport, mode, new Date().toISOString())
        .run();
    try {
      const res = await upsert();
      await reconcileD1WritesBudget(handle, { reserved: 1, actual: rowsWrittenOf(res, 1), live: false, essential: true });
    } catch (e) {
      // Older deployments may not have run migration 0010 yet; create the table once and retry.
      if (!/no such table/i.test(e instanceof Error ? e.message : String(e))) throw e;
      await handle
        .prepare(
          `CREATE TABLE IF NOT EXISTS sport_settings (
            sport TEXT PRIMARY KEY,
            mode TEXT NOT NULL DEFAULT 'auto',
            updated_at TEXT NOT NULL
          )`,
        )
        .run();
      await upsert();
    }
  }
  invalidateSportSettingsCache();
  return loadSportSettings(db, { force: true });
}

export async function isSportEnabled(
  sport: SwitchableSport,
  opts: { now?: Date; db?: D1Like | null } = {},
): Promise<boolean> {
  const modes = await loadSportSettings(opts.db);
  return resolveSportSetting(sport, modes[sport], opts.now ?? new Date()).enabled;
}

export async function getResolvedSportSettings(
  opts: { now?: Date; db?: D1Like | null } = {},
): Promise<ResolvedSportSetting[]> {
  const now = opts.now ?? new Date();
  const modes = await loadSportSettings(opts.db, { now: now.getTime() });
  return SWITCHABLE_SPORTS.map((s) => resolveSportSetting(s.key, modes[s.key], now));
}

export const SPORT_DISABLED_MESSAGE =
  "This sport is switched off in Sports settings. No fixtures, scores or model updates are being collected for it.";
