import { describe, expect, it } from "vitest";
import { decideRefresh } from "./refresh-gate.mjs";

const now = Date.parse("2026-12-25T15:00:00Z");
const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

describe("refresh gate", () => {
  it("skips when no match is live or near", () => {
    const payload = {
      football: { board: { fixtures: [{ kickoff: iso(-8 * 3600_000), statusState: "post" }, { kickoff: iso(9 * 3600_000), statusState: "pre" }] } },
      basketball: { board: { games: [] } },
    };
    const d = decideRefresh(payload, now);
    expect(d.refresh).toBe(false);
  });

  it("refreshes when a match is live", () => {
    const payload = { football: { board: { fixtures: [{ kickoff: iso(-3600_000), statusState: "in" }] } } };
    expect(decideRefresh(payload, now).refresh).toBe(true);
  });

  it("refreshes when a match starts within two hours", () => {
    const payload = { football: { board: { fixtures: [{ kickoff: iso(60 * 60_000), statusState: "pre" }] } } };
    expect(decideRefresh(payload, now).refresh).toBe(true);
  });

  it("refreshes when a match finished recently so it can settle", () => {
    const payload = { basketball: { board: { games: [{ kickoff: iso(-90 * 60_000), statusState: "post" }] } } };
    expect(decideRefresh(payload, now).refresh).toBe(true);
  });

  it("handles sports boards with a status object", () => {
    const payload = { sports: [{ games: [{ date: iso(30 * 60_000), status: { state: "pre" } }] }] };
    expect(decideRefresh(payload, now).refresh).toBe(true);
  });
});
