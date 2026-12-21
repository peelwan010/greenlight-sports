import type { FootballBoard, Selection } from "./football";
import type { BasketballBoard, BballGame, PropPick } from "./basketball";
import { evaluateOpportunity, rankOpportunities, type Opportunity, type Reliability } from "./decision";
import { fairOdds } from "./odds";

const FOOTBALL_MAIN_GROUPS = new Set(["Match result", "Total goals", "Both teams to score", "Handicap", "Double chance"]);
const FOOTBALL_VALIDATED = new Set(["home", "draw", "away"]);
const FOOTBALL_WEAK = new Set(["over25", "under25"]);

function footballReliability(s: Selection): Reliability {
  const n = s.hist?.n ?? null;
  const rate = s.hist?.rate ?? null;
  if (FOOTBALL_VALIDATED.has(s.key)) {
    return { level: "validated", label: "independent Elo/Poisson model, walk-forward validation", n, hitRate: rate };
  }
  if (FOOTBALL_WEAK.has(s.key)) {
    return { level: "weak", label: "goals model, walk-forward Platt calibrated", n, hitRate: rate };
  }
  return { level: "untested", label: "no out-of-sample record for this market", n, hitRate: rate };
}

function footballOpp(board: FootballBoard, fixture: FootballBoard["fixtures"][number], s: Selection): Opportunity {
  const hasRatings = !fixture.home.missing && !fixture.away.missing;
  const flags: string[] = [];
  if (!FOOTBALL_VALIDATED.has(s.key) && !FOOTBALL_WEAK.has(s.key)) flags.push("untested-market");
  if (!hasRatings) flags.push("missing-ratings");
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, opening: s.openingOdds } : null);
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
  });
}

function basketballMarketOpp(
  game: BballGame,
  s: Selection,
  reliability: Reliability,
  flags: string[] = [],
  dataQuality = 1,
): Opportunity {
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, opening: s.openingOdds } : null);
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
  });
}

const PROP_BACKTEST_N: Record<string, number> = { pts: 25705, reb: 20564, ast: 20564, pra: 20564, tpm: 20564 };

function propOpp(board: BasketballBoard, pick: PropPick, index: number): Opportunity {
  const playerName = pick.playerName ?? board.players.find((p) => p.id === pick.playerId)?.name ?? "Player";
  const team = pick.team ?? "";
  const opp = pick.opp ?? "";
  const flags = ["gap-unvalidated", "no-odds"];
  if (pick.gapApplied || pick.gapLift) flags.push("gap-unvalidated");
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
    quote: null,
    reliability: { level: "weak", label: "walk-forward prop backtest", n, hitRate: null },
    dataQuality: 0.8,
    flags,
    injuryStatus: null,
    gapLift: pick.gapLift ?? null,
  });
}

export function buildOpportunities(args: { football: FootballBoard | null; basketball: BasketballBoard | null; now?: Date; horizonDays?: number }): Opportunity[] {
  const now = args.now ?? new Date();
  const horizon = (args.horizonDays ?? 2) * 24 * 3600 * 1000;
  const list: Opportunity[] = [];

  if (args.football) {
    for (const fx of args.football.fixtures) {
      const t = Date.parse(fx.kickoff);
      if (Number.isFinite(t) && (t <= now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
      for (const s of fx.markets) {
        if (!FOOTBALL_MAIN_GROUPS.has(s.group)) continue;
        if (s.odds === null) continue;
        list.push(footballOpp(args.football, fx, s));
      }
    }
  }

  if (args.basketball) {
    for (const g of args.basketball.games) {
      if (g.statusState === "post" || g.statusState === "in") continue;
      const t = Date.parse(g.kickoff);
      if (Number.isFinite(t) && (t < now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
      for (const s of g.markets) {
        if ((s.group === "Moneyline" || s.group === "Spread" || s.group === "Total") && s.odds !== null) {
          list.push(basketballMarketOpp(g, s, { level: "untested", label: "no out-of-sample team-market record", n: null, hitRate: null }, ["untested-market"]));
        }
      }
    }
    for (const [i, p] of args.basketball.topPicks.slice(0, 12).entries()) list.push(propOpp(args.basketball, p, i));
  }

  return rankOpportunities(list);
}

export type WatchStatus = "Not currently bettable" | "Market available" | "Expired";

export interface WatchItem {
  id: string;
  sport: "football" | "basketball";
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
  return hasPrice ? "Market available" : "Not currently bettable";
}

/**
 * Model Watchlist: independent model calls that are not strong betting recommendations
 * right now (usually because no price is quoted), kept visible for later line comparison.
 */
export function buildWatchlist(args: { football: FootballBoard | null; basketball: BasketballBoard | null; now?: Date; horizonDays?: number }): WatchItem[] {
  const now = args.now ?? new Date();
  const horizon = (args.horizonDays ?? 2) * 24 * 3600 * 1000;
  const items: WatchItem[] = [];
  if (args.football) {
    for (const fx of args.football.fixtures) {
      const t = Date.parse(fx.kickoff);
      if (Number.isFinite(t) && (t <= now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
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
              reason: "Independent model leans this way; price is available for comparison",
              suggestedLine: `Current price ${s.odds.toFixed(2)}`,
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
          reason: "Model probability is high enough to monitor, but no bookmaker price is quoted yet",
          suggestedLine: prob >= 0.5 ? `Fair line around ${fairOdds(prob)?.toFixed(2) ?? "—"}` : null,
          status: watchStatus(fx.kickoff, false, now),
        });
      }
    }
  }
  if (args.basketball) {
    for (const g of args.basketball.games) {
      if (g.statusState === "post" || g.statusState === "in") continue;
      const t = Date.parse(g.kickoff);
      if (Number.isFinite(t) && (t < now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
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
          reason: "Independent model call with no current bookmaker price",
          suggestedLine: null,
          status: watchStatus(g.kickoff, false, now),
        });
      }
    }
    for (const [i, p] of args.basketball.topPicks.slice(0, 12).entries()) {
      const playerName = p.playerName ?? args.basketball.players.find((pl) => pl.id === p.playerId)?.name ?? "Player";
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
        reason: p.gapLift ? "Rotation/usage model projects an edge; no bookmaker line attached" : "Player projection is above the listed line; no bookmaker price attached",
        suggestedLine: `Line ${p.line} ${p.side} ${p.statLabel}`,
        status: watchStatus("", false, now),
      });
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
