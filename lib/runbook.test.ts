import { describe, expect, it } from "vitest";
import { cleanKeyDates, daysUntil, expiryStatus } from "./runbook";

const NOW = Date.parse("2026-12-24T13:00:00Z");

describe("operations runbook helpers", () => {
  it("cleans stored key dates and rejects malformed values", () => {
    expect(cleanKeyDates({ cloudflare: "2027-01-05", propline: "bad", extra: "x" })).toEqual({ cloudflare: "2027-01-05", propline: "" });
    expect(cleanKeyDates(null)).toEqual({ cloudflare: "", propline: "" });
  });

  it("counts calendar days and picks the nearest key expiry", () => {
    expect(daysUntil("2026-12-24", NOW)).toBe(0);
    expect(daysUntil("2027-01-07", NOW)).toBe(14);
    expect(daysUntil("2026-12-23", NOW)).toBe(-1);

    const none = expiryStatus({ cloudflare: "", propline: "" }, NOW);
    expect(none).toMatchObject({ key: null, tone: "info" });

    const warn = expiryStatus({ cloudflare: "2027-02-01", propline: "2027-01-07" }, NOW);
    expect(warn).toMatchObject({ key: "propline", days: 14, tone: "warn" });

    const ok = expiryStatus({ cloudflare: "2027-02-01", propline: "2027-01-20" }, NOW);
    expect(ok.tone).toBe("ok");

    const expired = expiryStatus({ cloudflare: "2026-12-20", propline: "" }, NOW);
    expect(expired).toMatchObject({ key: "cloudflare", days: -4, tone: "error" });
  });
});
