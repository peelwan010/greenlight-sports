/* eslint-disable @typescript-eslint/no-explicit-any */

export type AvailabilityStatus = "out" | "doubtful" | "questionable" | "probable" | "available";

export interface AvailabilityPlayer {
  id: string;
  name: string;
  pos: string;
  status: AvailabilityStatus;
  note: string | null;
}

export interface LineupPlayer {
  name: string;
  pos: string;
  starter: boolean;
}

export interface TeamIntel {
  team: string;
  teamId: string | null;
  injuries: AvailabilityPlayer[];
  out: AvailabilityPlayer[];
  doubtful: AvailabilityPlayer[];
  questionable: AvailabilityPlayer[];
  probable: AvailabilityPlayer[];
  lineupStatus: "confirmed" | "not_announced" | "unavailable";
  lineup: LineupPlayer[];
  restDays: number | null;
  matchesLast14: number;
  congestion: "normal" | "busy" | "very_busy" | "unknown";
  restLabel: string;
}

export interface MatchIntel {
  home: TeamIntel;
  away: TeamIntel;
  fetchedAt: string;
  source: string;
}

const SEVERITY: Record<AvailabilityStatus, number> = {
  out: 4, doubtful: 3, questionable: 2, probable: 1, available: 0,
};

export function normalizeAvailability(raw: unknown): AvailabilityStatus {
  const s = String(raw ?? "").toLowerCase().trim();
  if (!s) return "questionable";
  if (/(^|\b)(out|o|injured reserve|ir|suspended|suspension|inactive|not with team)(\b|$)/.test(s)) return "out";
  if (/(^|\b)(doubtful|d)(\b|$)/.test(s)) return "doubtful";
  if (/(questionable|game.?time|day.?to.?day|gtd|q)/.test(s)) return "questionable";
  if (/(probable|p)/.test(s)) return "probable";
  return "available";
}

export function availabilityWeight(status: AvailabilityStatus): number {
  if (status === "out") return 1;
  if (status === "doubtful") return 0.75;
  if (status === "questionable") return 0.5;
  if (status === "probable") return 0.15;
  return 0;
}

export function parseAvailability(entries: any[]): AvailabilityPlayer[] {
  const map = new Map<string, AvailabilityPlayer>();
  for (const raw of entries ?? []) {
    if (!raw) continue;
    const entry = typeof raw === "string" ? { status: raw } : raw;
    const person = entry.athlete ?? entry;
    if (!person) continue;
    const name = String(person.displayName ?? person.fullName ?? person.name ?? "").trim();
    if (!name) continue;
    const id = String(person.id ?? name);
    const pos = String(person.position?.abbreviation ?? person.position?.name ?? person.position ?? "").trim();
    const status = normalizeAvailability(entry.status ?? entry.type?.description ?? entry.type?.name ?? person.status?.abbreviation);
    if (status === "available") continue;
    const noteRaw = entry.details?.type ?? entry.shortComment ?? entry.longComment ?? entry.type?.description ?? entry.type?.name ?? null;
    const player: AvailabilityPlayer = { id, name, pos, status, note: noteRaw ? String(noteRaw) : null };
    const prev = map.get(id);
    if (!prev || SEVERITY[player.status] > SEVERITY[prev.status]) map.set(id, player);
  }
  return [...map.values()].sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status] || a.name.localeCompare(b.name));
}

export function parseRosterInjuries(rosterJson: any): AvailabilityPlayer[] {
  const entries: any[] = [];
  for (const athlete of rosterJson?.athletes ?? []) {
    for (const injury of athlete?.injuries ?? []) {
      entries.push(typeof injury === "string" ? { status: injury, athlete } : { ...injury, athlete });
    }
  }
  return parseAvailability(entries);
}

