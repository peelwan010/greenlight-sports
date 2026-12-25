import type { FootballBoard, Selection } from "./football";
import type { BasketballBoard, BballGame, PropPick } from "./basketball";
import type { LeagueKey, MarketQuote, PickRecommendation, SportsBoard, SportsGame } from "./sports/types";
import { sportsSelectionKey, type SportsSelectionKey } from "./ledger";
import { evaluateOpportunity, rankOpportunities, TOP_MARKET_LABEL, type Opportunity, type OpportunitySport, type Reliability, type TopMarket, type TopMarketMostLikely, type TopMarketStatus, type TopMarketWatchlist } from "./decision";
import { fairOdds } from "./odds";
import { staleLineSignal } from "./market-edges";
import { calibratedSportsProb, type SportsCalibrationMap } from "./sports/calibration";
import { trustForGroup, type ModelGovernorReport } from "./model-governor";

const FOOTBALL_MAIN_GROUPS = new Set(["Match result", "Total goals", "Both teams to score", "Handicap", "Double chance"]);
const FOOTBALL_VALIDATED = new Set(["home", "draw", "away"]);
const FOOTBALL_WEAK = new Set(["over25", "under25"]);

function footballReliability(s: Selection): Reliability {
  const n = s.hist?.n ?? null;
  const rate = s.hist?.rate ?? null;
  if (FOOTBALL_VALIDATED.has(s.key)) {
    return { level: "validated", label: "own rating model, checked on past matches", n, hitRate: rate };
  }
  if (FOOTBALL_WEAK.has(s.key)) {
    return { level: "weak", label: "goals model, checked on past matches", n, hitRate: rate };
  }
  if (n !== null && n >= 50 && FOOTBALL_MAIN_GROUPS.has(s.group)) {
    return { level: "weak", label: "market checked on past matches", n, hitRate: rate };
  }
  return { level: "untested", label: "no past-results record yet", n, hitRate: rate };
}

function footballOpp(board: FootballBoard, fixture: FootballBoard["fixtures"][number], s: Selection, now: Date, modelTrust = 1): Opportunity {
  const hasRatings = !fixture.home.missing && !fixture.away.missing;
  const flags: string[] = [];
  if (footballReliability(s).level === "untested") flags.push("untested-market");
  if (!hasRatings) flags.push("missing-ratings");
  if (s.bestOdds !== null) {
    const movement = s.movementDelta ?? null;
    flags.push(...staleLineSignal({
      quoteAgeMin: null,
      gapApplied: false,
      modelEdge: s.calibratedProb - 1 / s.bestOdds,
      movementDelta: movement,
    }).flags);
  }
  const timestamp = board.fetchedAt ?? null;
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, original: s.bestOriginal, noVigProb: s.bestNoVigProb, timestamp, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, original: null, noVigProb: null, timestamp, opening: s.openingOdds } : null);
  const dataQuality = hasRatings ? 1 : 0.6;
  return evaluateOpportunity({
    id: `fb:${fixture.id}:${s.key}`,
    sport: "football",
    league: fixture.league,
    kickoff: fixture.kickoff,
    match: `${fixture.home.name} vs ${fixture.away.name}`,
    market: s.group,
    selection: s.label,
    rawProb: s.prob,
    calibratedProb: s.calibratedProb,
    quote,
    reliability: footballReliability(s),
    dataQuality,
    flags,
    modelTrust,
  }, now);
}

function basketballMarketOpp(
  game: BballGame,
  s: Selection,
  reliability: Reliability,
  flags: string[] = [],
  dataQuality = 1,
  timestamp: string | null = null,
  now: Date = new Date(),
  modelTrust = 1,
): Opportunity {
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, original: s.bestOriginal, noVigProb: s.bestNoVigProb, timestamp, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, original: null, noVigProb: null, timestamp, opening: s.openingOdds } : null);
  return evaluateOpportunity({
    id: `bb:${game.id}:${s.key}`,
    sport: "basketball",
    league: "NBA",
    kickoff: game.kickoff,
    match: `${game.home.short} vs ${game.away.short}`,
    market: s.group,
    selection: s.label,
    rawProb: s.prob,
    calibratedProb: s.calibratedProb,
    quote,
    reliability,
    dataQuality,
    flags,
    modelTrust,
  }, now);
}

const PROP_BACKTEST_N: Record<string, number> = { pts: 25705, reb: 20564, ast: 20564, pra: 20564, tpm: 20564 };

