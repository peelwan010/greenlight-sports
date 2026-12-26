import { describe, it, expect } from "vitest";
import { resolveRawProvider } from "./provider-raw";

describe("resolveRawProvider", () => {
  it("adds the provider secret header for allowlisted hosts", () => {
    const pl = resolveRawProvider("https://api.prop-line.com/v1/sports/basketball_nba/odds", { PROPLINE_API_KEY: "k1" });
    expect("headers" in pl && pl.headers["X-API-Key"]).toBe("k1");
    const ev = resolveRawProvider("https://evqbet.com/api/player-props?sport=nba", { EVQBET_API_KEY: "k2" });
    expect("headers" in ev && ev.headers.Authorization).toBe("Bearer k2");
    const un = resolveRawProvider("https://data.unabated.com/v1/props", { UNABATED_API_KEY: "k3" });
    expect("headers" in un && un.headers["X-Api-Key"]).toBe("k3");
  });

  it("rejects non-https, unknown hosts and invalid urls", () => {
    expect(resolveRawProvider("http://evqbet.com/x", { EVQBET_API_KEY: "k" })).toMatchObject({ status: 400 });
    expect(resolveRawProvider("https://example.com/x", { EVQBET_API_KEY: "k" })).toMatchObject({ status: 400 });
    expect(resolveRawProvider("not a url", {})).toMatchObject({ status: 400 });
  });

  it("reports a missing key as unavailable", () => {
    expect(resolveRawProvider("https://evqbet.com/x", {})).toMatchObject({ status: 503 });
  });
});