export function lineupFromRosters(rosters: any[], teamId: string | null, teamAbbr?: string): { status: TeamIntel["lineupStatus"]; lineup: LineupPlayer[] } {
  if (!Array.isArray(rosters) || !rosters.length) return { status: "not_announced", lineup: [] };
  const block = rosters.find((r) => teamId && String(r?.team?.id ?? "") === String(teamId))
    ?? rosters.find((r) => teamAbbr && r?.team?.abbreviation === teamAbbr);
  const raw = block?.roster ?? block?.athletes ?? [];
  if (!raw.length) return { status: "not_announced", lineup: [] };
  const players: LineupPlayer[] = raw.map((entry: any) => {
    const a = entry?.athlete ?? entry;
    return {
      name: String(a?.displayName ?? a?.fullName ?? a?.name ?? "").trim(),
      pos: String(a?.position?.abbreviation ?? a?.position?.name ?? "").trim(),
      starter: Boolean(entry?.starter ?? a?.starter),
    };
  }).filter((p: LineupPlayer) => p.name);
  const starters = players.filter((p) => p.starter);
  if (starters.length >= 11) return { status: "confirmed", lineup: starters };
  return { status: "not_announced", lineup: [] };
}

export function restFromDates(team: string, lastDates: string[], kickoff: string): Pick<TeamIntel, "team" | "restDays" | "matchesLast14" | "congestion" | "restLabel"> {
  const kick = +new Date(kickoff);
  const times = lastDates
    .map((d) => +new Date(d))
    .filter((t) => Number.isFinite(t) && t <= kick)
    .sort((a, b) => b - a);
  const last = times[0];
  const restDays = last === undefined ? null : Math.max(0, Math.floor((kick - last) / 86400000));
  const matchesLast14 = times.filter((t) => kick - t <= 14 * 86400000).length;
  const congestion: TeamIntel["congestion"] = !times.length ? "unknown" : matchesLast14 >= 4 ? "very_busy" : matchesLast14 >= 3 ? "busy" : "normal";
  const restLabel = restDays === null
    ? "No recent match date published"
    : restDays === 0
      ? "Playing today (second game in under 24 hours)"
      : restDays === 1
        ? "1 day since last match (back-to-back)"
        : restDays === 2
          ? "2 days since last match (short turnaround)"
          : `${restDays} days since last match`;
  return { team, restDays, matchesLast14, congestion, restLabel };
}

export function makeTeamIntel(args: {
  team: string;
  teamId?: string | null;
  injuries?: AvailabilityPlayer[];
  lineupStatus?: TeamIntel["lineupStatus"];
  lineup?: LineupPlayer[];
  rest?: Pick<TeamIntel, "restDays" | "matchesLast14" | "congestion" | "restLabel">;
}): TeamIntel {
  const injuries = [...(args.injuries ?? [])].sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status] || a.name.localeCompare(b.name));
  return {
    team: args.team,
    teamId: args.teamId ?? null,
    injuries,
    out: injuries.filter((p) => p.status === "out"),
    doubtful: injuries.filter((p) => p.status === "doubtful"),
    questionable: injuries.filter((p) => p.status === "questionable"),
    probable: injuries.filter((p) => p.status === "probable"),
    lineupStatus: args.lineupStatus ?? "unavailable",
    lineup: args.lineup ?? [],
    restDays: args.rest?.restDays ?? null,
    matchesLast14: args.rest?.matchesLast14 ?? 0,
    congestion: args.rest?.congestion ?? "unknown",
    restLabel: args.rest?.restLabel ?? "No recent match date published",
  };
}

export function emptyMatchIntel(home: string, away: string): MatchIntel {
  return {
    home: makeTeamIntel({ team: home }),
    away: makeTeamIntel({ team: away }),
    fetchedAt: new Date().toISOString(),
    source: "ESPN game summary",
  };
}