function propOpp(board: BasketballBoard, pick: PropPick, index: number, now: Date, modelTrust = 1): Opportunity {
  const playerName = pick.playerName ?? board.players.find((p) => p.id === pick.playerId)?.name ?? "Player";
  const team = pick.team ?? "";
  const opp = pick.opp ?? "";
  const quoteTimestamp = pick.quoteTimestamp ?? null;
  const quoteAge = quoteTimestamp ? now.getTime() - Date.parse(quoteTimestamp) : NaN;
  const freshVerified =
    pick.marketVerified === true &&
    pick.decimalOdds !== null &&
    pick.decimalOdds !== undefined &&
    pick.decimalOdds > 1 &&
    Boolean(pick.bookmaker) &&
    Number.isFinite(quoteAge) &&
    quoteAge >= 0 &&
    quoteAge <= 30 * 60_000;
  const flags: string[] = [];
  if (!freshVerified) flags.push("no-odds");
  if (pick.gapApplied || pick.gapLift) flags.push("gap-unvalidated");
  if (pick.marketVerified === true && pick.decimalOdds && pick.decimalOdds > 1) {
    const ageMin = Number.isFinite(quoteAge) ? quoteAge / 60_000 : null;
    const implied = 1 / pick.decimalOdds!;
    const signal = staleLineSignal({
      quoteAgeMin: ageMin,
      gapApplied: Boolean(pick.gapApplied || pick.gapLift),
      modelEdge: (pick.calibratedProb ?? pick.prob) - implied,
      movementDelta: null,
    });
    flags.push(...signal.flags);
  }
  const n = PROP_BACKTEST_N[pick.stat] ?? null;
  return evaluateOpportunity({
    id: `prop:${pick.playerId ?? playerName}:${pick.stat}:${pick.line}:${pick.side}:${index}`,
    sport: "basketball",
    league: "NBA",
    kickoff: "",
    match: `${team}${opp ? ` vs ${opp}` : ""}`.trim(),
    player: playerName,
    market: `${pick.statLabel} ${pick.side === "over" ? "over" : "under"} ${pick.line}`,
    selection: `${playerName} ${pick.side} ${pick.line} ${pick.statLabel}`,
    rawProb: pick.prob,
    calibratedProb: pick.calibratedProb,
    quote: freshVerified
      ? {
          best: pick.decimalOdds!,
          american: null,
          provider: pick.bookmaker ?? pick.source ?? null,
          original: null,
          noVigProb: null,
          timestamp: quoteTimestamp,
          bookCount: pick.bookCount,
        }
      : null,
    reliability: { level: "weak", label: "checked on past player games", n, hitRate: null },
    dataQuality: 0.8,
    flags,
    injuryStatus: null,
    gapLift: pick.gapLift ?? null,
    modelTrust,
  }, now);
}

function topMarketFrom(
  opps: Opportunity[],
  options: {
    hasMarketData: boolean;
    modelOnly?: { group: string; selection: string; modelProb: number } | null;
    modelMostLikely?: TopMarketMostLikely | null;
    histories?: Record<string, { season: string; hits: number; n: number; rate: number }[]>;
  },
): TopMarket {
  const ranked = rankOpportunities(opps);
  const best = ranked[0];
  if (!options.hasMarketData || !best || best.odds === null) {
    const selection = options.modelOnly?.selection ?? best?.selection ?? "No priced selection";
    const mostLikely = options.modelMostLikely ?? options.modelOnly ?? (best ? { group: best.market, selection: best.selection, modelProb: best.calibratedProb } : null);
    return {
      group: options.modelOnly?.group ?? best?.market ?? "Match result",
      selection,
      modelProb: options.modelOnly?.modelProb ?? best?.calibratedProb ?? 0,
      decision: null,
      status: "MARKET_DATA_UNAVAILABLE",
      statusLabel: TOP_MARKET_LABEL.MARKET_DATA_UNAVAILABLE,
      reason: "No verified bookmaker price is available for this match, so no recommendation can be made. The model view is shown for analysis only.",
      odds: null,
      provider: null,
      quoteTimestamp: null,
      mostLikely,
      watchlist: null,
      historySelection: selection,
      seasons: options.histories?.[selection] ?? [],
    };
  }
  const status: TopMarketStatus =
    best.decision === "STRONG" ? "BEST_BET"
      : best.decision === "POTENTIAL" ? "POTENTIAL"
        : best.decision === "WATCHLIST" ? "WATCHLIST"
          : "NO_QUALIFYING";
  const reason =
    status === "BEST_BET" ? "Fresh verified price, positive edge after uncertainty, and a checked track record."
      : status === "POTENTIAL" ? "Fresh verified price and a positive cautious edge, but not strong enough to be a best bet."
        : status === "WATCHLIST" ? "Positive value against a verified price, but the edge is too small or too uncertain to act on."
          : (best.risks[0] ?? "No selection passes the recommendation checks at the available prices.");
  const mostLikely = options.modelMostLikely ?? { group: best.market, selection: best.selection, modelProb: best.calibratedProb };
  const watchlist: TopMarketWatchlist | null = status === "WATCHLIST"
    ? {
        group: best.market,
        selection: best.selection,
        odds: best.odds,
        impliedProb: best.implied ?? (best.odds !== null ? 1 / best.odds : null),
        modelProb: best.calibratedProb,
        conservativeProb: best.conservativeProb,
      }
    : null;
  const historySelection = status === "NO_QUALIFYING" ? (mostLikely.selection ?? best.selection) : best.selection;
  const seasons = options.histories?.[historySelection] ?? [];
  return {
    group: best.market,
    selection: best.selection,
    modelProb: best.calibratedProb,
    decision: best.decision === "STRONG" || best.decision === "POTENTIAL" ? best.decision : null,
    status,
    statusLabel: TOP_MARKET_LABEL[status],
    reason,
    odds: best.odds,
    provider: best.provider,
    quoteTimestamp: best.quoteTimestamp,
    mostLikely,
    watchlist,
    historySelection,
    seasons,
  };
}

