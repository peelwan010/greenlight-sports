import { espnJson, parseEspnOdds } from "../espn";
import { resolveLedgerDb } from "../ledger-store";
import { loadEvqbetSportOdds } from "../odds-fallback";
import { loadProplineSportOdds } from "../propline";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "../sport-settings";
import { evaluateCandidate, finalizePicks, rankTopPicks, toMarketQuote } from "./markets";
import { clamp, mean, quantile, roundToHalf, seededRng } from "./ratings";
import type { MarketQuote, PickRecommendation, SimulationDetail, SportsBoard, SportsGame, SportsModel, SportsTeam } from "./types";

const SIM_RUNS = 1500;
const ELO_SCALE = 400;

export interface RankedPlayer {
  id: string;
  name: string;
  rank: number | null;
  points: number | null;
  elo: number;
}

/** ATP/WTA ranking points mapped onto a 1500-centred Elo scale. */
export function eloFromRanking(rank: number | null, points: number | null): number {
  if (points !== null && points > 0) {
    return 1500 + 350 * Math.log10(points / 1500);
  }
  if (rank !== null && rank > 0) {
    return 1900 - 150 * Math.log(rank);
  }
  return 1500;
}

export function parseTennisRankings(payload: any): Map<string, RankedPlayer> {
  const out = new Map<string, RankedPlayer>();
  const rankings = Array.isArray(payload?.rankings) ? payload.rankings : [];
  for (const table of rankings) {
    for (const row of table?.ranks ?? []) {
      const athlete = row?.athlete;
      const name = String(athlete?.displayName ?? "").trim();
      if (!name) continue;
      const rank = Number(row?.current ?? row?.rank ?? 0) || null;
      const ptsRaw = Number(row?.points);
      const points = Number.isFinite(ptsRaw) ? ptsRaw : null;
      out.set(name.toLowerCase(), {
        id: String(athlete?.id ?? ""),
        name,
        rank,
        points,
        elo: eloFromRanking(rank, points),
      });
    }
  }
  return out;
}

/** Probability of winning a service game from point-win probability p (standard tennis Markov chain). */
export function gameWinProb(p: number): number {
  const lose = 1 - p;
  const beforeDeuce = p * p * p * p * (1 + 4 * lose + 10 * lose * lose);
  const toDeuce = 20 * p * p * p * lose * lose * lose;
  const fromDeuce = (p * p) / (p * p + lose * lose);
  return beforeDeuce + toDeuce * fromDeuce;
}

/** Probability of winning a 7-point tiebreak (win by 2 after 6-6). */
export function tiebreakWinProb(q: number): number {
  const lose = 1 - q;
  let p = 0;
  for (let k = 0; k <= 5; k++) {
    const comb = factorial(6 + k) / (factorial(k) * factorial(6));
    p += comb * Math.pow(q, 7) * Math.pow(lose, k);
  }
  const sixSix = (factorial(12) / (factorial(6) * factorial(6))) * Math.pow(q, 6) * Math.pow(lose, 6);
  p += sixSix * ((q * q) / (q * q + lose * lose));
  return p;
}

function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/**
 * Serve-aware tiebreak win probability: first server serves point 1, then the
 * serve alternates every two points until 6-6, and every point from there.
 * At deuce (6-6) the first server serves, then alternates.
 */
