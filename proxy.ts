import { NextResponse, type NextRequest } from "next/server";
import {
  AUTH_COOKIE,
  AUTH_MAX_AGE_SECONDS,
  createSessionToken,
  isSecureRequest,
  safeNextPath,
  verifySessionToken,
} from "@/lib/auth";

function withSessionCookie<T extends NextResponse>(res: T, token: string, req: NextRequest): T {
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

export default async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const rawCookie = req.cookies.get(AUTH_COOKIE)?.value;
  const valid = await verifySessionToken(rawCookie);
  const isSettings = pathname === "/settings" || pathname.startsWith("/settings/");
  const isLogin = pathname === "/login";

  if (isSettings && !valid) {
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("next", pathname + search);
    return NextResponse.redirect(loginUrl);
  }

  const token = valid ? await createSessionToken() : null;

  if (isLogin && token) {
    const target = new URL(safeNextPath(req.nextUrl.searchParams.get("next")), req.url);
    return withSessionCookie(NextResponse.redirect(target), token, req);
  }

  const res = NextResponse.next();
  if (token) {
    withSessionCookie(res, token, req);
  } else if (rawCookie) {
    res.cookies.delete(AUTH_COOKIE);
  }
  return res;
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|icons/|manifest.webmanifest|.*\\.[a-zA-Z0-9]+$).*)",
  ],
};