/** The strongest pre-match selection that passes the same checks as the main opportunity list. */
export function bestFootballTopMarket(board: FootballBoard, fixture: FootballBoard["fixtures"][number], now: Date = new Date()): TopMarket | null {
  if (fixture.statusState !== "pre" || fixture.predictionSupported === false) return null;
  const main = fixture.markets.filter((s) => s.verdict !== "avoid" && FOOTBALL_MAIN_GROUPS.has(s.group));
  const priced = main.filter((s) => s.odds !== null);
  const list = priced.map((s) => footballOpp(board, fixture, s, now));
  const modelBest = [...main].sort((a, b) => b.calibratedProb - a.calibratedProb)[0];
  const modelMostLikely = modelBest ? { group: modelBest.group, selection: modelBest.label, modelProb: modelBest.calibratedProb } : null;
  const histories: Record<string, { season: string; hits: number; n: number; rate: number }[]> = {};
  for (const s of main) {
    if (s.hist?.seasons?.length) histories[s.label] = s.hist.seasons;
  }
  if (!priced.length) {
    return topMarketFrom(list, {
      hasMarketData: false,
      modelOnly: modelMostLikely,
      modelMostLikely,
      histories,
    });
  }
  return topMarketFrom(list, { hasMarketData: true, modelMostLikely, histories });
}

function basketballReliability(group: string): Reliability {
  if (group === "Moneyline") {
    return { level: "weak", label: "team rating model, checked on past NBA games", n: 830, hitRate: 0.6578 };
  }
  return { level: "weak", label: "team rating model, checked on past NBA games", n: 830, hitRate: null };
}

export function bestBasketballTopMarket(board: BasketballBoard, game: BballGame, now: Date = new Date()): TopMarket | null {
  if (game.statusState !== "pre") return null;
  const main = game.markets.filter((s) => s.group === "Moneyline" || s.group === "Spread" || s.group === "Total");
  const priced = main.filter((s) => s.odds !== null);
  const list = priced.map((s) => basketballMarketOpp(game, s, basketballReliability(s.group), [], 1, board.fetchedAt ?? null, now));
  const modelBest = [...main].sort((a, b) => b.calibratedProb - a.calibratedProb)[0];
  const modelMostLikely = modelBest ? { group: modelBest.group, selection: modelBest.label, modelProb: modelBest.calibratedProb } : null;
  const histories: Record<string, { season: string; hits: number; n: number; rate: number }[]> = {};
  for (const s of main) {
    if (s.hist?.seasons?.length) histories[s.label] = s.hist.seasons;
  }
  if (!priced.length) {
    return topMarketFrom(list, {
      hasMarketData: false,
      modelOnly: modelMostLikely,
      modelMostLikely,
      histories,
    });
  }
  return topMarketFrom(list, { hasMarketData: true, modelMostLikely, histories });
}

