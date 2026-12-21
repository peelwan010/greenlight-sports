// Pages proxy in front of the OpenNext Worker.
// The Worker runs on a small CPU budget, so heavy SSR responses can occasionally
// fail with "Worker exceeded CPU time limit". This proxy caches successful GET
// responses at the edge (Workers Cache API), retries failed origin calls a couple
// of times with a hard timeout and serves a stale copy whenever the origin is down.
//
// Requests with ?force=1 (the UI Refresh buttons) bypass the edge cache so the
// response returned is always freshly fetched, and the fresh copy overwrites the
// normal cache entry. API responses are refreshed synchronously when expired so
// the polling client always receives up-to-date data; only static pages use
// stale-while-revalidate.
const DEFAULT_TTL_S = 300;
const LIVE_TTL_S = 10;
const API_TTL_S = 15;
const STALE_MAX_MS = 24 * 60 * 60 * 1000;
const ATTEMPTS = 2;
const ORIGIN_TIMEOUT_MS = 8000;
const RETRY_BACKOFF_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  const retryable = request.method === "GET" || request.method === "HEAD";
  const init = { method: request.method, headers, redirect: "manual" };

  for (let i = 0; i < (retryable ? ATTEMPTS : 1); i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);
    try {
      if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
      const r = await env.GREENLIGHT.fetch(new Request(request.url, { ...init, signal: controller.signal }));
      if (r.status < 500) return r;
      try { await r.arrayBuffer(); } catch {}
    } catch {
      // Timeout or network failure: retry once for idempotent requests.
    } finally {
      clearTimeout(timer);
    }
    if (i < (retryable ? ATTEMPTS : 1) - 1) await sleep(RETRY_BACKOFF_MS);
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

function storeResponse(res, cache, key, ctx) {
  const out = stripHeaders(res);
  const store = new Headers(out);
  store.set("x-gl-cached-at", String(Date.now()));
  store.set("cache-control", `public, max-age=${Math.floor(STALE_MAX_MS / 1000)}`);
  // Tee the stream: no buffering, so large responses cost almost no proxy CPU.
  const copy = res.clone();
  const put = cache.put(key, new Response(copy.body, { status: res.status, statusText: res.statusText, headers: store }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(put.catch(() => null));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

function freshEnough(cached, ttl) {
  const at = Number(cached.headers.get("x-gl-cached-at") || 0);
  const age = Date.now() - at;
  return age >= 0 && age < ttl * 1000;
}

function withinStaleWindow(cached) {
  const at = Number(cached.headers.get("x-gl-cached-at") || 0);
  const age = Date.now() - at;
  return age >= 0 && age < STALE_MAX_MS;
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const force = url.searchParams.get("force") === "1";
    const cacheable = request.method === "GET" && !url.pathname.startsWith("/_next/");
    const cache = cacheable && typeof caches !== "undefined" && caches.default ? caches.default : null;

    // Forced refreshes target the canonical (force-less) cache key so the fresh
    // response also refreshes what normal polls read.
    const keyUrl = new URL(url.href);
    keyUrl.searchParams.delete("force");
    const key = cacheable ? new Request(keyUrl.toString(), { method: "GET" }) : null;
    const ttl = ttlFor(url.pathname);

    const refresh = async () => {
      const r = await fetchOrigin(request, env);
      if (!r) return null;
      if (cache && key && r.status >= 200 && r.status < 300) {
        try {
          return storeResponse(r, cache, key, ctx);
        } catch {
          return r;
        }
      }
      return r;
    };

    if (!cacheable) {
      const pass = await fetchOrigin(request, env);
      if (pass) return present(pass);
      return new Response("Upstream temporarily unavailable", { status: 503, headers: { "retry-after": "2" } });
    }

    let cached = null;
    if (cache && key && !force) {
      try { cached = await cache.match(key); } catch { cached = null; }
    }

    if (!force && cached) {
      if (freshEnough(cached, ttl)) return present(cached, { "x-gl-cache": "HIT" });
      if (withinStaleWindow(cached)) {
        if (url.pathname.startsWith("/api/")) {
          const fresh = await refresh();
          if (fresh) return present(fresh, { "x-gl-cache": "REFRESH" });
          return present(cached, { "x-gl-cache": "STALE" });
        }
        if (ctx && ctx.waitUntil) ctx.waitUntil(refresh().catch(() => null));
        else refresh().catch(() => null);
        return present(cached, { "x-gl-cache": "STALE" });
      }
    }

    // A forced refresh never reads the cache: it always fetches fresh first.
    const fresh = await refresh();
    if (fresh) return present(fresh, { "x-gl-cache": force ? "FORCED" : "MISS" });

    // Origin failed: fall back to the closest cached copy (canonical key first,
    // then the bare path) instead of failing the request with a 503.
    if (cache) {
      const fallbacks = [];
      if (key && key.url !== url.href) fallbacks.push(key.url);
      const bare = `${url.origin}${url.pathname}`;
      if (bare !== url.href && bare !== keyUrl.href) fallbacks.push(bare);
      for (const href of fallbacks) {
        try {
          const alt = await cache.match(new Request(href, { method: "GET" }));
          if (alt && withinStaleWindow(alt)) return present(alt, { "x-gl-cache": "FALLBACK" });
        } catch {
          // Ignore and try the next fallback.
        }
      }
    }
    return new Response("Upstream temporarily unavailable", { status: 503, headers: { "retry-after": "2" } });
  },
};

export default worker;