export function summarizeAvailability(t: TeamIntel): string {
  if (!t.injuries.length) return "no players flagged out or doubtful";
  const parts: string[] = [];
  if (t.out.length) parts.push(`${t.out.length} out (${t.out.map((p) => p.name).slice(0, 3).join(", ")}${t.out.length > 3 ? ", …" : ""})`);
  if (t.doubtful.length) parts.push(`${t.doubtful.length} doubtful (${t.doubtful.map((p) => p.name).slice(0, 2).join(", ")})`);
  if (t.questionable.length) parts.push(`${t.questionable.length} questionable (${t.questionable.map((p) => p.name).slice(0, 2).join(", ")})`);
  if (t.probable.length) parts.push(`${t.probable.length} probable`);
  return parts.join("; ");
}

export function buildBasketballIntel(args: {
  summary: any;
  home: { abbr: string; teamId?: string | null };
  away: { abbr: string; teamId?: string | null };
  kickoff: string;
  homeDates: string[];
  awayDates: string[];
}): MatchIntel {
  const blocks: any[] = args.summary?.injuries ?? [];
  const injuriesFor = (abbr: string) => {
    const block = blocks.find((b) => String(b?.team?.abbreviation ?? "").toUpperCase() === abbr.toUpperCase());
    return parseAvailability(block?.injuries ?? []);
  };
  const homeInjuries = injuriesFor(args.home.abbr);
  const awayInjuries = injuriesFor(args.away.abbr);
  const home = makeTeamIntel({
    team: args.home.abbr, teamId: args.home.teamId, injuries: homeInjuries,
    lineupStatus: "unavailable", rest: restFromDates(args.home.abbr, args.homeDates, args.kickoff),
  });
  const away = makeTeamIntel({
    team: args.away.abbr, teamId: args.away.teamId, injuries: awayInjuries,
    lineupStatus: "unavailable", rest: restFromDates(args.away.abbr, args.awayDates, args.kickoff),
  });
  return { home, away, fetchedAt: new Date().toISOString(), source: "ESPN NBA game summary injury report" };
}

export function soccerLastDates(summary: any, teamId: string | null, teamAbbr: string, fallbackDates: string[]): string[] {
  const blocks: any[] = summary?.lastFiveGames ?? [];
  const block = blocks.find((b) => teamId && String(b?.team?.id ?? "") === String(teamId))
    ?? blocks.find((b) => String(b?.team?.abbreviation ?? "").toUpperCase() === teamAbbr.toUpperCase());
  const dates = (block?.events ?? []).map((e: any) => e?.gameDate).filter(Boolean);
  return dates.length ? dates : fallbackDates;
}

export function buildSoccerIntel(args: {
  summary: any;
  home: { abbr: string; teamId?: string | null };
  away: { abbr: string; teamId?: string | null };
  kickoff: string;
  homeDates: string[];
  awayDates: string[];
  homeInjuries: AvailabilityPlayer[];
  awayInjuries: AvailabilityPlayer[];
}): MatchIntel {
  const homeLineup = lineupFromRosters(args.summary?.rosters ?? [], args.home.teamId ?? null, args.home.abbr);
  const awayLineup = lineupFromRosters(args.summary?.rosters ?? [], args.away.teamId ?? null, args.away.abbr);
  const home = makeTeamIntel({
    team: args.home.abbr, teamId: args.home.teamId, injuries: args.homeInjuries,
    lineupStatus: homeLineup.status, lineup: homeLineup.lineup,
    rest: restFromDates(args.home.abbr, soccerLastDates(args.summary, args.home.teamId ?? null, args.home.abbr, args.homeDates), args.kickoff),
  });
  const away = makeTeamIntel({
    team: args.away.abbr, teamId: args.away.teamId, injuries: args.awayInjuries,
    lineupStatus: awayLineup.status, lineup: awayLineup.lineup,
    rest: restFromDates(args.away.abbr, soccerLastDates(args.summary, args.away.teamId ?? null, args.away.abbr, args.awayDates), args.kickoff),
  });
  return { home, away, fetchedAt: new Date().toISOString(), source: "ESPN match summary, team roster injury flags & last-five dates" };
}