export function sportsNoVigProb(market: MarketQuote | null, key: SportsSelectionKey): number | null {
  if (!market) return null;
  if (key === "ml_home") return market.noVig.home;
  if (key === "ml_away") return market.noVig.away;
  if (key === "spread_home") return market.noVigSpread?.home ?? null;
  if (key === "spread_away") return market.noVigSpread?.away ?? null;
  if (key === "total_over") return market.noVig.over;
  return market.noVig.under;
}

const SPORTS_MARKET_LABEL: Record<PickRecommendation["kind"], string> = {
  moneyline: "Moneyline",
  spread: "Spread",
  total: "Total",
};

function sportsOpp(
  board: SportsBoard,
  g: SportsGame,
  pick: PickRecommendation,
  key: SportsSelectionKey,
  reliability: Reliability,
  calibration: SportsCalibrationMap | undefined,
  now: Date,
  modelTrust = 1,
): Opportunity {
  const odds = pick.odds !== null && pick.odds > 1 ? pick.odds : null;
  const quote = odds !== null && pick.marketBacked && g.market
    ? {
        best: odds,
        american: null,
        provider: g.market.provider,
        original: null,
        noVigProb: sportsNoVigProb(g.market, key),
        timestamp: board.generatedAt,
        bookCount: g.market.bookCount,
      }
    : null;
  const match = g.home && g.away ? `${g.home.name} vs ${g.away.name}` : g.name;
  return evaluateOpportunity({
    id: `sp:${g.id}:${key}`,
    sport: board.sport,
    league: g.league || board.league,
    kickoff: g.date,
    match,
    market: SPORTS_MARKET_LABEL[pick.kind],
    selection: pick.selection,
    rawProb: pick.modelProb,
    calibratedProb: calibratedSportsProb(pick.modelProb, board.sport, pick.kind, calibration),
    pushProb: pick.pushProb ?? null,
    quote,
    reliability,
    dataQuality: pick.marketBacked ? 0.85 : 0.6,
    flags: odds === null ? ["no-odds"] : [],
    injuryStatus: null,
    gapLift: null,
    modelTrust,
  }, now);
}

export function buildOpportunities(args: {
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  sports?: SportsBoard[] | null;
  sportsReliability?: Partial<Record<LeagueKey, Reliability>>;
  sportsCalibration?: SportsCalibrationMap;
  governance?: ModelGovernorReport;
  now?: Date;
  horizonDays?: number;
}): Opportunity[] {
  const now = args.now ?? new Date();
  const horizon = (args.horizonDays ?? 2) * 24 * 3600 * 1000;
  const trustFor = (sport: OpportunitySport, marketGroup?: string | null) => trustForGroup(args.governance, sport, marketGroup);
  const list: Opportunity[] = [];

  if (args.football) {
    for (const fx of args.football.fixtures) {
      if (fx.statusState !== "pre") continue;
      const t = Date.parse(fx.kickoff);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      for (const s of fx.markets) {
        if (!FOOTBALL_MAIN_GROUPS.has(s.group)) continue;
        if (s.odds === null) continue;
        list.push(footballOpp(args.football, fx, s, now, trustFor("football", s.group)));
      }
    }
  }

  if (args.basketball) {
    for (const g of args.basketball.games) {
      if (g.statusState !== "pre") continue;
      const t = Date.parse(g.kickoff);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      for (const s of g.markets) {
        if ((s.group === "Moneyline" || s.group === "Spread" || s.group === "Total") && s.odds !== null) {
          list.push(basketballMarketOpp(g, s, basketballReliability(s.group), [], 1, args.basketball.fetchedAt ?? null, now, trustFor("basketball", s.group)));
        }
      }
    }
    for (const [i, p] of args.basketball.topPicks.slice(0, 12).entries()) {
      list.push(propOpp(args.basketball, p, i, now, trustFor("basketball", `Player props / ${p.statLabel}`)));
    }
  }

  for (const board of args.sports ?? []) {
    if (board.disabled) continue;
    const reliability: Reliability = args.sportsReliability?.[board.sport] ?? {
      level: "untested",
      label: "no settled board picks yet",
      n: null,
      hitRate: null,
    };
    for (const g of board.games) {
      if (g.status.state !== "pre") continue;
      const t = Date.parse(g.date);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      for (const pick of g.picks) {
        if (pick.odds === null || pick.odds <= 1) continue;
        const key = sportsSelectionKey(g, pick);
        if (!key) continue;
        const group = pick.kind === "moneyline" ? "moneyline" : pick.kind === "spread" ? "spread" : "total";
        list.push(sportsOpp(board, g, pick, key, reliability, args.sportsCalibration, now, trustFor(board.sport, group)));
      }
    }
  }

  return rankOpportunities(list);
}