export function tiebreakWinProbServing(serveA: number, serveB: number): number {
  const pA = clamp(serveA, 0.01, 0.99);
  const pB = clamp(serveB, 0.01, 0.99);
  const returnA = 1 - pB;
  const denom = 1 - pA * pB - (1 - pA) * returnA;
  const deuceA = denom > 1e-9 ? (pA * returnA) / denom : 0.5;
  const memo = new Map<string, number>();
  const win = (a: number, b: number): number => {
    if (a >= 7 && a - b >= 2) return 1;
    if (b >= 7 && b - a >= 2) return 0;
    if (a === 6 && b === 6) return deuceA;
    const key = `${a}-${b}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const n = a + b;
    const aServing = Math.floor((n + 1) / 2) % 2 === 0;
    const p = aServing ? pA : returnA;
    const value = p * win(a + 1, b) + (1 - p) * win(a, b + 1);
    memo.set(key, value);
    return value;
  };
  return win(0, 0);
}

export interface SetScore {
  a: number;
  b: number;
  prob: number;
}

/** Distribution of set scorelines given each player's hold probability and A's tiebreak edge. */
export function setScoreDistribution(holdA: number, holdB: number, tbA: number): SetScore[] {
  const dist = new Map<string, number>();
  const add = (a: number, b: number, p: number) => {
    if (p <= 0) return;
    const key = `${a}-${b}`;
    dist.set(key, (dist.get(key) ?? 0) + p);
  };
  const memo = new Map<string, void>();
  const walk = (a: number, b: number, p: number) => {
    if (p < 1e-12) return;
    const aWon = a >= 6 && a - b >= 2;
    const bWon = b >= 6 && b - a >= 2;
    if (aWon) return add(a, b, p);
    if (bWon) return add(a, b, p);
    if (a >= 6 && b >= 6 && a === b) {
      add(a + 1, b, p * tbA);
      add(a, b + 1, p * (1 - tbA));
      return;
    }
    // A serves games when a+b is even.
    const aServing = (a + b) % 2 === 0;
    const pHold = aServing ? holdA : 1 - holdB;
    walk(a + 1, b, p * pHold);
    walk(a, b + 1, p * (1 - pHold));
  };
  walk(0, 0, 1);
  void memo;
  return [...dist.entries()]
    .map(([k, prob]) => {
      const [a, b] = k.split("-").map(Number);
      return { a, b, prob };
    })
    .sort((x, y) => y.prob - x.prob);
}

export interface TennisForecast {
  model: SportsModel;
  totals: number[];
  margins: number[];
  setWinProbA: number;
  holdA: number;
  holdB: number;
}

export type TennisSurface = "hard" | "clay" | "grass" | "indoor";

export interface TennisPlayerInput {
  name: string;
  rank: number | null;
  points: number | null;
  elo: number;
}

/** Infer court surface from the tournament/venue text ESPN publishes. */
export function surfaceFromText(text: string | null | undefined): TennisSurface {
  const s = String(text ?? "").toLowerCase();
  if (/wimbledon|grass|queens|halle|stuttgart|eastbourne/.test(s)) return "grass";
  if (/roland garros|french open|clay|monte.?carlo|madrid|rome|barcelona|hamburg|munich|bastad|kitzb/.test(s)) return "clay";
  if (/indoor|carpet|paris masters|atp finals|rotterdam|vienna|basel|metz|antwerp/.test(s)) return "indoor";
  return "hard";
}

const SURFACE_SERVE: Record<TennisSurface, { hold: number; slope: number }> = {
  hard: { hold: 0.62, slope: 0.09 },
  clay: { hold: 0.585, slope: 0.075 },
  grass: { hold: 0.655, slope: 0.11 },
  indoor: { hold: 0.64, slope: 0.1 },
};

/** Side A is the home/first-listed player; side B the away/second. */
export function predictTennis(input: {
  a: TennisPlayerInput;
  b: TennisPlayerInput;
  bestOf: 3 | 5;
  seed: string;
  surface?: TennisSurface;
}): TennisForecast {
  const { bestOf } = input;
  const eloDiff = clamp(input.a.elo - input.b.elo, -700, 700);
  const surface = SURFACE_SERVE[input.surface ?? "hard"];
  // Serve dominance shifts with the skill gap around a surface-specific tour hold baseline.
  const serveA = clamp(surface.hold + (eloDiff / ELO_SCALE) * surface.slope, 0.46, 0.82);
  const serveB = clamp(surface.hold - (eloDiff / ELO_SCALE) * surface.slope, 0.46, 0.82);
  const holdA = gameWinProb(serveA);
  const holdB = gameWinProb(serveB);
  const pointTiebreakA = (serveA + (1 - serveB)) / 2;
  const tbA = tiebreakWinProbServing(serveA, serveB);

  const scoreDist = setScoreDistribution(holdA, holdB, tbA);
  const setWinProbA = scoreDist.filter((s) => s.a > s.b).reduce((sum, s) => sum + s.prob, 0);
  const setsNeeded = Math.ceil(bestOf / 2);

  const rng = seededRng(input.seed);
  const totals: number[] = [];
  const margins: number[] = [];
  let aWins = 0;
  let straightSets = 0;
  const cumulative: number[] = [];
  let acc = 0;
  for (const s of scoreDist) {
    acc += s.prob;
    cumulative.push(acc);
  }
  const sampleSet = (): SetScore => {
    const r = rng() * acc;
    for (let i = 0; i < cumulative.length; i++) if (r <= cumulative[i]) return scoreDist[i];
    return scoreDist[scoreDist.length - 1];
  };
  for (let i = 0; i < SIM_RUNS; i++) {
    let sa = 0;
    let sb = 0;
    let gamesA = 0;
    let gamesB = 0;
    let sets = 0;
    while (sa < setsNeeded && sb < setsNeeded) {
      const s = sampleSet();
      gamesA += s.a;
      gamesB += s.b;
      if (s.a > s.b) sa++;
      else sb++;
      sets++;
    }
    if (sa > sb) {
      aWins++;
      if (sb === 0) straightSets++;
    }
    totals.push(gamesA + gamesB);
    margins.push(gamesA - gamesB);
  }
  totals.sort((x, y) => x - y);
  margins.sort((x, y) => x - y);
  const winProbA = aWins / SIM_RUNS;
  const winProbB = 1 - winProbA;
  const meanTotal = mean(totals);
  const meanMargin = mean(margins);
  const ranked = (p: TennisPlayerInput) => (p.rank !== null ? `#${p.rank}` : "unranked");

  const simulation: SimulationDetail = {
    runs: SIM_RUNS,
    homeWinPct: winProbA,
    awayWinPct: winProbB,
    drawPct: null,
    meanHome: mean(totals.map((t, i) => (t + margins[i]) / 2)),
    meanAway: mean(totals.map((t, i) => (t - margins[i]) / 2)),
    meanTotal,
    p10Total: quantile(totals, 0.1),
    p90Total: quantile(totals, 0.9),
    p10Margin: quantile(margins, 0.1),
    p90Margin: quantile(margins, 0.9),
    pushProb: null,
    probabilities: { playerAWin: winProbA, playerBWin: winProbB, straightSetsA: straightSets / SIM_RUNS, holdA, holdB, setWinA: setWinProbA },
  };

  return {
    model: {
      method: `Point-to-match Markov chain (service holds → set scoreline distribution → best-of-${bestOf} simulation)`,
      homeWinProb: winProbA,
      awayWinProb: winProbB,
      drawProb: null,
      expectedHome: simulation.meanHome,
      expectedAway: simulation.meanAway,
      fairSpreadHome: -roundToHalf(meanMargin),
      fairTotal: roundToHalf(meanTotal),
      confidence: Math.round(clamp(54 + (Math.abs(winProbA - 0.5) * 2) * 10, 48, 80)),
      uncertainty: `80% total games range ${quantile(totals, 0.1).toFixed(1)}–${quantile(totals, 0.9).toFixed(1)}; 80% game margin ${quantile(margins, 0.1).toFixed(1)} to ${quantile(margins, 0.9).toFixed(1)}`,
      simulation,
      inputs: [
        `${input.a.name} ${ranked(input.a)} — Elo estimate ${Math.round(input.a.elo)}${input.a.points ? ` (${input.a.points} ranking points)` : ""}`,
        `${input.b.name} ${ranked(input.b)} — Elo estimate ${Math.round(input.b.elo)}${input.b.points ? ` (${input.b.points} ranking points)` : ""}`,
        `Best of ${bestOf}; serve point-win model ${(serveA * 100).toFixed(1)}% vs ${(serveB * 100).toFixed(1)}%, hold rates ${(holdA * 100).toFixed(1)}% vs ${(holdB * 100).toFixed(1)}%`,
      ],
    },
    totals,
    margins,
    setWinProbA,
    holdA,
    holdB,
  };
}

export function tennisPickSet(args: {
  gameId: string;
  gameName: string;
  startsAt: string;
  league: string;
  aName: string;
  bName: string;
  forecast: TennisForecast;
  market: MarketQuote | null;
}): PickRecommendation[] {
  const { forecast, market, gameId, gameName, startsAt, league, aName, bName } = args;
  const m = forecast.model;
  const common = { gameId, sport: "tennis" as const, league, gameName, startsAt, baseConfidence: m.confidence };
  const candidates: (PickRecommendation | null)[] = [];
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "moneyline",
      selection: `${aName} to win`,
      line: null,
      odds: market?.moneyline.home ?? null,
      modelProb: m.homeWinProb,
      marketProb: market?.noVig.home ?? null,
      reason: `${aName} match win probability ${(m.homeWinProb * 100).toFixed(1)}%`,
      minUnpricedProb: 0.65,
    }),
    evaluateCandidate({
      ...common,
      kind: "moneyline",
      selection: `${bName} to win`,
      line: null,
      odds: market?.moneyline.away ?? null,
      modelProb: m.awayWinProb,
      marketProb: market?.noVig.away ?? null,
      reason: `${bName} match win probability ${(m.awayWinProb * 100).toFixed(1)}%`,
      minUnpricedProb: 0.65,
    }),
  );
  const line = market?.total.line ?? m.fairTotal;
  let over = 0;
  let under = 0;
  let push = 0;
  for (const t of forecast.totals) {
    if (t > line) over++;
    else if (t < line) under++;
    else push++;
  }
  const decisive = over + under;
  const overProb = decisive > 0 ? over / decisive : 0;
  const underProb = decisive > 0 ? under / decisive : 0;
  const pushProb = forecast.totals.length > 0 ? push / forecast.totals.length : 0;
  const totalReason = pushProb > 0
    ? `Model projects ${m.simulation.meanTotal.toFixed(1)} total games; ${(pushProb * 100).toFixed(1)}% push chance at ${line}`
    : `Model projects ${m.simulation.meanTotal.toFixed(1)} total games`;
  candidates.push(
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Over ${line} games`,
      line,
      odds: market?.total.over ?? null,
      modelProb: overProb,
      marketProb: market?.noVig.over ?? null,
      pushProb,
      reason: totalReason,
      minUnpricedProb: 0.63,
    }),
    evaluateCandidate({
      ...common,
      kind: "total",
      selection: `Under ${line} games`,
      line,
      odds: market?.total.under ?? null,
      modelProb: underProb,
      marketProb: market?.noVig.under ?? null,
      pushProb,
      reason: totalReason,
      minUnpricedProb: 0.63,
    }),
  );
  return finalizePicks(candidates);
}

function tennisSide(comp: any, side: "home" | "away", rankings: Map<string, RankedPlayer>, tour: string): { team: SportsTeam; input: TennisPlayerInput } | null {
  const c = (comp?.competitors ?? []).find((x: any) => x?.homeAway === side) ?? (side === "home" ? comp?.competitors?.[1] : comp?.competitors?.[0]);
  if (!c?.athlete) return null;
  const name = String(c.athlete.displayName ?? c.athlete.fullName ?? "Unknown");
  const ranked = rankings.get(name.toLowerCase());
  const rank = ranked?.rank ?? (Number(c.curatedRank?.current) > 0 ? Number(c.curatedRank.current) : null);
  const points = ranked?.points ?? null;
  const elo = ranked?.elo ?? eloFromRanking(rank, points);
  return {
    team: {
      id: String(c.athlete.id ?? name),
      name,
      shortName: name,
      abbreviation: String(c.athlete.shortName ?? c.athlete.displayName ?? name),
      logo: c.athlete.flag?.href ?? null,
      score: null,
      record: rank !== null ? `#${rank}` : null,
      winner: Boolean(c.winner),
    },
    input: { name, rank, points, elo },
  };
}

