const NAME_SUFFIX = /\s+(jr|sr|ii|iii|iv|v)$/i;
const CACHE_LIMIT = 5000;

function cached<K, V>(map: Map<K, V>, key: K, compute: () => V): V {
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  const value = compute();
  if (map.size >= CACHE_LIMIT) map.clear();
  map.set(key, value);
  return value;
}

const normTextCache = new Map<string, string>();

export function normText(raw: unknown): string {
  const key = String(raw ?? "");
  return cached(normTextCache, key, () =>
    key
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

const personNameCache = new Map<string, string>();

export function normPersonName(raw: unknown): string {
  const base = normText(raw);
  return cached(personNameCache, base, () => base.replace(NAME_SUFFIX, "").trim());
}

const tokensCache = new Map<string, string[]>();

export function personTokens(raw: unknown): string[] {
  const name = normPersonName(raw);
  return cached(tokensCache, name, () => name.split(" ").filter(Boolean));
}

/** Matches bookmaker player names to our player names without dropping real lines. */
export function playerNamesMatch(marketName: unknown, playerName: unknown): boolean {
  const a = personTokens(marketName);
  const b = personTokens(playerName);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  const lastA = a[a.length - 1];
  const lastB = b[b.length - 1];
  if (lastA !== lastB) return false;
  const firstA = a[0];
  const firstB = b[0];
  if (firstA === firstB) return true;
  if (firstA.length === 1 || firstB.length === 1) return firstA[0] === firstB[0];
  return a.length === 1 || b.length === 1;
}

const TEAM_ALIASES: Record<string, string[]> = {
  ATL: ["atlanta", "hawks"],
  BOS: ["boston", "celtics"],
  BKN: ["brooklyn", "nets"],
  CHA: ["charlotte", "hornets"],
  CHI: ["chicago", "bulls"],
  CLE: ["cleveland", "cavaliers", "cavs"],
  DAL: ["dallas", "mavericks", "mavs"],
  DEN: ["denver", "nuggets"],
  DET: ["detroit", "pistons"],
  GSW: ["golden state", "warriors", "gs"],
  HOU: ["houston", "rockets"],
  IND: ["indiana", "pacers"],
  LAC: ["la clippers", "los angeles clippers", "clippers"],
  LAL: ["la lakers", "los angeles lakers", "lakers"],
  MEM: ["memphis", "grizzlies"],
  MIA: ["miami", "heat"],
  MIL: ["milwaukee", "bucks"],
  MIN: ["minnesota", "timberwolves", "wolves"],
  NOP: ["new orleans", "pelicans"],
  NYK: ["new york", "knicks", "ny"],
  OKC: ["oklahoma city", "thunder", "okc"],
  ORL: ["orlando", "magic"],
  PHI: ["philadelphia", "76ers", "sixers"],
  PHX: ["phoenix", "suns"],
  POR: ["portland", "trail blazers", "trailblazers", "blazers"],
  SAC: ["sacramento", "kings"],
  SAS: ["san antonio", "spurs"],
  TOR: ["toronto", "raptors"],
  UTA: ["utah", "jazz"],
  WAS: ["washington", "wizards"],
  WSH: ["washington", "wizards"],
};

const TEAM_ABBR_ALIAS: Record<string, string> = {
  GS: "GSW",
  NO: "NOP",
  NY: "NYK",
  SA: "SAS",
  UTAH: "UTA",
  WSH: "WAS",
  PHO: "PHX",
  BRK: "BKN",
  CHO: "CHA",
};

const abbrCache = new Map<string, string>();

export function canonicalAbbr(raw: unknown): string {
  const base = normText(raw);
  return cached(abbrCache, base, () => {
    const up = base.toUpperCase().replace(/\s+/g, "");
    return TEAM_ABBR_ALIAS[up] ?? up;
  });
}

const aliasesCache = new Map<string, string[]>();

function teamKey(team: { abbr?: string; name?: string; short?: string }): string {
  return `${team.abbr ?? ""}\u0000${team.name ?? ""}\u0000${team.short ?? ""}`;
}

export function teamAliases(team: { abbr?: string; name?: string; short?: string }): string[] {
  return cached(aliasesCache, teamKey(team), () => {
    const aliases = new Set<string>();
    const abbr = canonicalAbbr(team.abbr);
    if (abbr) aliases.add(abbr);
    if (team.name) aliases.add(normText(team.name));
    if (team.short) aliases.add(normText(team.short));
    for (const key of [abbr, canonicalAbbr(team.abbr), String(team.abbr ?? "").toUpperCase()]) {
      for (const alias of TEAM_ALIASES[key] ?? []) aliases.add(alias);
    }
    return [...aliases].filter(Boolean);
  });
}

const stripCache = new Map<string, string>();

function stripClubWords(norm: string): string {
  return cached(stripCache, norm, () =>
    norm.replace(/\b(fc|cf|afc|sc|club|basketball|nba|the)\b/g, " ").replace(/\s+/g, " ").trim(),
  );
}

const strippedAliasesCache = new Map<string, { aliases: string[]; tokens: string[][] }>();

function strippedAliases(team: { abbr?: string; name?: string; short?: string }) {
  return cached(strippedAliasesCache, teamKey(team), () => {
    const aliases = teamAliases(team).map(stripClubWords).filter(Boolean);
    return { aliases, tokens: aliases.map((a) => a.split(" ").filter(Boolean)) };
  });
}

const matchCache = new Map<string, boolean>();

/** True when a provider's team text names our team, including city, nickname, abbreviation or "Trail Blazers" spacing. */
export function teamNamesMatch(candidate: unknown, team: { abbr?: string; name?: string; short?: string }): boolean {
  const key = `${String(candidate ?? "")}\u0000${teamKey(team)}`;
  return cached(matchCache, key, () => {
    const raw = normText(candidate);
    if (!raw) return false;
    const cand = stripClubWords(raw);
    if (!cand) return false;
    const { aliases, tokens } = strippedAliases(team);
    for (const alias of aliases) {
      if (cand === alias) return true;
      if (alias.length >= 4 && (cand.includes(alias) || alias.includes(cand))) return true;
    }
    const candTokens = cand.split(" ").filter(Boolean);
    if (candTokens.length === 1) {
      for (const aliasTokens of tokens) {
        if (aliasTokens.includes(candTokens[0])) return true;
      }
    }
    return false;
  });
}

export const NBA_TEAM_NAMES: Record<string, string> = {
  ATL: "Atlanta Hawks",
  BOS: "Boston Celtics",
  BKN: "Brooklyn Nets",
  CHA: "Charlotte Hornets",
  CHI: "Chicago Bulls",
  CLE: "Cleveland Cavaliers",
  DAL: "Dallas Mavericks",
  DEN: "Denver Nuggets",
  DET: "Detroit Pistons",
  GSW: "Golden State Warriors",
  HOU: "Houston Rockets",
  IND: "Indiana Pacers",
  LAC: "Los Angeles Clippers",
  LAL: "Los Angeles Lakers",
  MEM: "Memphis Grizzlies",
  MIA: "Miami Heat",
  MIL: "Milwaukee Bucks",
  MIN: "Minnesota Timberwolves",
  NOP: "New Orleans Pelicans",
  NYK: "New York Knicks",
  OKC: "Oklahoma City Thunder",
  ORL: "Orlando Magic",
  PHI: "Philadelphia 76ers",
  PHX: "Phoenix Suns",
  POR: "Portland Trail Blazers",
  SAC: "Sacramento Kings",
  SAS: "San Antonio Spurs",
  TOR: "Toronto Raptors",
  UTA: "Utah Jazz",
  WAS: "Washington Wizards",
};

export function quoteAgeSec(stamp: unknown, nowMs: number = Date.now()): number | null {
  if (stamp === null || stamp === undefined) return null;
  const at = typeof stamp === "number" ? stamp : Date.parse(String(stamp));
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.round((nowMs - at) / 1000));
}

export const PREGAME_QUOTE_MAX_AGE_MS = 10 * 60_000;
export const LIVE_QUOTE_MAX_AGE_MS = 3 * 60_000;

export function quoteFreshness(
  stamp: unknown,
  nowMs: number,
  phase: "pre" | "live" = "pre",
): { fresh: boolean; ageSec: number | null } {
  const ageSec = quoteAgeSec(stamp, nowMs);
  if (ageSec === null) return { fresh: false, ageSec: null };
  const maxMs = phase === "live" ? LIVE_QUOTE_MAX_AGE_MS : PREGAME_QUOTE_MAX_AGE_MS;
  return { fresh: ageSec * 1000 <= maxMs, ageSec };
}
