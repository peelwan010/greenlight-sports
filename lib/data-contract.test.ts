import { describe, expect, it } from "vitest";
import football from "../data/football.json";
import basketball from "../data/basketball.json";
import { COMPETITIONS, competitionById, competitionByEspn, fixtureCompetitions, predictionCompetitions } from "./competitions";

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

describe("bundled prediction data contract", () => {
  it("football.json carries ratings, profiles and valid timestamps", () => {
    const data = football as any;
    expect(Number.isNaN(Date.parse(data.generatedAt))).toBe(false);
    expect(data.ratingsThrough).toMatch(isoDate);
    expect(Object.keys(data.teams ?? {}).length).toBeGreaterThanOrEqual(80);
    expect(Object.keys(data.leagues ?? {}).length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(data.profiles ?? {}).length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(data.models ?? {}).length).toBeGreaterThanOrEqual(1);
  });

  it("basketball.json carries ratings, player averages and valid timestamps", () => {
    const data = basketball as any;
    expect(Number.isNaN(Date.parse(data.generatedAt))).toBe(false);
    expect(data.ratingsThrough).toMatch(isoDate);
    expect(Object.keys(data.teams ?? {}).length).toBeGreaterThanOrEqual(28);
    expect(Object.keys(data.players ?? {}).length).toBeGreaterThanOrEqual(300);
    expect(Object.keys(data.stdLines ?? {}).length).toBeGreaterThanOrEqual(4);
  });

  it("competition registry covers the model leagues and cup/international competitions", () => {
    const ids = COMPETITIONS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const espnIds = COMPETITIONS.map((c) => c.espn).filter(Boolean);
    expect(new Set(espnIds).size).toBe(espnIds.length);
    for (const league of ["eng.1", "esp.1", "ita.1", "ger.1", "fra.1", "ned.1", "por.1", "eng.2"]) {
      expect(competitionByEspn(league)).toMatchObject({ fixtureSupported: true, predictionSupported: true });
    }
    for (const cup of ["uefa.champions", "eng.fa", "esp.copa_del_rey", "ita.coppa_italia", "fifa.world"]) {
      expect(competitionByEspn(cup)).toMatchObject({ fixtureSupported: true, predictionSupported: true });
    }
    expect(competitionById("ita.super_cup")).toMatchObject({ espn: "ita.super_cup", fixtureSupported: true, predictionSupported: true });
    expect(predictionCompetitions().map((c) => c.id)).toHaveLength(fixtureCompetitions().length);
    expect(fixtureCompetitions().every((c) => c.espn !== null && c.predictionSupported)).toBe(true);
    expect(competitionById("por.taca_de_portugal")).toMatchObject({ espn: null, fixtureSupported: false, predictionSupported: false });
  });
});
