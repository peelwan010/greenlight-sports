// Pages proxy in front of the OpenNext Worker.
// The Worker runs on a small CPU budget, so heavy SSR responses can occasionally
// fail with "Worker exceeded CPU time limit". This proxy caches successful GET
// responses at the edge (Workers Cache API), refreshes them in the background
// (stale-while-revalidate), retries failed origin calls and serves a stale copy
// whenever the origin keeps failing.
const DEFAULT_TTL_S = 300;
const LIVE_TTL_S = 10;
const API_TTL_S = 15;
const STALE_MAX_MS = 24 * 60 * 60 * 1000;
const ATTEMPTS = 8;

function ttlFor(pathname) {
  if (pathname.startsWith("/api/live")) return LIVE_TTL_S;
  if (pathname.startsWith("/api/")) return API_TTL_S;
  return DEFAULT_TTL_S;
}

function present(res, extra = {}) {
  const headers = new Headers(res.headers);
  headers.delete("x-gl-cached-at");
  headers.delete("x-gl-ttl");
  headers.set("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function fetchOrigin(request, env) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  for (let i = 0; i < ATTEMPTS; i++) {
    try {
      const r = await env.GREENLIGHT.fetch(new Request(request.url, init));
      if (r.status < 500) return r;
      try { await r.arrayBuffer(); } catch {}
    } catch {
      // Retry; a fresh invocation gets a fresh CPU budget.
    }
  }
  return null;
}

function stripHeaders(res) {
  const out = new Headers(res.headers);
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");
  return out;
}

function storeResponse(res, cache, key, ttl, ctx) {
  const out = stripHeaders(res);
  const store = new Headers(out);
  store.set("x-gl-cached-at", String(Date.now()));
  store.set("x-gl-ttl", String(ttl));
  store.set("cache-control", "public, max-age=1800");
  // Tee the stream: no buffering, so large responses cost almost no proxy CPU.
  const copy = res.clone();
  const put = cache.put(key, new Response(copy.body, { status: res.status, statusText: res.statusText, headers: store }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(put.catch(() => null));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cacheable = request.method === "GET" && !url.pathname.startsWith("/_next/");
    const cache = cacheable && typeof caches !== "undefined" && caches.default ? caches.default : null;
    const key = cacheable ? new Request(`${url.origin}${url.pathname}${url.search}`, { method: "GET" }) : null;
    const ttl = ttlFor(url.pathname);

    const refresh = async () => {
      const r = await fetchOrigin(request, env);
      if (!r) return null;
      if (cache && key && r.status >= 200 && r.status < 300) {
        try {
          return storeResponse(r, cache, key, ttl, ctx);
        } catch {
          return r;
        }
      }
      return r;
    };

    let cached = null;
    if (cache && key) {
      try { cached = await cache.match(key); } catch { cached = null; }
    }
    if (cached) {
      const at = Number(cached.headers.get("x-gl-cached-at") || 0);
      const age = Date.now() - at;
      if (age < ttl * 1000) return present(cached, { "x-gl-cache": "HIT" });
      if (age < STALE_MAX_MS) {
        if (ctx && ctx.waitUntil) ctx.waitUntil(refresh().catch(() => null));
        else refresh().catch(() => null);
        return present(cached, { "x-gl-cache": "STALE" });
      }
    }

    const fresh = await refresh();
    if (fresh) return present(fresh, { "x-gl-cache": "MISS" });

    // Origin kept failing on a cold key (for example ?force=1): fall back to the
    // closest cached copy for this path (without the force flag, then without query).
    if (cache) {
      const fallbacks = [];
      const noForce = new URL(url.href);
      noForce.searchParams.delete("force");
      if (noForce.href !== url.href) fallbacks.push(noForce.href);
      const bare = `${url.origin}${url.pathname}`;
      if (bare !== url.href && bare !== noForce.href) fallbacks.push(bare);
      for (const href of fallbacks) {
        try {
          const alt = await cache.match(new Request(href, { method: "GET" }));
          if (alt) {
            const at = Number(alt.headers.get("x-gl-cached-at") || 0);
            if (Date.now() - at < STALE_MAX_MS) return present(alt, { "x-gl-cache": "FALLBACK" });
          }
        } catch {
          // Ignore and try the next fallback.
        }
      }
    }
    return new Response("Upstream temporarily unavailable", { status: 503, headers: { "retry-after": "2" } });
  },
};

export default worker;
