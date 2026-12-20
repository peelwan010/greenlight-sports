export interface TipLike {
  verdict?: string | null;
}

/** A tip only counts toward the win/loss record when it is a Strong (high-confidence) pick. */
export function isStrongTip(tip: TipLike): boolean {
  return tip.verdict === "green";
}

/** Filter a tip list down to the Strong picks used for hit rate and won/lost totals. */
export function strongTips<T extends TipLike>(tips: T[]): T[] {
  return tips.filter(isStrongTip);
}
