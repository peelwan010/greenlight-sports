import type { LeagueKey, SportsBoard } from "./types";
import { getMlbBoard } from "./baseball";
import { getNhlBoard } from "./hockey";
import { getNflBoard } from "./nfl";
import { getTennisBoard } from "./tennis";

export const NEW_SPORT_KEYS: LeagueKey[] = ["nhl", "nfl", "mlb", "tennis"];

export function isNewSportKey(value: string): value is LeagueKey {
  return (NEW_SPORT_KEYS as string[]).includes(value);
}

export async function getSportBoard(sport: LeagueKey, opts: { force?: boolean; now?: Date } = {}): Promise<SportsBoard> {
  switch (sport) {
    case "mlb":
      return getMlbBoard(opts);
    case "nhl":
      return getNhlBoard(opts);
    case "nfl":
      return getNflBoard(opts);
    case "tennis":
      return getTennisBoard(opts);
  }
}

export * from "./types";
export { clearMlbCache } from "./baseball";
export { clearNhlCache } from "./hockey";
export { clearNflCache } from "./nfl";
export { clearTennisCache } from "./tennis";