/**
 * Rank the strongest actionable calls for the Overview "Top picks" list:
 * STRONG before POTENTIAL, then cautious expected value, sensible probability,
 * proven evidence and data quality. Caps picks per match and per sport so the
 * top list is never dominated by one game or one market.
 */
export function rankTopPicks(opportunities: Opportunity[], limit = 6): Opportunity[] {
  const quality = (o: Opportunity) => {
    const tier = o.decision === "STRONG" ? 1 : 0;
    const cautiousEv = Math.max(-0.1, Math.min(0.2, o.conservativeEv ?? 0));
    const ev = Math.max(0, Math.min(0.2, o.ev ?? 0));
    const sensibleProb = Math.max(0, Math.min(1, (o.calibratedProb - 0.35) / 0.35));
    const evidence = Math.max(0, Math.min(1, (o.reliability.n ?? 0) / 100));
    return tier * 0.5 + cautiousEv * 2 + ev * 0.5 + sensibleProb * 0.12 + evidence * 0.1 + (o.dataQuality - 0.5) * 0.1 - o.uncertainty * 0.5;
  };
  const sorted = opportunities
    .filter((o) => o.decision === "STRONG" || o.decision === "POTENTIAL")
    .sort((a, b) => quality(b) - quality(a));
  const out: Opportunity[] = [];
  const perMatch = new Map<string, number>();
  const perSport = new Map<string, number>();
  for (const o of sorted) {
    if (out.length >= limit) break;
    if ((perMatch.get(o.match) ?? 0) >= 2) continue;
    if ((perSport.get(o.sport) ?? 0) >= 4) continue;
    out.push(o);
    perMatch.set(o.match, (perMatch.get(o.match) ?? 0) + 1);
    perSport.set(o.sport, (perSport.get(o.sport) ?? 0) + 1);
  }
  if (out.length < limit) {
    for (const o of sorted) {
      if (out.length >= limit) break;
      if (!out.includes(o)) out.push(o);
    }
  }
  return out;
}

export type WatchStatus = "Not currently available" | "Odds available" | "Expired";

export interface WatchItem {
  id: string;
  sport: OpportunitySport;
  league: string;
  kickoff: string;
  match: string;
  player: string | null;
  market: string;
  selection: string;
  modelProb: number;
  fairOdds: number | null;
  reason: string;
  suggestedLine: string | null;
  status: WatchStatus;
}

function watchStatus(kickoff: string, hasPrice: boolean, now: Date): WatchStatus {
  const t = Date.parse(kickoff);
  if (Number.isFinite(t) && t < now.getTime()) return "Expired";
  return hasPrice ? "Odds available" : "Not currently available";
}

/**
 * Model Watchlist: independent model calls that are not strong betting recommendations
 * right now (usually because no price is quoted), kept visible for later line comparison.
 */
