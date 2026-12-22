import { clamp } from "./math";

export type ProjectionStatus = "pregame" | "live" | "limited" | "unavailable";

export const PROJECTION_STATUS_LABEL: Record<ProjectionStatus, string> = {
  pregame: "Pregame estimate",
  live: "Live estimate",
  limited: "Limited information",
  unavailable: "Unavailable",
};

export interface PlayerProjectionSummary {
  status: ProjectionStatus;
  statusLabel: string;
  minutes: number;
  pts: number;
  reb: number;
  ast: number;
  pra: number;
  praSd: number;
  gamesUsed: number;
  confidence: "high" | "medium" | "low";
  basis: string;
  opponentFactor: number;
}

export interface PregameProjectionOptions {
  oppAbbr?: string;
  /** Opponent points-allowed multiplier relative to league average (1 = average). */
  oppDefFactor?: number;
  /** Combined pace multiplier relative to league average (1 = average). */
  paceFactor?: number;
  /** Minutes removed from the team rotation that are expected to go to this player. */
  minuteShift?: number;
  /** Per-stat multipliers for expected teammate absences / usage changes. */
  usageFactor?: { pts?: number; reb?: number; ast?: number };
}

type LogRow = [string, string, number, number, number, number, ...number[]];

function cleanLogs(player: any): LogRow[] {
  return ((player?.logs26 ?? []) as any[]).filter(
    (r): r is LogRow => Array.isArray(r) && Number.isFinite(Number(r[2])) && Number(r[2]) > 0,
  );
}

function weightedStats(rows: LogRow[]) {
  const recent = rows.slice(-20);
  const n = recent.length;
  let sw = 0;
  let min = 0;
  let pts = 0;
  let reb = 0;
  let ast = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.exp(-(n - 1 - i) / 8);
    const r = recent[i];
    sw += w;
    min += w * Number(r[2]);
    pts += w * Number(r[3]);
    reb += w * Number(r[4]);
    ast += w * Number(r[5]);
  }
  if (sw <= 0) return null;
  const mean = (pred: (r: LogRow) => number) => recent.reduce((a, r) => a + pred(r), 0) / n;
  const variance = (pred: (r: LogRow) => number, m: number) => recent.reduce((a, r) => a + (pred(r) - m) ** 2, 0) / Math.max(1, n - 1);
  const mp = mean((r) => Number(r[3]));
  const mr = mean((r) => Number(r[4]));
  const ma = mean((r) => Number(r[5]));
  const cov = (a: (r: LogRow) => number, ma0: number, b: (r: LogRow) => number, mb0: number) =>
    recent.reduce((acc, r) => acc + (a(r) - ma0) * (b(r) - mb0), 0) / Math.max(1, n - 1);
  const vP = variance((r) => Number(r[3]), mp);
  const vR = variance((r) => Number(r[4]), mr);
  const vA = variance((r) => Number(r[5]), ma);
  const vPra = vP + vR + vA + 2 * (cov((r) => Number(r[3]), mp, (r) => Number(r[4]), mr) + cov((r) => Number(r[3]), mp, (r) => Number(r[5]), ma) + cov((r) => Number(r[4]), mr, (r) => Number(r[5]), ma));
  return { n, min: min / sw, pts: pts / sw, reb: reb / sw, ast: ast / sw, sdPra: Math.sqrt(Math.max(1, vPra)) };
}

/**
 * Pregame player projection from stored game logs, opponent defense, pace and expected rotation changes.
 * Clearly labelled as a model estimate; it is never a bookmaker line.
 */
