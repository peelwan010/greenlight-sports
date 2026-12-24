import type { LeagueKey, SportsBoard } from "./types";
import { getMlbBoard } from "./baseball";
import { getTennisBoard } from "./tennis";

export const NEW_SPORT_KEYS: LeagueKey[] = ["mlb", "tennis"];

export function isNewSportKey(value: string): value is LeagueKey {
  return (NEW_SPORT_KEYS as string[]).includes(value);
}

export async function getSportBoard(sport: LeagueKey, opts: { force?: boolean; now?: Date; ignoreSwitch?: boolean } = {}): Promise<SportsBoard> {
  switch (sport) {
    case "mlb":
      return getMlbBoard(opts);
    case "tennis":
      return getTennisBoard(opts);
  }
}

export * from "./types";
export { clearMlbCache } from "./baseball";
export { clearTennisCache } from "./tennis";