export function buildWatchlist(args: {
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  sports?: SportsBoard[] | null;
  now?: Date;
  horizonDays?: number;
}): WatchItem[] {
  const now = args.now ?? new Date();
  const horizon = (args.horizonDays ?? 2) * 24 * 3600 * 1000;
  const items: WatchItem[] = [];
  if (args.football) {
    for (const fx of args.football.fixtures) {
      if (fx.statusState !== "pre") continue;
      const t = Date.parse(fx.kickoff);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      for (const s of fx.markets) {
        if (!FOOTBALL_MAIN_GROUPS.has(s.group)) continue;
        const prob = s.calibratedProb;
        if (s.odds !== null) {
          if (prob >= 0.55 && prob < 0.85) {
            items.push({
              id: `fb:${fx.id}:${s.key}`,
              sport: "football",
              league: fx.league,
              kickoff: fx.kickoff,
              match: `${fx.home.name} vs ${fx.away.name}`,
              player: null,
              market: s.group,
              selection: s.label,
              modelProb: prob,
              fairOdds: fairOdds(prob),
              reason: "Our model leans this way, and the odds are available to compare",
              suggestedLine: `Current odds ${s.odds.toFixed(2)}`,
              status: watchStatus(fx.kickoff, true, now),
            });
          }
          continue;
        }
        if (prob < 0.4) continue;
        items.push({
          id: `fb:${fx.id}:${s.key}`,
          sport: "football",
          league: fx.league,
          kickoff: fx.kickoff,
          match: `${fx.home.name} vs ${fx.away.name}`,
          player: null,
          market: s.group,
          selection: s.label,
          modelProb: prob,
          fairOdds: fairOdds(prob),
          reason: "Our model rates this likely enough to watch, but no odds are listed yet",
          suggestedLine: prob >= 0.5 ? `Fair line around ${fairOdds(prob)?.toFixed(2) ?? "—"}` : null,
          status: watchStatus(fx.kickoff, false, now),
        });
      }
    }
  }
  if (args.basketball) {
    for (const g of args.basketball.games) {
      if (g.statusState !== "pre") continue;
      const t = Date.parse(g.kickoff);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      for (const s of g.markets) {
        if (!(s.group === "Moneyline" || s.group === "Spread" || s.group === "Total")) continue;
        if (s.odds !== null) continue;
        if (s.calibratedProb < 0.45) continue;
        items.push({
          id: `bbw:${g.id}:${s.key}`,
          sport: "basketball",
          league: "NBA",
          kickoff: g.kickoff,
          match: `${g.home.short} vs ${g.away.short}`,
          player: null,
          market: s.group,
          selection: s.label,
          modelProb: s.calibratedProb,
          fairOdds: fairOdds(s.calibratedProb),
          reason: "Our model likes this pick, but no odds are listed yet",
          suggestedLine: null,
          status: watchStatus(g.kickoff, false, now),
        });
      }
    }
    for (const [i, p] of args.basketball.topPicks.slice(0, 12).entries()) {
      const playerName = p.playerName ?? args.basketball.players.find((pl) => pl.id === p.playerId)?.name ?? "Player";
      const quoteFresh = p.marketVerified === true && p.decimalOdds != null && p.quoteTimestamp
        ? Math.abs(now.getTime() - Date.parse(p.quoteTimestamp)) <= 30 * 60_000
        : false;
      items.push({
        id: `propw:${p.playerId ?? playerName}:${p.stat}:${p.line}:${p.side}:${i}`,
        sport: "basketball",
        league: "NBA",
        kickoff: "",
        match: `${p.team ?? ""}${p.opp ? ` vs ${p.opp}` : ""}`.trim(),
        player: playerName,
        market: `${p.statLabel} ${p.side === "over" ? "over" : "under"} ${p.line}`,
        selection: `${playerName} ${p.side} ${p.line} ${p.statLabel}`,
        modelProb: p.calibratedProb,
        fairOdds: fairOdds(p.calibratedProb),
        reason: quoteFresh
          ? `Verified ${p.bookmaker ?? p.source ?? "bookmaker"} price is available to compare`
          : p.gapLift ? "Our minutes model expects more from him than usual; no verified odds attached" : "Our player projection is above the listed line; no verified odds attached",
        suggestedLine: quoteFresh
          ? `Line ${p.line} ${p.side} ${p.statLabel} · ${p.decimalOdds!.toFixed(2)} decimal`
          : `Line ${p.line} ${p.side} ${p.statLabel}`,
        status: watchStatus("", quoteFresh, now),
      });
    }
  }
  for (const board of args.sports ?? []) {
    if (board.disabled) continue;
    for (const g of board.games) {
      if (g.status.state !== "pre") continue;
      const t = Date.parse(g.date);
      if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + horizon) continue;
      const match = g.home && g.away ? `${g.home.name} vs ${g.away.name}` : g.name;
      for (const pick of g.picks) {
        if (pick.modelProb < 0.4) continue;
        const key = sportsSelectionKey(g, pick);
        if (!key) continue;
        const hasPrice = pick.odds !== null && pick.odds > 1 && pick.marketBacked;
        items.push({
          id: `spw:${g.id}:${key}`,
          sport: board.sport,
          league: g.league || board.league,
          kickoff: g.date,
          match,
          player: null,
          market: SPORTS_MARKET_LABEL[pick.kind],
          selection: pick.selection,
          modelProb: pick.modelProb,
          fairOdds: fairOdds(pick.modelProb),
          reason: hasPrice
            ? "Our model likes this pick, and the odds are available to compare"
            : "Our model likes this pick, but no verified odds are listed yet",
          suggestedLine: hasPrice && pick.odds !== null ? `Current odds ${pick.odds.toFixed(2)}` : null,
          status: watchStatus(g.date, hasPrice, now),
        });
      }
    }
  }
  const seen = new Set<string>();
  return items
    .filter((i) => {
      const key = `${i.sport}|${i.match}|${i.market}|${i.selection}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.modelProb - a.modelProb)
    .slice(0, 16);
}
