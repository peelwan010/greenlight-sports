import type { D1Like } from "./ledger-store";
import { applyPlatt, type PlattModel } from "./calibration";
import { reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf } from "./d1-budget";

export interface FootballRuleSettings {
  avoidProb: number;
  leanProb: number;
  greenProb: number;
  greenHistRate: number;
  greenConsistency: number;
  greenGapMax: number;
  trapGap: number;
}

export interface PropRuleSettings {
  avoidProb: number;
  leanProb: number;
  milestoneLeanProb: number;
  greenProb: number;
  greenHit: number;
  greenConsistency: number;
}

export interface BasketballTeamSettings {
  leanProb: number;
  greenProb: number;
  greenRate: number;
  totalLeanProb: number;
  totalGreenProb: number;
  totalGreenRate: number;
}

export interface CalibrationOverrides {
  /** Optional learned Platt mapping applied instead of the shipped defaults. */
  football: PlattModel | null;
  basketballTeam: PlattModel | null;
  basketballProp: PlattModel | null;
}

export interface SegmentSettings {
  greenProb?: number;
  leanProb?: number;
  calibration?: PlattModel | null;
  /** @deprecated Ignored: bookmaker odds must never be blended into independent model probabilities. */
  marketWeight?: number | null;
}

export interface ModelSettings {
  version: number;
  updatedAt: string | null;
  football: FootballRuleSettings;
  prop: PropRuleSettings;
  basketballTeam: BasketballTeamSettings;
  calibration: CalibrationOverrides;
  segments: Record<string, SegmentSettings>;
}

export const DEFAULT_FOOTBALL_RULES: FootballRuleSettings = {
  avoidProb: 0.1, leanProb: 0.55, greenProb: 0.6,
  greenHistRate: 0.58, greenConsistency: 55, greenGapMax: 0.12, trapGap: 0.16,
};

export const DEFAULT_PROP_RULES: PropRuleSettings = {
  avoidProb: 0.1, leanProb: 0.55, milestoneLeanProb: 0.55,
  greenProb: 0.64, greenHit: 0.58, greenConsistency: 56,
};

export const DEFAULT_BASKETBALL_TEAM_RULES: BasketballTeamSettings = {
  leanProb: 0.55, greenProb: 0.62, greenRate: 0.55,
  totalLeanProb: 0.55, totalGreenProb: 0.6, totalGreenRate: 0.55,
};

export const DEFAULT_SETTINGS: ModelSettings = {
  version: 0,
  updatedAt: null,
  football: DEFAULT_FOOTBALL_RULES,
  prop: DEFAULT_PROP_RULES,
  basketballTeam: DEFAULT_BASKETBALL_TEAM_RULES,
  calibration: { football: null, basketballTeam: null, basketballProp: null },
  segments: {},
};

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function cleanSegments(raw: any): Record<string, SegmentSettings> {
  const out: Record<string, SegmentSettings> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of Object.keys(raw).slice(0, 60)) {
    const s = raw[key];
    if (!s || typeof s !== "object") continue;
    const seg: SegmentSettings = {};
    if (typeof s.greenProb === "number" && Number.isFinite(s.greenProb)) seg.greenProb = clamp(s.greenProb, 0.5, 0.85);
    if (typeof s.leanProb === "number" && Number.isFinite(s.leanProb)) seg.leanProb = clamp(s.leanProb, 0.45, 0.75);
    if (s.calibration) { const c = cleanPlatt(s.calibration); if (c) seg.calibration = c; }
    if (Object.keys(seg).length) out[String(key).slice(0, 80)] = seg;
  }
  return out;
}
const num = (x: any, fallback: number, lo: number, hi: number) =>
  typeof x === "number" && Number.isFinite(x) ? clamp(x, lo, hi) : fallback;

function cleanPlatt(m: any): PlattModel | null {
  if (!m || typeof m !== "object") return null;
  const a = num(m.a, 1, 0.2, 2.5);
  const b = num(m.b, 0, -1.5, 1.5);
  return { a, b };
}

/** Merge a stored settings object onto defaults, clamping every knob to a safe range. */
export function normalizeSettings(raw: any): ModelSettings {
  const d = DEFAULT_SETTINGS;
  const f = raw?.football ?? {};
  const p = raw?.prop ?? {};
  const t = raw?.basketballTeam ?? {};
  const c = raw?.calibration ?? {};
  const football: FootballRuleSettings = {
    avoidProb: num(f.avoidProb, d.football.avoidProb, 0.05, 0.2),
    leanProb: num(f.leanProb, d.football.leanProb, 0.45, 0.7),
    greenProb: num(f.greenProb, d.football.greenProb, 0.5, 0.8),
    greenHistRate: num(f.greenHistRate, d.football.greenHistRate, 0.5, 0.7),
    greenConsistency: num(f.greenConsistency, d.football.greenConsistency, 40, 75),
    greenGapMax: num(f.greenGapMax, d.football.greenGapMax, 0.04, 0.2),
    trapGap: num(f.trapGap, d.football.trapGap, 0.08, 0.3),
  };
  const prop: PropRuleSettings = {
    avoidProb: num(p.avoidProb, d.prop.avoidProb, 0.05, 0.2),
    leanProb: num(p.leanProb, d.prop.leanProb, 0.45, 0.7),
    milestoneLeanProb: num(p.milestoneLeanProb, d.prop.milestoneLeanProb, 0.45, 0.7),
    greenProb: num(p.greenProb, d.prop.greenProb, 0.5, 0.8),
    greenHit: num(p.greenHit, d.prop.greenHit, 0.5, 0.7),
    greenConsistency: num(p.greenConsistency, d.prop.greenConsistency, 40, 75),
  };
  const basketballTeam: BasketballTeamSettings = {
    leanProb: num(t.leanProb, d.basketballTeam.leanProb, 0.45, 0.7),
    greenProb: num(t.greenProb, d.basketballTeam.greenProb, 0.5, 0.8),
    greenRate: num(t.greenRate, d.basketballTeam.greenRate, 0.45, 0.7),
    totalLeanProb: num(t.totalLeanProb, d.basketballTeam.totalLeanProb, 0.45, 0.7),
    totalGreenProb: num(t.totalGreenProb, d.basketballTeam.totalGreenProb, 0.5, 0.8),
    totalGreenRate: num(t.totalGreenRate, d.basketballTeam.totalGreenRate, 0.45, 0.7),
  };
  return {
    version: typeof raw?.version === "number" && Number.isFinite(raw.version) ? raw.version : 0,
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null,
    football,
    prop,
    basketballTeam,
    calibration: {
      football: cleanPlatt(c.football),
      basketballTeam: cleanPlatt(c.basketballTeam),
      basketballProp: cleanPlatt(c.basketballProp),
    },
    segments: cleanSegments(raw?.segments),
  };
}

