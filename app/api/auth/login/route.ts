import { NextResponse } from "next/server";
import { resolveLedgerDb } from "@/lib/ledger-store";
import {
  AUTH_COOKIE,
  AUTH_MAX_AGE_SECONDS,
  LOGIN_LOCK_MS,
  clientThrottleKey,
  createSessionToken,
  getClientIp,
  isSecureRequest,
  isSixDigitCode,
  loginConfigured,
  loginDayKey,
  verifyAccessCode,
} from "@/lib/auth";
import { clearClientFailures, recordStrictFailure, reserveLoginAttempt } from "@/lib/login-throttle";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function errorResponse(message: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status, headers: NO_STORE });
}

export async function POST(req: Request) {
  if (!loginConfigured()) {
    return errorResponse("Login is not configured on the server.", 503);
  }
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Send the 6-digit code as JSON.", 400);
  }
  const raw = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  const code = typeof raw === "string" ? raw.trim() : "";
  if (!isSixDigitCode(code)) {
    return errorResponse("Enter the 6-digit code.", 400);
  }

  const now = Date.now();
  const db = await resolveLedgerDb();
  const clientKey = await clientThrottleKey(getClientIp(req));
  const dayKey = loginDayKey(now);

  let reservation;
  try {
    reservation = await reserveLoginAttempt(db, clientKey, dayKey, now);
  } catch (e) {
    console.error("login throttle write", e);
    return errorResponse("Login is temporarily unavailable. Try again shortly.", 503);
  }
  if (reservation.status === "locked") {
    return NextResponse.json(
      { error: "Too many wrong codes. Try again later.", retryAfterSeconds: reservation.retryAfterSeconds },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(reservation.retryAfterSeconds) } },
    );
  }
  if (reservation.status === "capped") {
    return NextResponse.json(
      { error: "Daily login limit reached. Try again tomorrow.", retryAfterSeconds: reservation.retryAfterSeconds },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(reservation.retryAfterSeconds) } },
    );
  }
  if (await verifyAccessCode(code)) {
    try {
      await clearClientFailures(db, clientKey, now);
    } catch (e) {
      console.error("login throttle reset", e);
    }
    const token = await createSessionToken(now);
    if (!token) return errorResponse("Login is not configured on the server.", 503);
    const res = NextResponse.json({ ok: true }, { headers: NO_STORE });
    res.cookies.set({
      name: AUTH_COOKIE,
      value: token,
      httpOnly: true,
      secure: isSecureRequest(req),
      sameSite: "lax",
      path: "/",
      maxAge: AUTH_MAX_AGE_SECONDS,
    });
    return res;
  }

  if (reservation.strict) {
    const retryAfterSeconds = recordStrictFailure(clientKey, dayKey, Date.now());
    return NextResponse.json(
      { error: "Too many wrong codes. Try again tomorrow.", retryAfterSeconds },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(retryAfterSeconds) } },
    );
  }

  if (reservation.locked) {
    const retryAfterSeconds = Math.ceil(LOGIN_LOCK_MS / 1000);
    return NextResponse.json(
      { error: "Too many wrong codes. Locked for 15 minutes.", retryAfterSeconds },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(retryAfterSeconds) } },
    );
  }
  return errorResponse("Incorrect code.", 401, { remaining: reservation.remaining });
}
