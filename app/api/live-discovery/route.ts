import { discoverLiveGames, type LiveDiscovery } from "@/lib/live-discovery";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 20_000;
let cached: { at: number; data: LiveDiscovery } | null = null;

// No-write edge cache: serves ESPN scoreboard data without touching D1 or snapshots.
export async function GET() {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return Response.json(cached.data, { headers: { "Cache-Control": "no-store", "X-Discovery-Cache": "hit" } });
  }
  try {
    const data = await discoverLiveGames();
    cached = { at: now, data };
    return Response.json(data, { headers: { "Cache-Control": "no-store", "X-Discovery-Cache": "miss" } });
  } catch (e) {
    const message = e instanceof Error ? e.message : "discovery failed";
    if (cached) {
      return Response.json(cached.data, { headers: { "Cache-Control": "no-store", "X-Discovery-Cache": "stale" } });
    }
    return Response.json({ checkedAt: new Date(now).toISOString(), live: 0, counts: { football: 0, basketball: 0, mlb: 0, tennis: 0 }, games: [], errors: [message], failed: true }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
