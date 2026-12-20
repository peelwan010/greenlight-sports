import { describe, expect, it } from "vitest";
import football from "../data/football.json";
import basketball from "../data/basketball.json";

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
});