export function segmentSettings(settings: ModelSettings, segmentKey: string): SegmentSettings | undefined {
  return settings.segments?.[segmentKey];
}

/** Bookmaker odds are comparison-only; independent model probabilities are returned unchanged. */
export function blendMarket(modelProb: number, _marketProb: number | null | undefined, _weight: number | null | undefined): number {
  return modelProb;
}

/** Calibrate a football raw probability under the active settings. */
export function calibrateFootball(rawProb: number, selectionKey: string, settings: ModelSettings, segmentKey?: string): number {
  const seg = segmentKey ? settings.segments?.[segmentKey] : undefined;
  const override = seg?.calibration ?? settings.calibration.football;
  if (override) return applyPlatt(override, rawProb);
  // Default totals calibration is plattCalibrate(p, intercept=0.3, slope=0.4).
  if (selectionKey === "over25" || selectionKey === "under25") return applyPlatt({ a: 0.4, b: 0.3 }, rawProb);
  return rawProb;
}

/** Calibrate a basketball team-market raw probability under the active settings. */
export function calibrateBasketballTeam(rawProb: number, settings: ModelSettings, segmentKey?: string): number {
  const seg = segmentKey ? settings.segments?.[segmentKey] : undefined;
  const override = seg?.calibration ?? settings.calibration.basketballTeam;
  return override ? applyPlatt(override, rawProb) : rawProb;
}

interface SettingsCache { db: D1Like; value: ModelSettings; at: number }
const CACHE_TTL_MS = 30_000;
let cache: SettingsCache | null = null;

export function resetSettingsCache(): void {
  cache = null;
}

/** Load the champion settings; any missing row or D1 error falls back to the shipped defaults. */
export async function loadSettings(db: D1Like | null | undefined): Promise<ModelSettings> {
  if (!db || typeof db.prepare !== "function") return DEFAULT_SETTINGS;
  if (cache && cache.db === db && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  try {
    const row = await db.prepare("SELECT value, version, updated_at FROM model_settings WHERE key = 'active'").first<any>();
    if (!row?.value) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(row.value);
    const settings = normalizeSettings({ ...parsed, version: row.version ?? parsed.version });
    cache = { db, value: settings, at: Date.now() };
    return settings;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(db: D1Like, settings: ModelSettings, updatedAt: string): Promise<ModelSettings> {
  const budget = await reserveD1WritesBudget(db, 1, { live: false, essential: true });
  if (!budget.allowed) throw new Error(`D1 write budget unavailable: ${budget.reason ?? "exhausted"}`);
  const next = normalizeSettings({ ...settings, updatedAt });
  const res = await db.prepare(
    "INSERT INTO model_settings (key, value, version, updated_at) VALUES ('active', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = excluded.version, updated_at = excluded.updated_at",
  ).bind(JSON.stringify(next), next.version, updatedAt).run();
  await reconcileD1WritesBudget(db, { reserved: 1, actual: rowsWrittenOf(res, 1), live: false, essential: true });
  cache = { db, value: next, at: Date.now() };
  return next;
}

export interface ExperimentRow {
  id: string;
  createdAt: string;
  settingsVersion: number;
  accepted: boolean;
  summary: string;
  detail: string;
}

export async function saveExperiment(db: D1Like, row: Omit<ExperimentRow, "createdAt"> & { createdAt?: string }): Promise<void> {
  const budget = await reserveD1WritesBudget(db, 1, { live: false, essential: true });
  if (!budget.allowed) throw new Error(`D1 write budget unavailable: ${budget.reason ?? "exhausted"}`);
  const createdAt = row.createdAt ?? new Date().toISOString();
  const res = await db.prepare(
    "INSERT OR REPLACE INTO model_experiments (id, created_at, settings_version, accepted, summary, detail) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(row.id, createdAt, row.settingsVersion, row.accepted ? 1 : 0, row.summary, row.detail).run();
  await reconcileD1WritesBudget(db, { reserved: 1, actual: rowsWrittenOf(res, 1), live: false, essential: true });
}

export async function recentExperiments(db: D1Like, limit = 20): Promise<ExperimentRow[]> {
  try {
    const res = await db.prepare("SELECT id, created_at, settings_version, accepted, summary, detail FROM model_experiments ORDER BY created_at DESC LIMIT ?").bind(limit).all<any>();
    return (res.results ?? []).map((r) => ({
      id: r.id, createdAt: r.created_at, settingsVersion: r.settings_version,
      accepted: !!r.accepted, summary: r.summary, detail: r.detail,
    }));
  } catch {
    return [];
  }
}
