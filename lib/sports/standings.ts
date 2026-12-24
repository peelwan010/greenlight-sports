export interface TeamRate {
  id: string;
  name: string;
  pointsFor: number;
  pointsAgainst: number;
  games: number;
  winPct: number;
}

/** Normalise ESPN standings stats for leagues that expose pointsFor / pointsAgainst totals. */
export function parseTeamRates(payload: any): Map<string, TeamRate> {
  const out = new Map<string, TeamRate>();
  const visit = (node: any) => {
    const entries = node?.standings?.entries;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        const id = String(entry?.team?.id ?? "");
        if (!id) continue;
        const stats: any[] = entry?.stats ?? [];
        const get = (name: string) => {
          const v = stats.find((s) => s?.name === name)?.value;
          const n = typeof v === "number" ? v : Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const games = get("gamesPlayed") ?? (() => {
          const w = get("wins");
          const l = get("losses");
          const otl = (get("overtimeLosses") ?? get("otLosses") ?? 0) as number;
          const t = get("ties") ?? 0;
          return w !== null && l !== null ? w + l + otl + t : null;
        })();
        const pf = get("pointsFor");
        const pa = get("pointsAgainst");
        const winPct = get("winPercent");
        if (games && games > 0 && pf !== null && pa !== null) {
          out.set(id, {
            id,
            name: String(entry?.team?.displayName ?? ""),
            pointsFor: pf / games,
            pointsAgainst: pa / games,
            games,
            winPct: winPct ?? 0.5,
          });
        }
      }
    }
    for (const child of node?.children ?? []) visit(child);
  };
  visit(payload);
  return out;
}
