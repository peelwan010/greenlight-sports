import { describe, expect, it } from "vitest";
import { parseStatmusePlayerStats, parseStatmuseScore, statmuseDateSlug, statmusePlayerNameFromLabel, statmuseSlug } from "./statmuse";

describe("StatMuse fallback parsing", () => {
  it("parses basketball score titles into home and away scores", () => {
    expect(parseStatmuseScore("Lakers 114-106 Nuggets (Dec 19, 2026) | StatMuse", "Denver Nuggets", "Los Angeles Lakers")).toEqual({
      homeScore: 106,
      awayScore: 114,
    });
  });

  it("parses football score titles including short-name sides", () => {
    expect(parseStatmuseScore("Liverpool 2-1 Tottenham Hotspur (Dec 19, 2026) | StatMuse", "Liverpool", "Tottenham")).toEqual({
      homeScore: 2,
      awayScore: 1,
    });
  });

  it("returns null when the title has no score", () => {
    expect(parseStatmuseScore("Arsenal vs Chelsea (Dec 19, 2026) | StatMuse", "Arsenal", "Chelsea")).toBeNull();
  });

  it("parses single-game player stat lines", () => {
    expect(parseStatmusePlayerStats("Nikola Jokić averaged 18.0 points, 7.0 assists and 4.0 rebounds in 1 game against the Lakers yesterday.")).toEqual({
      pts: 18,
      reb: 4,
      ast: 7,
      tpm: null,
    });
  });

  it("rejects multi-game averages", () => {
    expect(parseStatmusePlayerStats("Nikola Jokić averaged 18.0 points, 7.0 assists and 4.0 rebounds in 3 games against the Lakers.")).toBeNull();
  });

  it("extracts the player name from a prop label", () => {
    expect(statmusePlayerNameFromLabel("Nikola Jokić over 20.5 Points")).toBe("Nikola Jokić");
    expect(statmusePlayerNameFromLabel("Anthony Edwards under 2.5 Threes")).toBe("Anthony Edwards");
  });

  it("builds slugs and US-date slugs", () => {
    expect(statmuseSlug("Nikola Jokić")).toBe("nikola-jokic");
    expect(statmuseDateSlug("2026-12-20T02:00:00.000Z", "America/New_York")).toBe("december-19-2026");
  });
});
