import { availabilityWeight, type AvailabilityStatus, type TeamIntel } from "./intel";
import { clamp, mean } from "./math";
import { roleBeneficiaryWeights } from "./market-edges";

export type GapStat = "pts" | "reb" | "ast" | "tpm" | "pra";

export const GAP_STATS: GapStat[] = ["pts", "reb", "ast", "tpm", "pra"];

const STAT_LABEL: Record<GapStat, string> = {
  pts: "points",
  reb: "rebounds",
  ast: "assists",
  tpm: "threes",
  pra: "points + rebounds + assists",
};

const STAT_FLOOR: Record<GapStat, number> = { pts: 4, reb: 2, ast: 1.5, tpm: 0.5, pra: 8 };
const STAT_GENERIC: Record<GapStat, number> = { pts: 0.2, reb: 0.12, ast: 0.16, tpm: 0.1, pra: 0.18 };

export interface GapMissing {
  id: string;
  name: string;
  status: AvailabilityStatus;
  weight: number;
  min: number;
  ppg: number;
}

export interface GapContribution {
  name: string;
  status: AvailabilityStatus;
  weight: number;
  stat: GapStat;
  nWithout: number;
  withMean: number;
  withoutMean: number;
  empiricalDelta: number;
  genericDelta: number;
  delta: number;
}

export interface GapProfile {
  missing: GapMissing[];
  factors: Record<GapStat, number>;
  minuteFactor: number;
  contributions: GapContribution[];
  withoutLogs: any[][];
}

export function logStat(row: any[], stat: string): number {
  const pts = Number(row?.[3]) || 0;
  const reb = Number(row?.[4]) || 0;
  const ast = Number(row?.[5]) || 0;
  const tpm = Number(row?.[6]) || 0;
  const stl = Number(row?.[7]) || 0;
  const blk = Number(row?.[8]) || 0;
  const to = Number(row?.[9]) || 0;
  if (stat === "pts") return pts;
  if (stat === "reb") return reb;
  if (stat === "ast") return ast;
  if (stat === "tpm") return tpm;
  if (stat === "stl") return stl;
  if (stat === "blk") return blk;
  if (stat === "to") return to;
  if (stat === "pr") return pts + reb;
  if (stat === "pa") return pts + ast;
  if (stat === "ra") return reb + ast;
  if (stat === "stlblk") return stl + blk;
  return pts + reb + ast;
}

function logDate(row: any[]): string {
  return String(row?.[0] ?? "").slice(0, 10);
}

function samePerson(a: { id?: string | number; name?: string }, b: { id?: string | number; name?: string }) {
  return String(a.id ?? "") === String(b.id ?? "") || String(a.name ?? "").toLowerCase() === String(b.name ?? "").toLowerCase();
}

function splitWithout(player: any, teammate: any, stat: GapStat) {
  const logs: any[][] = Array.isArray(player?.logs26) ? player.logs26 : [];
  const mateLogs: any[][] = Array.isArray(teammate?.logs26) ? teammate.logs26 : [];
  if (logs.length < 6 || mateLogs.length < 6) return null;
  const mateDates = new Set(mateLogs.map(logDate));
  const withRows = logs.filter((r) => mateDates.has(logDate(r)));
  const withoutRows = logs.filter((r) => !mateDates.has(logDate(r)));
  if (withRows.length < 4 || withoutRows.length < 2) return null;
  const withMean = mean(withRows.map((r) => logStat(r, stat)));
  const withoutMean = mean(withoutRows.map((r) => logStat(r, stat)));
  return { withMean, withoutMean, nWithout: withoutRows.length, nWith: withRows.length };
}

function currentMissing(teamIntel: TeamIntel, roster: any[], player: any): GapMissing[] {
  const missing: GapMissing[] = [];
  for (const injury of teamIntel.injuries) {
    const weight = availabilityWeight(injury.status);
    if (weight < 0.5) continue;
    if (samePerson(injury, player)) continue;
    const teammate = roster.find((p) => p.team === player.team && samePerson(p, injury));
    if (!teammate) continue;
    if ((Number(teammate.min) || 0) < 16 && (Number(teammate.ppg) || 0) < 10) continue;
    missing.push({
      id: String(teammate.id),
      name: String(teammate.name),
      status: injury.status,
      weight,
      min: Number(teammate.min) || 0,
      ppg: Number(teammate.ppg) || 0,
    });
  }
  return missing;
}

