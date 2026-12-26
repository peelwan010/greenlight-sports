import { NextResponse } from "next/server";
import { verifyApiHeader } from "@/lib/auth";
import { resolveRawProvider } from "@/lib/provider-raw";

export const dynamic = "force-dynamic";

/**
 * Stream one allowlisted odds-provider response to the scheduled snapshot job.
 * The provider keys live in Worker env, so the job never needs its own copies.
 * POST only, so the Pages edge cache never stores a response for this path.
 */
export async function POST(req: Request) {
  if (!(await verifyApiHeader(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let target = "";
  try {
    const body = (await req.json()) as { url?: unknown };
    target = typeof body?.url === "string" ? body.url : "";
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const resolved = resolveRawProvider(target, process.env as Record<string, string | undefined>);
  if ("error" in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  try {
    const upstream = await fetch(resolved.url, {
      headers: resolved.headers,
      signal: AbortSignal.timeout(20_000),
    });
    const headers = new Headers();
    headers.set("content-type", upstream.headers.get("content-type") ?? "application/json");
    headers.set("cache-control", "no-store");
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) headers.set("retry-after", retryAfter);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Upstream fetch failed" }, { status: 502 });
  }
}