export function formatFromCompetition(comp: any, groupingName: string): 3 | 5 {
  const periods = Number(comp?.format?.regulation?.periods);
  if (Number.isFinite(periods) && periods > 0) return periods >= 4 ? 5 : 3;
  const noteText = Array.isArray(comp?.notes)
    ? comp.notes.map((n: any) => String(n?.text ?? "")).join(" ")
    : "";
  if (/men|male|boys/i.test(groupingName) && /wimbledon|us open|french open|australian open|roland[\s-]?garros/i.test(noteText)) {
    return 5;
  }
  return 3;
}

export function buildTennisGamesFromPayload(args: {
  scoreboard: any | null;
  rankings: Map<string, RankedPlayer>;
  tour: "ATP" | "WTA";
  slug: string;
}): SportsGame[] {
  const games: SportsGame[] = [];
  const events: any[] = Array.isArray(args.scoreboard?.events) ? args.scoreboard.events : [];
  for (const ev of events) {
    for (const grouping of ev?.groupings ?? []) {
      const gName = String(grouping?.grouping?.displayName ?? "");
      if (gName && !/singles/i.test(gName) && !/^men|^women/i.test(gName)) continue;
      for (const comp of grouping?.competitions ?? []) {
        if (comp?.type?.state === "canceled" || comp?.type?.state === "postponed") continue;
        const a = tennisSide(comp, "home", args.rankings, args.tour);
        const b = tennisSide(comp, "away", args.rankings, args.tour);
        if (!a || !b) continue;
        const bestOf = formatFromCompetition(comp, gName);
        const gameId = String(comp.id ?? comp.uid ?? `${ev.id}:${a.team.id}-${b.team.id}`);
        const round = String(comp?.round?.displayName ?? "");
        const gameName = `${a.team.name} vs ${b.team.name}`;
        const tournamentSurface = surfaceFromText(`${ev.name ?? ""} ${comp?.venue?.court ?? ""}`);
        const forecast = predictTennis({
          a: a.input,
          b: b.input,
          bestOf,
          surface: tournamentSurface,
          seed: `${gameId}:${comp.date ?? ev.date}`,
        });
        const market = toMarketQuote(parseEspnOdds(comp));
        const picks = tennisPickSet({
          gameId,
          gameName,
          startsAt: String(comp.date ?? ev.date ?? ""),
          league: `Tennis · ${args.tour}`,
          aName: a.team.name,
          bName: b.team.name,
          forecast,
          market,
        });
        const statusState = comp?.status?.type?.state ?? ev?.status?.type?.state ?? "pre";
        const completed = Boolean(comp?.status?.type?.completed ?? ev?.status?.type?.completed);
        games.push({
          id: gameId,
          sport: "tennis",
          league: `Tennis · ${args.tour}`,
          name: `${ev.name ?? "Tournament"} — ${gName || round}: ${gameName}`.trim(),
          shortName: gameName,
          date: String(comp.date ?? ev.date ?? ""),
          status: {
            state: statusState === "in" ? "in" : completed || statusState === "post" ? "post" : "pre",
            detail: String(comp?.status?.type?.description ?? ev?.status?.type?.description ?? ""),
            completed,
          },
          venue: comp?.venue?.court ?? ev?.venue?.fullName ?? null,
          round: [String(ev.name ?? ""), round].filter(Boolean).join(" · ") || null,
          home: a.team,
          away: b.team,
          model: forecast.model,
          market,
          picks,
          players: [],
          explanation: [
            `${a.team.name} win probability ${(forecast.model.homeWinProb * 100).toFixed(1)}% vs ${b.team.name} ${(forecast.model.awayWinProb * 100).toFixed(1)}% (best of ${bestOf}).`,
            `Serve hold rates (${tournamentSurface}): ${a.team.name} ${(forecast.holdA * 100).toFixed(1)}%, ${b.team.name} ${(forecast.holdB * 100).toFixed(1)}%. Set win probability ${(forecast.setWinProbA * 100).toFixed(1)}%.`,
            `Fair total ${forecast.model.fairTotal.toFixed(1)} games; ${forecast.model.uncertainty}.`,
          ],
        });
      }
    }
  }
  return games;
}

