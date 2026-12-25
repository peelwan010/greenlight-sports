import type { PlayerMarket } from "./basketball";
import { loadKalshiNbaMarkets } from "./kalshi";
import { resolveLedgerDb } from "./ledger-store";
import { normPersonName, quoteAgeSec } from "./market-matching";
import { loadEvqbetNbaMarkets, loadUnabatedNbaMarkets } from "./odds-fallback";
import { loadProplineNbaMarkets } from "./propline";
import { addMiss, type MissReason, type SourceCoverage } from "./value-gaps";

export interface MergedNbaMarkets {
  markets: PlayerMarket[];
  fetchedAt: string | null;
  errors: string[];
  primary: string | null;
  sources: SourceCoverage[];
  missing: MissReason[];
}

function sourceCoverage(
  source: string,
  markets: PlayerMarket[],
  opts: { ok: boolean; error?: string | null; requests?: number; missing?: MissReason[]; ageSec?: number | null },
): SourceCoverage {
  const keys = new Set<string>();
  const players = new Set<string>();
  const games = new Set<string>();
  let liveCount = 0;
  for (const m of markets) {
    keys.add(`${normPersonName(m.playerName)}|${m.stat}|${m.line}`);
    if (m.playerName) players.add(normPersonName(m.playerName));
    if (m.matchId) games.add(m.matchId);
    if (m.isLive) liveCount += 1;
  }
  const missing = opts.missing ? opts.missing.map((m) => ({ ...m, examples: [...(m.examples ?? [])] })) : [];
  if (!opts.ok && opts.error) addMiss(missing, opts.error);
  return {
    source,
    sport: "basketball",
    ok: opts.ok,
    requests: opts.requests,
    marketsFound: markets.length,
    linesFound: keys.size,
    players: players.size,
    gamesCovered: games.size,
    missing,
    error: opts.error ?? null,
    ageSec: opts.ageSec ?? null,
    live: liveCount > 0,
  };
}

function ageFromMarkets(markets: PlayerMarket[], nowMs: number): number | null {
  let best: number | null = null;
  for (const m of markets) {
    const age = quoteAgeSec(m.providerTimestamp ?? m.retrievedAt, nowMs);
    if (age !== null && (best === null || age < best)) best = age;
  }
  return best;
}

function marketKey(m: PlayerMarket): string {
  return [
    normPersonName(m.playerName),
    m.stat,
    m.line,
    String(m.bookmaker ?? "").toLowerCase(),
    String(m.matchId ?? ""),
    m.eventHomeTeam ?? "",
    m.eventAwayTeam ?? "",
  ].join("|");
}

