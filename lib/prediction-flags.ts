export const INVALID_BASKETBALL_SPREAD_REASON = "inverted-basketball-spread-sign";
/** Deploy time of the spread-sign fix: earlier basketball spreads used the inverted home spread sign. */
export const INVALID_BASKETBALL_SPREAD_CUTOFF = "2026-12-25T18:15:00.000Z";

export interface FlaggablePrediction {
  sport?: string | null;
  marketGroup?: string | null;
  selectionKey?: string | null;
  predictedAt?: string | null;
  invalidReason?: string | null;
}

export function isInvalidPrediction(row: FlaggablePrediction): boolean {
  if (row.invalidReason) return true;
  if (row.sport !== "basketball" || row.marketGroup !== "Spread") return false;
  return typeof row.predictedAt === "string" && row.predictedAt < INVALID_BASKETBALL_SPREAD_CUTOFF;
}

export function invalidReasonFor(row: FlaggablePrediction): string | null {
  if (row.invalidReason) return row.invalidReason;
  return isInvalidPrediction(row) ? INVALID_BASKETBALL_SPREAD_REASON : null;
}

/** SQL condition keeping flagged predictions out of accuracy, calibration and training queries. */
export function excludeInvalidPredictionsSql(alias = ""): string {
  const p = alias ? `${alias}.` : "";
  return `NOT (${p}sport = 'basketball' AND ${p}market_group = 'Spread' AND ${p}predicted_at < '${INVALID_BASKETBALL_SPREAD_CUTOFF}')`;
}
