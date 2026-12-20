const worker = {
  async fetch(request, env) {
    const headers = new Headers(request.headers);
    headers.delete("host");
    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }
    const res = await env.GREENLIGHT.fetch(new Request(request.url, init));
    const out = new Headers(res.headers);
    out.delete("content-encoding");
    out.delete("content-length");
    out.delete("transfer-encoding");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  },
};

export default worker;
