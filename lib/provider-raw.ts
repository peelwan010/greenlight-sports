/** Keyed odds providers the scheduled snapshot job fetches through the Worker (the keys stay in Worker env). */
export interface RawProvider {
  host: string;
  envKey: string;
  headers(key: string): Record<string, string>;
}

export const RAW_PROVIDERS: RawProvider[] = [
  { host: "api.prop-line.com", envKey: "PROPLINE_API_KEY", headers: (key) => ({ "X-API-Key": key }) },
  { host: "evqbet.com", envKey: "EVQBET_API_KEY", headers: (key) => ({ Authorization: `Bearer ${key}` }) },
  { host: "data.unabated.com", envKey: "UNABATED_API_KEY", headers: (key) => ({ "X-Api-Key": key }) },
];

/** Resolve an allowlisted upstream URL and its secret header. Returns an error for any other host. */
export function resolveRawProvider(
  target: string,
  env: Record<string, string | undefined>,
): { url: string; headers: Record<string, string> } | { error: string; status: number } {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { error: "Invalid url", status: 400 };
  }
  if (url.protocol !== "https:") return { error: "Only https urls are allowed", status: 400 };
  const provider = RAW_PROVIDERS.find((p) => url.hostname === p.host || url.hostname.endsWith(`.${p.host}`));
  if (!provider) return { error: "Host is not an allowlisted odds provider", status: 400 };
  const key = env[provider.envKey]?.trim();
  if (!key) return { error: `${provider.envKey} is not configured`, status: 503 };
  return { url: url.toString(), headers: { Accept: "application/json", ...provider.headers(key) } };
}
