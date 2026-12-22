export type CompetitionKind = "league" | "cup" | "continental" | "international" | "qualifier";

export interface Competition {
  id: string;
  espn: string | null;
  name: string;
  short: string;
  country: string;
  kind: CompetitionKind;
  /** Fixtures can be collected from a supported provider. */
  fixtureSupported: boolean;
  /** A calibrated prediction model exists for this competition. */
  predictionSupported: boolean;
  /** Shown in the default board view. */
  primary: boolean;
  note?: string;
}

/**
 * Single competition registry for the application. Model-backed leagues are the
 * eight leagues trained in data/football.json; cup and international fixtures are
 * collected through the same ESPN scoreboard endpoint but never given predictions.
 */
export const COMPETITIONS: Competition[] = [
  { id: "eng.1", espn: "eng.1", name: "Premier League", short: "EPL", country: "England", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "esp.1", espn: "esp.1", name: "La Liga", short: "La Liga", country: "Spain", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "ita.1", espn: "ita.1", name: "Serie A", short: "Serie A", country: "Italy", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "ger.1", espn: "ger.1", name: "Bundesliga", short: "Bundesliga", country: "Germany", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "fra.1", espn: "fra.1", name: "Ligue 1", short: "Ligue 1", country: "France", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "ned.1", espn: "ned.1", name: "Eredivisie", short: "Eredivisie", country: "Netherlands", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "por.1", espn: "por.1", name: "Primeira Liga", short: "Primeira", country: "Portugal", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "eng.2", espn: "eng.2", name: "Championship", short: "EFL Champ", country: "England", kind: "league", fixtureSupported: true, predictionSupported: true, primary: true },

  { id: "uefa.champions", espn: "uefa.champions", name: "UEFA Champions League", short: "UCL", country: "Europe", kind: "continental", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "uefa.europa", espn: "uefa.europa", name: "UEFA Europa League", short: "UEL", country: "Europe", kind: "continental", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "uefa.europa.conf", espn: "uefa.europa.conf", name: "UEFA Conference League", short: "UECL", country: "Europe", kind: "continental", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "uefa.super_cup", espn: "uefa.super_cup", name: "UEFA Super Cup", short: "UEFA SC", country: "Europe", kind: "continental", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "uefa.champions_qual", espn: "uefa.champions_qual", name: "UEFA Champions League Qualifying", short: "UCL Qual", country: "Europe", kind: "qualifier", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "uefa.europa_qual", espn: "uefa.europa_qual", name: "UEFA Europa League Qualifying", short: "UEL Qual", country: "Europe", kind: "qualifier", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "uefa.europa.conf_qual", espn: "uefa.europa.conf_qual", name: "UEFA Conference League Qualifying", short: "UECL Qual", country: "Europe", kind: "qualifier", fixtureSupported: true, predictionSupported: true, primary: false },

  { id: "eng.fa", espn: "eng.fa", name: "English FA Cup", short: "FA Cup", country: "England", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "eng.league_cup", espn: "eng.league_cup", name: "English Carabao Cup", short: "Carabao Cup", country: "England", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "eng.trophy", espn: "eng.trophy", name: "English EFL Trophy", short: "EFL Trophy", country: "England", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "esp.copa_del_rey", espn: "esp.copa_del_rey", name: "Spanish Copa del Rey", short: "Copa del Rey", country: "Spain", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "esp.super_cup", espn: "esp.super_cup", name: "Spanish Supercopa", short: "Supercopa", country: "Spain", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "ita.coppa_italia", espn: "ita.coppa_italia", name: "Coppa Italia", short: "Coppa Italia", country: "Italy", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "ita.super_cup", espn: "ita.super_cup", name: "Italian Supercoppa", short: "Supercoppa", country: "Italy", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "ger.dfb_pokal", espn: "ger.dfb_pokal", name: "German Cup", short: "DFB-Pokal", country: "Germany", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "ger.super_cup", espn: "ger.super_cup", name: "German Supercup", short: "DFL Supercup", country: "Germany", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "fra.coupe_de_france", espn: "fra.coupe_de_france", name: "Coupe de France", short: "Coupe de France", country: "France", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "fra.super_cup", espn: "fra.super_cup", name: "French Trophee des Champions", short: "Trophee", country: "France", kind: "cup", fixtureSupported: true, predictionSupported: true, primary: false },

  { id: "por.taca_de_portugal", espn: null, name: "Taca de Portugal", short: "Taca", country: "Portugal", kind: "cup", fixtureSupported: false, predictionSupported: false, primary: false, note: "ESPN does not publish a scoreboard for this competition." },
  { id: "por.league_cup", espn: null, name: "Taca da Liga", short: "Taca Liga", country: "Portugal", kind: "cup", fixtureSupported: false, predictionSupported: false, primary: false, note: "ESPN does not publish a scoreboard for this competition." },

  { id: "fifa.world", espn: "fifa.world", name: "FIFA World Cup", short: "World Cup", country: "World", kind: "international", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "fifa.worldq.uefa", espn: "fifa.worldq.uefa", name: "FIFA World Cup Qualifying - UEFA", short: "WC Qual", country: "Europe", kind: "qualifier", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "uefa.euro", espn: "uefa.euro", name: "UEFA European Championship", short: "Euro", country: "Europe", kind: "international", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "uefa.euroq", espn: "uefa.euroq", name: "UEFA European Championship Qualifying", short: "Euro Qual", country: "Europe", kind: "qualifier", fixtureSupported: true, predictionSupported: true, primary: false },
  { id: "uefa.nations", espn: "uefa.nations", name: "UEFA Nations League", short: "Nations League", country: "Europe", kind: "international", fixtureSupported: true, predictionSupported: true, primary: true },
  { id: "conmebol.america", espn: "conmebol.america", name: "Copa America", short: "Copa America", country: "South America", kind: "international", fixtureSupported: true, predictionSupported: true, primary: true },
];

export function competitionByEspn(espn: string | null | undefined): Competition | undefined {
  if (!espn) return undefined;
  return COMPETITIONS.find((c) => c.espn === espn);
}

export function competitionById(id: string): Competition | undefined {
  return COMPETITIONS.find((c) => c.id === id);
}

export function fixtureCompetitions(): Competition[] {
  return COMPETITIONS.filter((c) => c.fixtureSupported && c.espn);
}

export function predictionCompetitions(): Competition[] {
  return COMPETITIONS.filter((c) => c.predictionSupported && c.espn);
}