/** Merges every configured NBA player-prop source (all books, alternates, live flags when offered). */
export async function loadMergedNbaMarkets(force = false, nowMs: number = Date.now()): Promise<MergedNbaMarkets> {
  const db = await resolveLedgerDb().catch(() => null);
  const [propRes, kalshiRes] = await Promise.allSettled([
    loadProplineNbaMarkets(force, nowMs),
    loadKalshiNbaMarkets(force, nowMs),
  ]);
  const prop = propRes.status === "fulfilled" ? propRes.value : null;
  const kalshi = kalshiRes.status === "fulfilled" ? kalshiRes.value : null;

  const errors: string[] = [];
  const sources: SourceCoverage[] = [];
  const missing: MissReason[] = [];
  const sets: { source: string; markets: PlayerMarket[] }[] = [];

  if (propRes.status === "rejected") {
    errors.push(`PropLine chain: ${propRes.reason instanceof Error ? propRes.reason.message : "failed"}`);
  } else if (prop) {
    const provider = prop.provider ?? null;
    if (prop.error) errors.push(prop.error);
    if (provider === "PropLine") {
      sets.push({ source: "PropLine", markets: prop.markets });
      sources.push(
        sourceCoverage("PropLine", prop.markets, {
          ok: true,
          requests: 1,
          ageSec: ageFromMarkets(prop.markets, nowMs),
        }),
      );
    } else if (provider) {
      sets.push({ source: provider, markets: prop.markets });
    }
    if (provider !== "PropLine") {
      const propError = (prop.error ?? "").split(";").find((part) => /prop/i.test(part)) ?? prop.error ?? "PropLine returned no markets";
      if (/API key|paused|budget|guard|refused|no exact/i.test(propError)) {
        missing.push({ reason: "PropLine: unavailable or quota reached", count: 1, examples: [propError.slice(0, 160)] });
      }
      sources.push(sourceCoverage("PropLine", [], { ok: false, requests: 0, error: propError }));
    }
  }

  // When PropLine succeeded its loader did not call the fallbacks; fetch them now so sources merge instead of short-circuiting.
  if (prop?.provider === "PropLine") {
    const [evRes, unRes] = await Promise.allSettled([
      loadEvqbetNbaMarkets(db, nowMs, force, { liveActive: false, borrowLive: false }),
      loadUnabatedNbaMarkets(db, nowMs, force),
    ]);
    if (evRes.status === "fulfilled" && evRes.value.markets.length) {
      sets.push({ source: "EvqBet", markets: evRes.value.markets });
      sources.push(sourceCoverage("EvqBet", evRes.value.markets, { ok: true, ageSec: ageFromMarkets(evRes.value.markets, nowMs) }));
    } else {
      const err =
        evRes.status === "rejected"
          ? evRes.reason instanceof Error ? evRes.reason.message : "failed"
          : evRes.value.error ?? "no NBA player markets returned";
      sources.push(sourceCoverage("EvqBet", [], { ok: false, error: err }));
    }
    if (unRes.status === "fulfilled" && unRes.value.markets.length) {
      sets.push({ source: "Unabated", markets: unRes.value.markets });
      sources.push(sourceCoverage("Unabated", unRes.value.markets, { ok: true, ageSec: ageFromMarkets(unRes.value.markets, nowMs) }));
    } else {
      const err =
        unRes.status === "rejected"
          ? unRes.reason instanceof Error ? unRes.reason.message : "failed"
          : unRes.value.error ?? "no NBA player markets returned";
      sources.push(sourceCoverage("Unabated", [], { ok: false, error: err }));
    }
  } else if (prop?.provider === "EvqBet") {
    sources.push(sourceCoverage("EvqBet", prop.markets, { ok: true, ageSec: ageFromMarkets(prop.markets, nowMs) }));
  } else if (prop?.provider === "Unabated") {
    sources.push(sourceCoverage("Unabated", prop.markets, { ok: true, ageSec: ageFromMarkets(prop.markets, nowMs) }));
  }

  if (kalshiRes.status === "rejected") {
    const err = kalshiRes.reason instanceof Error ? kalshiRes.reason.message : "failed";
    errors.push(`Kalshi: ${err}`);
    sources.push(sourceCoverage("Kalshi", [], { ok: false, error: err }));
  } else if (kalshi) {
    sets.push({ source: "Kalshi", markets: kalshi.markets });
    const kalshiMissing: MissReason[] = [];
    for (const [reason, count] of Object.entries(kalshi.diagnostics.skipped)) addMiss(kalshiMissing, reason, undefined);
    // addMiss increments once, so top up counts beyond the first.
    for (const item of kalshiMissing) {
      const total = kalshi.diagnostics.skipped[item.reason] ?? item.count;
      item.count = total;
    }
    sources.push(
      sourceCoverage("Kalshi", kalshi.markets, {
        ok: !kalshi.diagnostics.error,
        error: kalshi.diagnostics.error,
        requests: kalshi.diagnostics.requests,
        missing: kalshiMissing,
        ageSec: ageFromMarkets(kalshi.markets, nowMs),
      }),
    );
    for (const item of kalshiMissing) missing.push({ ...item, examples: [...(item.examples ?? [])] });
  }

  const seen = new Set<string>();
  const markets: PlayerMarket[] = [];
  for (const set of sets) {
    for (const m of set.markets) {
      const key = marketKey(m);
      if (seen.has(key)) continue;
      seen.add(key);
      markets.push({ ...m, source: m.source || set.source });
    }
  }
  markets.sort((a, b) => {
    if (Boolean(a.isLive) !== Boolean(b.isLive)) return a.isLive ? -1 : 1;
    return a.playerName.localeCompare(b.playerName) || a.stat.localeCompare(b.stat) || a.line - b.line;
  });

  const primary =
    prop?.provider ??
    (markets.some((m) => m.source === "PropLine") ? "PropLine" : kalshi?.markets.length ? "Kalshi" : markets.length ? markets[0].source ?? null : null);
  const fetchedAt = prop?.fetchedAt ?? kalshi?.retrievedAt ?? null;
  return { markets, fetchedAt, errors, primary, sources, missing };
}
