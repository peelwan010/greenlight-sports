/** Free pregame MLB inputs: StatsAPI probable starters + season stats and Open-Meteo venue temperature. */

export interface MlbStarterStats {
  id: string;
  name: string;
  era: number | null;
  innings: number | null;
  strikeoutsPer9: number | null;
  walksPer9: number | null;
  homeRunsPer9: number | null;
  whip: number | null;
}

export interface MlbWeather {
  tempF: number;
  windMph: number | null;
  /** Positive = blowing out toward center field, negative = blowing in (mph). */
  windOutMph: number | null;
  pressureHpa: number | null;
  humidityPct: number | null;
}

export interface MlbGameInputs {
  homeStarter: MlbStarterStats | null;
  awayStarter: MlbStarterStats | null;
  homeBullpenPitches: number | null;
  awayBullpenPitches: number | null;
  weather: MlbWeather | null;
  venue: string | null;
  roof: string | null;
}

export interface MlbTeamForm {
  teamName: string;
  runsFor: number;
  runsAgainst: number;
  games: number;
  weight: number;
}

export interface MlbInputLoad {
  map: Map<string, MlbGameInputs>;
  form: Map<string, MlbTeamForm>;
  attempted: boolean;
  statsApiOk: boolean;
  openMeteoOk: boolean;
  recentOk: boolean;
  bullpenOk: boolean;
}

export interface MlbScheduleGame {
  gamePk: number;
  gameDate: string;
  homeName: string;
  awayName: string;
  homeAbbr: string;
  awayAbbr: string;
  venueId: string;
  venueName: string;
  homePitcherId: string;
  homePitcherName: string;
  awayPitcherId: string;
  awayPitcherName: string;
}

export interface VenueLocation {
  lat: number;
  lon: number;
  roof: string;
  name: string;
  /** Home plate to center field bearing in degrees clockwise from north, when known. */
  azimuthDeg: number | null;
}

export interface VenueForecast {
  times: string[];
  tempC: number[];
  windKmh: number[];
  windDirFromDeg: number[];
  humidityPct: number[];
  pressureHpa: number[];
  elevationM: number;
}

const STATS_API = "https://statsapi.mlb.com/api/v1";
const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
const CACHE_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 7000;

/**
 * Open-air park bearings (home plate -> center field, degrees clockwise from north).
 * Source: retrieved 2026 park orientation table (MLB Stats API venue metadata).
 * Dome/retractable venues are intentionally omitted so their weather stays neutral.
 */
const PARK_AZIMUTH_DEG: Record<string, number> = {
  petcopark: 0,
  progressivefield: 0,
  coorsfield: 4,
  citizensbankpark: 9,
  citifield: 13,
  dodgerstadium: 26,
  nationalspark: 28,
  orioleparkatcamdenyards: 31,
  wrigleyfield: 37,
  angelstadium: 44,
  fenwaypark: 45,
  sutterhealthpark: 46,
  kauffmanstadium: 46,
  buschstadium: 62,
  yankeestadium: 75,
  oraclepark: 85,
  pncpark: 116,
  greatamericanballpark: 122,
  ratefield: 127,
  targetfield: 129,
  truistpark: 145,
  comericapark: 150,
};

const ABBR_ALIASES: Record<string, string> = {
  CHW: "CWS",
  CWS: "CWS",
  WSN: "WSH",
  WSH: "WSH",
  OAK: "ATH",
  ATH: "ATH",
  SDP: "SD",
  SFG: "SF",
  TBR: "TB",
  KCR: "KC",
  ANA: "LAA",
};