export function computeGapProfile(player: any, roster: any[], teamIntel: TeamIntel): GapProfile {
  const missing = currentMissing(teamIntel, roster, player);
  const factors: Record<GapStat, number> = { pts: 1, reb: 1, ast: 1, tpm: 1, pra: 1 };
  const contributions: GapContribution[] = [];
  const empty: GapProfile = { missing, factors, minuteFactor: 1, contributions, withoutLogs: [] };
  if (!missing.length) return empty;
  if ((Number(player.min) || 0) < 12 && (Number(player.ppg) || 0) < 7) {
    return { missing: [], factors, minuteFactor: 1, contributions, withoutLogs: [] };
  }

  const playerMin = Number(player.min) || 1;
  const playerRole = clamp(playerMin / 28, 0.45, 1.15);
  const missingPlayers = missing
    .map((m) => roster.find((p) => p.team === player.team && String(p.id) === m.id))
    .filter(Boolean) as any[];

  for (const m of missing) {
    const teammate = roster.find((p) => p.team === player.team && String(p.id) === m.id);
    if (!teammate) continue;
    const draw = clamp(m.ppg / 20, 0.35, 1.5) * clamp(m.min / 32, 0.45, 1.2) * playerRole;
    const roleWeights = roleBeneficiaryWeights(teammate, player);
    for (const stat of GAP_STATS) {
      const split = splitWithout(player, teammate, stat);
      const empiricalDelta = split
        ? clamp(((split.withoutMean - split.withMean) / Math.max(split.withMean, STAT_FLOOR[stat])) * (split.nWithout / (split.nWithout + 4)), -0.2, 0.55)
        : 0;
      // Role share: a guard inherits assists/threes, a big inherits rebounds, wings inherit scoring.
      const roleWeight = stat === "pra" ? (roleWeights.pts + roleWeights.reb + roleWeights.ast) / 3 : roleWeights[stat];
      // Measured with/without splits dominate; the generic role bump only supplements them (or carries the estimate when the sample is too small).
      const genericDelta = (split ? 0.3 : 1) * STAT_GENERIC[stat] * draw * roleWeight;
      const delta = clamp(m.weight * (genericDelta + empiricalDelta), -0.15, 0.4);
      factors[stat] += delta;
      contributions.push({
        name: m.name,
        status: m.status,
        weight: m.weight,
        stat,
        nWithout: split?.nWithout ?? 0,
        withMean: split?.withMean ?? 0,
        withoutMean: split?.withoutMean ?? 0,
        empiricalDelta,
        genericDelta,
        delta,
      });
    }
  }

  for (const stat of GAP_STATS) factors[stat] = clamp(factors[stat], 0.85, 1.5);

  let minuteFactor = 1;
  for (const m of missing) {
    const teammate = roster.find((p) => p.team === player.team && String(p.id) === m.id);
    if (!teammate) continue;
    const split = splitWithout(player, teammate, "pts");
    if (!split) continue;
    const mateDates = new Set((teammate.logs26 ?? []).map(logDate));
    const playerLogs: any[][] = player.logs26 ?? [];
    const withMins = playerLogs.filter((r) => mateDates.has(logDate(r))).map((r) => Number(r[2]) || 0);
    const withoutMins = playerLogs.filter((r) => !mateDates.has(logDate(r))).map((r) => Number(r[2]) || 0);
    if (withMins.length < 4 || withoutMins.length < 2) continue;
    const base = mean(withMins);
    if (base <= 0) continue;
    const raw = (mean(withoutMins) - base) / base;
    const shrunk = clamp(raw * (withoutMins.length / (withoutMins.length + 4)), -0.1, 0.3);
    minuteFactor += m.weight * shrunk;
  }
  minuteFactor = clamp(minuteFactor, 0.9, 1.35);

  const withoutDates = new Set<string>();
  for (const teammate of missingPlayers) {
    const mateDates = new Set((teammate.logs26 ?? []).map(logDate));
    if (mateDates.size < 6) continue;
    for (const row of player.logs26 ?? []) {
      if (!mateDates.has(logDate(row))) withoutDates.add(logDate(row));
    }
  }
  const withoutLogs = (player.logs26 ?? []).filter((r: any[]) => withoutDates.has(logDate(r)));

  return { missing, factors, minuteFactor, contributions, withoutLogs };
}

export function gapNote(profile: GapProfile, stat: GapStat, playerName: string): string {
  const list = profile.contributions.filter((c) => c.stat === stat && c.delta > 0.008).sort((a, b) => b.delta - a.delta);
  if (!list.length) return "";
  const parts = list.slice(0, 2).map((c) => {
    const status = c.status === "out" ? "out" : c.status === "doubtful" ? "doubtful" : "questionable";
    if (c.nWithout >= 2 && c.withMean > 0) {
      const pctChange = Math.round(((c.withoutMean - c.withMean) / c.withMean) * 100);
      return `${c.name} is ${status}; ${playerName} averaged ${c.withoutMean.toFixed(1)} ${STAT_LABEL[stat]} in the ${c.nWithout} game${c.nWithout === 1 ? "" : "s"} ${c.name} missed vs ${c.withMean.toFixed(1)} with ${c.name} (${pctChange >= 0 ? "+" : ""}${pctChange}%).`;
    }
    return `${c.name} is ${status} (${c.weight === 1 ? "full" : `${Math.round(c.weight * 100)}%`} weight) — their ${STAT_LABEL[stat]} role has to be absorbed.`;
  });
  return `${parts.join(" ")} Tonight's projection is raised ${Math.round((profile.factors[stat] - 1) * 100)}% for this gap.`;
}