export function buildTennisBoardFromPayloads(args: {
  atp: any | null;
  wta: any | null;
  atpRankings: Map<string, RankedPlayer>;
  wtaRankings: Map<string, RankedPlayer>;
  generatedAt?: string;
}): SportsBoard {
  const generatedAt = args.generatedAt ?? new Date().toISOString();
  const games = [
    ...buildTennisGamesFromPayload({ scoreboard: args.atp, rankings: args.atpRankings, tour: "ATP", slug: "atp" }),
    ...buildTennisGamesFromPayload({ scoreboard: args.wta, rankings: args.wtaRankings, tour: "WTA", slug: "wta" }),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const topPicks = rankTopPicks(games.flatMap((g) => g.picks.filter((p) => p.marketBacked)), 8);
  const sources = [
    { name: "ESPN ATP scoreboard", ok: args.atp !== null },
    { name: "ESPN WTA scoreboard", ok: args.wta !== null },
    { name: "ESPN ATP rankings", ok: args.atpRankings.size > 0 },
    { name: "ESPN WTA rankings", ok: args.wtaRankings.size > 0 },
  ];
  const okCount = sources.filter((s) => s.ok).length;
  const tournament = (args.atp?.events?.[0]?.name ?? args.wta?.events?.[0]?.name ?? null) as string | null;
  return {
    sport: "tennis",
    league: "Tennis · ATP & WTA",
    label: "Tennis",
    generatedAt,
    season: args.atp?.events?.[0]?.season?.year ? String(args.atp.events[0].season.year) : null,
    seasonPhase: tournament,
    refresh: {
      status: okCount === sources.length ? "success" : okCount >= 2 ? "partial" : "failed",
      attemptedAt: generatedAt,
      sources,
    },
    games,
    topPicks,
    methods: [
      "Player strength from ATP/WTA ranking points mapped to a 1500-centred Elo scale; unranked players fall back to rank-based Elo.",
      "Surface inferred from the tournament name sets the tour hold baseline and how strongly serve advantage scales with the Elo gap.",
      "Point-win probabilities on serve build game holds, set scoreline distributions and a best-of-3 or best-of-5 match simulation.",
      "Match winner and total games are compared with verified odds when the feed publishes them; otherwise a model lean is labelled without a price.",
    ],
    dataNotes: [
      "Fatigue, recent form and retirement/injury news are not in the free feed and are not part of the current projection.",
      "Aces, double faults and break-point props are not published by the free feed; no individual stat lines are shown rather than inventing them.",
    ],
  };
}

let cache: { at: number; board: SportsBoard } | null = null;
const CACHE_MS = 90_000;

export function clearTennisCache(): void {
  cache = null;
}

async function loadRankings(tour: "atp" | "wta"): Promise<{ map: Map<string, RankedPlayer>; payload: any | null }> {
  const payload = await espnJson(`https://site.api.espn.com/apis/site/v2/sports/tennis/${tour}/rankings`);
  return { map: payload ? parseTennisRankings(payload) : new Map(), payload };
}

export async function getTennisBoard(opts: { force?: boolean; now?: Date; ignoreSwitch?: boolean } = {}): Promise<SportsBoard> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString();
  if (!opts.ignoreSwitch && !(await isSportEnabled("tennis", { now }))) {
    return {
      sport: "tennis",
      league: "Tennis",
      label: "Tennis",
      generatedAt: stamp,
      season: null,
      seasonPhase: null,
      refresh: { status: "failed", attemptedAt: stamp, sources: [{ name: SPORT_DISABLED_MESSAGE, ok: false }] },
      games: [],
      topPicks: [],
      methods: [],
      dataNotes: [SPORT_DISABLED_MESSAGE],
      disabled: true,
    };
  }
  if (!opts.force && cache && now.getTime() - cache.at < CACHE_MS) return cache.board;
  const [atp, wta] = await Promise.all([
    espnJson(`https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard`, Boolean(opts.force)),
    espnJson(`https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard`, Boolean(opts.force)),
  ]);
  const atpR = atp ? await loadRankings("atp") : { map: new Map<string, RankedPlayer>(), payload: null };
  const wtaR = wta ? await loadRankings("wta") : { map: new Map<string, RankedPlayer>(), payload: null };
  const board = buildTennisBoardFromPayloads({
    atp,
    wta,
    atpRankings: atpR.map,
    wtaRankings: wtaR.map,
    generatedAt: stamp,
  });
  try {
    const propSnap = await loadProplineSportOdds("tennis", "tennis_atp", Boolean(opts.force), now.getTime());
    if (propSnap.fixtures.length) {
      board.dataNotes.push(`PropLine tennis odds loaded (${propSnap.fixtures.length} events).`);
    } else {
      const db = await resolveLedgerDb().catch(() => null);
      const evq = await loadEvqbetSportOdds("tennis_atp", db, now.getTime());
      if (evq.games.length) board.dataNotes.push(`EvqBet tennis backup odds loaded (${evq.games.length} events).`);
    }
  } catch {
    // Odds feed failures never break the Tennis board.
  }
  cache = { at: now.getTime(), board };
  return board;
}