function normalized(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizedAbbr(value: unknown): string {
  const abbr = String(value ?? "").toUpperCase();
  return ABBR_ALIASES[abbr] ?? abbr;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Baseball innings use .1/.2 for thirds; turn "112.1" into 112.333 for rate math. */
export function inningsToDecimal(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = String(value ?? "").trim();
  const match = /^(\d+)(?:\.([12]))?$/.exec(raw);
  if (!match) return num(raw);
  const whole = Number(match[1]);
  const outs = match[2] === "1" ? 1 : match[2] === "2" ? 2 : 0;
  return whole + outs / 3;
}

export function parseMlbSchedule(payload: any): MlbScheduleGame[] {
  const out: MlbScheduleGame[] = [];
  const dates: any[] = Array.isArray(payload?.dates) ? payload.dates : [];
  for (const day of dates) {
    const games: any[] = Array.isArray(day?.games) ? day.games : [];
    for (const game of games) {
      const home = game?.teams?.home;
      const away = game?.teams?.away;
      if (!home || !away) continue;
      out.push({
        gamePk: Number(game.gamePk ?? 0),
        gameDate: String(game.gameDate ?? ""),
        homeName: String(home.team?.name ?? ""),
        awayName: String(away.team?.name ?? ""),
        homeAbbr: String(home.team?.abbreviation ?? ""),
        awayAbbr: String(away.team?.abbreviation ?? ""),
        venueId: String(game.venue?.id ?? ""),
        venueName: String(game.venue?.name ?? ""),
        homePitcherId: String(home.probablePitcher?.id ?? ""),
        homePitcherName: String(home.probablePitcher?.fullName ?? ""),
        awayPitcherId: String(away.probablePitcher?.id ?? ""),
        awayPitcherName: String(away.probablePitcher?.fullName ?? ""),
      });
    }
  }
  return out;
}

export function parseMlbPitcherStats(payload: any): Map<string, MlbStarterStats> {
  const out = new Map<string, MlbStarterStats>();
  const people: any[] = Array.isArray(payload?.people) ? payload.people : [];
  for (const person of people) {
    const id = String(person?.id ?? "");
    if (!id) continue;
    const groups: any[] = Array.isArray(person?.stats) ? person.stats : [];
    const pitching = groups.find(
      (g) => String(g?.group?.displayName ?? "").toLowerCase() === "pitching" && String(g?.type?.displayName ?? "").toLowerCase() === "season",
    ) ?? groups.find((g) => String(g?.group?.displayName ?? "").toLowerCase() === "pitching");
    const stat = pitching?.splits?.[0]?.stat;
    if (!stat) continue;
    out.set(id, {
      id,
      name: String(person.fullName ?? ""),
      era: num(stat.era),
      innings: inningsToDecimal(stat.inningsPitched),
      strikeoutsPer9: num(stat.strikeoutsPer9Inn),
      walksPer9: num(stat.walksPer9Inn),
      homeRunsPer9: num(stat.homeRunsPer9),
      whip: num(stat.whip),
    });
  }
  return out;
}

export function parseMlbVenues(payload: any): Map<string, VenueLocation> {
  const out = new Map<string, VenueLocation>();
  const venues: any[] = Array.isArray(payload?.venues) ? payload.venues : [];
  for (const venue of venues) {
    const id = String(venue?.id ?? "");
    const lat = num(venue?.location?.defaultCoordinates?.latitude ?? venue?.location?.coordinates?.latitude);
    const lon = num(venue?.location?.defaultCoordinates?.longitude ?? venue?.location?.coordinates?.longitude);
    if (!id || lat === null || lon === null) continue;
    const name = String(venue?.name ?? "");
    out.set(id, {
      lat,
      lon,
      roof: String(venue?.fieldInfo?.roofType ?? ""),
      name,
      azimuthDeg: PARK_AZIMUTH_DEG[normalized(name)] ?? null,
    });
  }
  return out;
}

function parseForecastObject(payload: any): VenueForecast {
  const hourly = payload?.hourly ?? {};
  const times: string[] = Array.isArray(hourly.time) ? hourly.time.map(String) : [];
  const temps: unknown[] = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
  const winds: unknown[] = Array.isArray(hourly.wind_speed_10m) ? hourly.wind_speed_10m : [];
  const windDirs: unknown[] = Array.isArray(hourly.wind_direction_10m) ? hourly.wind_direction_10m : [];
  const humidity: unknown[] = Array.isArray(hourly.relative_humidity_2m) ? hourly.relative_humidity_2m : [];
  const pressure: unknown[] = Array.isArray(hourly.surface_pressure) ? hourly.surface_pressure : [];
  return {
    times,
    tempC: temps.map((v) => (num(v) ?? Number.NaN)),
    windKmh: winds.map((v) => (num(v) ?? Number.NaN)),
    windDirFromDeg: windDirs.map((v) => (num(v) ?? Number.NaN)),
    humidityPct: humidity.map((v) => (num(v) ?? Number.NaN)),
    pressureHpa: pressure.map((v) => (num(v) ?? Number.NaN)),
    elevationM: num(payload?.elevation) ?? 0,
  };
}

export function parseOpenMeteoForecast(payload: any): VenueForecast[] {
  if (Array.isArray(payload)) return payload.map(parseForecastObject);
  if (payload && typeof payload === "object") return [parseForecastObject(payload)];
  return [];
}

export function weatherAt(
  forecast: VenueForecast | undefined,
  gameDate: string,
  azimuthDeg: number | null = null,
): MlbWeather | null {
  if (!forecast || forecast.times.length === 0) return null;
  const target = Date.parse(gameDate);
  if (!Number.isFinite(target)) return null;
  let best = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < forecast.times.length; i++) {
    const t = Date.parse(`${forecast.times[i]}Z`);
    if (!Number.isFinite(t)) continue;
    const diff = Math.abs(t - target);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  }
  if (best < 0 || bestDiff > 90 * 60_000) return null;
  const tempC = forecast.tempC[best];
  const windKmh = forecast.windKmh[best];
  if (!Number.isFinite(tempC)) return null;
  const humidity = forecast.humidityPct[best];
  const pressure = forecast.pressureHpa[best];
  const elevation = Number.isFinite(forecast.elevationM) ? forecast.elevationM : 0;
  const windMph = Number.isFinite(windKmh) ? windKmh * 0.621371 : null;
  const windFrom = forecast.windDirFromDeg[best];
  let windOutMph: number | null = null;
  if (windMph !== null && Number.isFinite(windFrom) && azimuthDeg !== null && Number.isFinite(azimuthDeg)) {
    // Meteorological wind direction is where the wind comes FROM; blowing toward center field means
    // the air travels along the park bearing, i.e. it comes from bearing + 180.
    windOutMph = -Math.cos(((windFrom - azimuthDeg) * Math.PI) / 180) * windMph;
  }
  return {
    tempF: (tempC * 9) / 5 + 32,
    windMph,
    windOutMph,
    // Normalize station pressure to sea level so park factors keep carrying stadium altitude.
    pressureHpa: Number.isFinite(pressure) ? pressure * Math.exp(elevation / 8434) : null,
    humidityPct: Number.isFinite(humidity) ? humidity : null,
  };
}

/**
 * Time-decayed team scoring form from completed games: each game's weight halves every
 * `halfLifeDays`. Returned keyed by normalized team name.
 */
export function parseMlbRecentForm(
  payload: any,
  referenceDate: string,
  halfLifeDays = 10,
): Map<string, MlbTeamForm> {
  const refMs = Date.parse(`${referenceDate}T23:59:59Z`);
  const acc = new Map<string, { name: string; rf: number; ra: number; games: number; weight: number }>();
  if (!Number.isFinite(refMs)) return new Map();
  const dates: any[] = Array.isArray(payload?.dates) ? payload.dates : [];
  const bump = (name: string, runsFor: number, runsAgainst: number, weight: number) => {
    const key = normalized(name);
    if (!key) return;
    const cur = acc.get(key) ?? { name, rf: 0, ra: 0, games: 0, weight: 0 };
    cur.rf += runsFor * weight;
    cur.ra += runsAgainst * weight;
    cur.games += 1;
    cur.weight += weight;
    acc.set(key, cur);
  };
  for (const day of dates) {
    const games: any[] = Array.isArray(day?.games) ? day.games : [];
    for (const game of games) {
      const state = String(game?.status?.detailedState ?? "");
      if (!/final|completed|game over/i.test(state)) continue;
      const homeRuns = num(game?.linescore?.teams?.home?.runs);
      const awayRuns = num(game?.linescore?.teams?.away?.runs);
      if (homeRuns === null || awayRuns === null) continue;
      const gameMs = Date.parse(`${String(game?.officialDate ?? day?.date ?? "")}T12:00:00Z`);
      if (!Number.isFinite(gameMs)) continue;
      const dayMs = 24 * 3600_000;
      const ageDays = Math.max(0, (refMs - gameMs) / dayMs);
      const weight = Math.pow(2, -ageDays / Math.max(1, halfLifeDays));
      const homeName = String(game?.teams?.home?.team?.name ?? "");
      const awayName = String(game?.teams?.away?.team?.name ?? "");
      if (homeName) bump(homeName, homeRuns, awayRuns, weight);
      if (awayName) bump(awayName, awayRuns, homeRuns, weight);
    }
  }
  const out = new Map<string, MlbTeamForm>();
  for (const [key, v] of acc) {
    if (v.games < 3 || v.weight <= 0) continue;
    out.set(key, {
      teamName: v.name,
      runsFor: v.rf / v.weight,
      runsAgainst: v.ra / v.weight,
      games: v.games,
      weight: v.weight,
    });
  }
  return out;
}

/** Look up a recent-form entry by team display name or abbreviation-normalized name. */
export function formForTeam(form: Map<string, MlbTeamForm> | undefined, name: unknown): MlbTeamForm | null {
  if (!form || form.size === 0) return null;
  return form.get(normalized(name)) ?? null;
}

/** Sum pitches thrown by relievers (gamesStarted = 0) per team from boxscores, keyed by normalized team name. */
export function parseBullpenLoad(boxscores: any[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const box of boxscores) {
    for (const side of ["home", "away"] as const) {
      const team = box?.teams?.[side];
      const name = String(team?.team?.name ?? "");
      const key = normalized(name);
      if (!key) continue;
      const players = team?.players ?? {};
      let pitches = 0;
      for (const entry of Object.values(players) as any[]) {
        const pitching = entry?.stats?.pitching;
        if (!pitching || pitching === null) continue;
        const started = num(pitching.gamesStarted) ?? 0;
        const thrown = num(pitching.numberOfPitches) ?? num(pitching.pitchesThrown);
        if (started === 0 && thrown !== null) pitches += thrown;
      }
      out.set(key, (out.get(key) ?? 0) + pitches);
    }
  }
  return out;
}

export function matchMlbEvents(events: any[], schedule: MlbScheduleGame[]): Map<string, MlbScheduleGame> {
  const matched = new Map<string, MlbScheduleGame>();
  for (const ev of events) {
    const comps: any[] = Array.isArray(ev?.competitions?.[0]?.competitors) ? ev.competitions[0].competitors : [];
    const home = comps.find((c) => c?.homeAway === "home");
    const away = comps.find((c) => c?.homeAway === "away");
    if (!home || !away) continue;
    const homeName = normalized(home.team?.displayName ?? home.team?.name);
    const awayName = normalized(away.team?.displayName ?? away.team?.name);
    const homeAbbr = normalizedAbbr(home.team?.abbreviation);
    const awayAbbr = normalizedAbbr(away.team?.abbreviation);
    const match = schedule.find((g) => {
      const nameMatch = normalized(g.homeName) === homeName && normalized(g.awayName) === awayName;
      const abbrMatch = normalizedAbbr(g.homeAbbr) === homeAbbr && normalizedAbbr(g.awayAbbr) === awayAbbr;
      return nameMatch || abbrMatch;
    });
    if (match && ev?.id !== undefined) matched.set(String(ev.id), match);
  }
  return matched;
}

export function assembleMlbInputs(args: {
  events: any[];
  schedule: MlbScheduleGame[];
  pitchers: Map<string, MlbStarterStats>;
  venues: Map<string, VenueLocation>;
  forecasts: Map<string, VenueForecast>;
  bullpen?: Map<string, number>;
}): Map<string, MlbGameInputs> {
  const matched = matchMlbEvents(args.events, args.schedule);
  const out = new Map<string, MlbGameInputs>();
  for (const ev of args.events) {
    const eventId = String(ev?.id ?? "");
    if (!eventId) continue;
    const game = matched.get(eventId);
    if (!game) {
      out.set(eventId, {
        homeStarter: null,
        awayStarter: null,
        homeBullpenPitches: null,
        awayBullpenPitches: null,
        weather: null,
        venue: null,
        roof: null,
      });
      continue;
    }
    const venue = args.venues.get(game.venueId);
    const roof = venue?.roof ?? null;
    const openAir = !roof || /open/i.test(roof);
    const forecast = args.forecasts.get(game.venueId);
    const weather = openAir ? weatherAt(forecast, game.gameDate || String(ev.date ?? ""), venue?.azimuthDeg ?? null) : null;
    out.set(eventId, {
      homeStarter: game.homePitcherId ? args.pitchers.get(game.homePitcherId) ?? null : null,
      awayStarter: game.awayPitcherId ? args.pitchers.get(game.awayPitcherId) ?? null : null,
      homeBullpenPitches: args.bullpen?.get(normalized(game.homeName)) ?? null,
      awayBullpenPitches: args.bullpen?.get(normalized(game.awayName)) ?? null,
      weather,
      venue: game.venueName || venue?.name || null,
      roof,
    });
  }
  return out;
}

export async function fetchJson(url: string): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "GreenLightSports/1.0 (free inputs)", Accept: "application/json" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface InputCacheEntry {
  key: string;
  at: number;
  value: MlbInputLoad;
}

let cache: InputCacheEntry | null = null;

export function clearMlbInputsCache(): void {
  cache = null;
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function loadMlbInputs(events: any[], seasonYear: number, now = Date.now()): Promise<MlbInputLoad> {
  const empty: MlbInputLoad = {
    map: new Map(),
    form: new Map(),
    attempted: false,
    statsApiOk: false,
    openMeteoOk: false,
    recentOk: false,
    bullpenOk: false,
  };
  if (events.length === 0) return empty;
  const key = `${seasonYear}:${events.map((e) => String(e?.id ?? "")).join(",")}`;
  if (cache && cache.key === key && now - cache.at < CACHE_MS) return cache.value;

  const dates = events
    .map((e) => Date.parse(String(e?.date ?? "")))
    .filter((t) => Number.isFinite(t));
  const dayMs = 24 * 3600_000;
  const startDay = isoDay(Math.min(...(dates.length ? dates : [now])) - dayMs);
  const endDay = isoDay(Math.max(...(dates.length ? dates : [now])) + dayMs);
  const scheduleUrl = `${STATS_API}/schedule?sportId=1&startDate=${startDay}&endDate=${endDay}&hydrate=probablePitcher,venue,team`;
  const schedulePayload = await fetchJson(scheduleUrl);
  const schedule = parseMlbSchedule(schedulePayload);
  const statsApiOk = schedulePayload !== null && schedule.length > 0;

  const pitcherIds = new Set<string>();
  const venueIds = new Set<string>();
  for (const game of schedule) {
    if (game.homePitcherId) pitcherIds.add(game.homePitcherId);
    if (game.awayPitcherId) pitcherIds.add(game.awayPitcherId);
    if (game.venueId) venueIds.add(game.venueId);
  }

  let pitchers = new Map<string, MlbStarterStats>();
  if (pitcherIds.size > 0) {
    const hydrate = encodeURIComponent(`stats(group=[pitching],type=[season],season=${seasonYear})`);
    const payload = await fetchJson(`${STATS_API}/people?personIds=${[...pitcherIds].join(",")}&hydrate=${hydrate}`);
    pitchers = parseMlbPitcherStats(payload);
  }

  let venues = new Map<string, VenueLocation>();
  if (venueIds.size > 0) {
    const payload = await fetchJson(`${STATS_API}/venues?venueIds=${[...venueIds].join(",")}&hydrate=location,fieldInfo`);
    venues = parseMlbVenues(payload);
  }

  const openVenues = [...venues.entries()].filter(([, venue]) => !venue.roof || /open/i.test(venue.roof));
  const forecasts = new Map<string, VenueForecast>();
  let openMeteoOk = false;
  if (openVenues.length > 0) {
    const lats = openVenues.map(([, v]) => v.lat.toFixed(4)).join(",");
    const lons = openVenues.map(([, v]) => v.lon.toFixed(4)).join(",");
    const payload = await fetchJson(`${OPEN_METEO}?latitude=${lats}&longitude=${lons}&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,relative_humidity_2m,surface_pressure&forecast_days=3&timezone=UTC`);
    const parsed = parseOpenMeteoForecast(payload);
    openMeteoOk = parsed.length === openVenues.length;
    openVenues.forEach(([venueId], index) => {
      const forecast = parsed[index];
      if (forecast) forecasts.set(venueId, forecast);
    });
  } else if (venues.size > 0) {
    openMeteoOk = true;
  }

  // Recent scoring form over the 21 days ending with the latest board date.
  const maxEventMs = dates.length ? Math.max(...dates) : now;
  const refDay = isoDay(maxEventMs);
  const recentStart = isoDay(maxEventMs - 21 * dayMs);
  const recentPayload = await fetchJson(`${STATS_API}/schedule?sportId=1&startDate=${recentStart}&endDate=${refDay}&hydrate=linescore,team`);
  const form = parseMlbRecentForm(recentPayload, refDay);
  const recentOk = recentPayload !== null && form.size > 0;

  // Bullpen workload: reliever pitches over the two days before the board date.
  const recentDates: string[] = Array.isArray(recentPayload?.dates) ? recentPayload.dates.map((d: any) => String(d?.date ?? "")) : [];
  const lastTwoDays = new Set(recentDates.filter((d) => d < refDay).slice(-2));
  const boxPks: number[] = [];
  for (const day of Array.isArray(recentPayload?.dates) ? recentPayload.dates : []) {
    if (!lastTwoDays.has(String(day?.date ?? ""))) continue;
    for (const game of Array.isArray(day?.games) ? day.games : []) {
      const state = String(game?.status?.detailedState ?? "");
      if (!/final|completed|game over/i.test(state)) continue;
      const pk = Number(game?.gamePk ?? 0);
      if (pk) boxPks.push(pk);
    }
  }
  let bullpen = new Map<string, number>();
  if (boxPks.length > 0) {
    const boxes = await Promise.all(boxPks.slice(0, 30).map((pk) => fetchJson(`${STATS_API}/game/${pk}/boxscore`)));
    bullpen = parseBullpenLoad(boxes.filter((b) => b !== null));
  }
  const bullpenOk = boxPks.length === 0 ? false : bullpen.size > 0;

  const map = assembleMlbInputs({ events, schedule, pitchers, venues, forecasts, bullpen });
  const value: MlbInputLoad = { map, form, attempted: true, statsApiOk, openMeteoOk, recentOk, bullpenOk };
  cache = { key, at: now, value };
  return value;
}