export function projectPlayerPregame(player: any, opts: PregameProjectionOptions = {}): PlayerProjectionSummary {
  const rows = cleanLogs(player);
  const seasonMin = Number(player?.min) || 0;
  const seasonPts = Number(player?.ppg) || 0;
  const seasonReb = Number(player?.rpg) || 0;
  const seasonAst = Number(player?.apg) || 0;
  const oppDef = Number.isFinite(opts.oppDefFactor) ? clamp(opts.oppDefFactor as number, 0.85, 1.15) : 1;
  const pace = Number.isFinite(opts.paceFactor) ? clamp(opts.paceFactor as number, 0.9, 1.1) : 1;
  const minuteShift = clamp(opts.minuteShift ?? 0, -8, 10);
  const usage = opts.usageFactor ?? {};

  if (!rows.length) {
    if (seasonMin > 0 && (seasonPts + seasonReb + seasonAst) > 0) {
      const minutes = clamp(seasonMin + minuteShift, 4, 40);
      const scale = minutes / seasonMin;
      const pts = seasonPts * scale * pace * oppDef * (usage.pts ?? 1);
      const reb = seasonReb * scale * pace * (usage.reb ?? 1);
      const ast = seasonAst * scale * pace * (usage.ast ?? 1);
      const pra = pts + reb + ast;
      return {
        status: "limited",
        statusLabel: PROJECTION_STATUS_LABEL.limited,
        minutes,
        pts,
        reb,
        ast,
        pra,
        praSd: Math.max(4, Math.sqrt(pra * 2.2)),
        gamesUsed: 0,
        confidence: "low",
        basis: "Season averages only — no recent game logs stored.",
        opponentFactor: oppDef,
      };
    }
    return {
      status: "unavailable",
      statusLabel: PROJECTION_STATUS_LABEL.unavailable,
      minutes: 0,
      pts: 0,
      reb: 0,
      ast: 0,
      pra: 0,
      praSd: 0,
      gamesUsed: 0,
      confidence: "low",
      basis: "No stored minutes or game logs for this player.",
      opponentFactor: oppDef,
    };
  }

  const w = weightedStats(rows)!;
  const baseMin = seasonMin > 0 ? w.min * 0.65 + seasonMin * 0.35 : w.min;
  const minutes = clamp(baseMin + minuteShift, 4, 40);
  const minuteScale = baseMin > 0 ? minutes / baseMin : 1;
  const perMin = (value: number) => (w.min > 0 ? value / w.min : 0);
  const pts = perMin(w.pts) * minutes * pace * oppDef * (usage.pts ?? 1);
  const reb = perMin(w.reb) * minutes * pace * (usage.reb ?? 1);
  const ast = perMin(w.ast) * minutes * pace * (usage.ast ?? 1);
  const pra = pts + reb + ast;
  // Correlations measured from the player's own recent points/rebounds/assists logs.
  const praSd = clamp(w.sdPra * Math.abs(minuteScale) * pace, 2.5, 30);
  const limited = w.n < 4;
  const confidence: "high" | "medium" | "low" = limited ? "low" : w.n >= 10 && minutes >= 22 ? "high" : "medium";
  return {
    status: limited ? "limited" : "pregame",
    statusLabel: limited ? PROJECTION_STATUS_LABEL.limited : PROJECTION_STATUS_LABEL.pregame,
    minutes,
    pts,
    reb,
    ast,
    pra,
    praSd,
    gamesUsed: w.n,
    confidence,
    basis: `${w.n} recent games${opts.oppAbbr ? ` vs ${opts.oppAbbr}` : ""}, minutes ${minutes.toFixed(1)}, pace ${pace.toFixed(2)}, opponent defense ${oppDef.toFixed(2)}${minuteShift ? `, rotation shift ${minuteShift > 0 ? "+" : ""}${minuteShift.toFixed(1)} min` : ""}.`,
    opponentFactor: oppDef,
  };
}

/** Normalises a model projection to the 0-100 scale used by the prop model. */
export function praOverProbability(projection: PlayerProjectionSummary, line: number): number {
  if (projection.praSd <= 0) return 0;
  const z = (line - projection.pra) / projection.praSd;
  // Normal CDF approximation.
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const cdf = 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  const std = z >= 0 ? cdf : 1 - cdf;
  return clamp(1 - std, 0.01, 0.99);
}
