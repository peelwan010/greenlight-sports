import { NextResponse } from "next/server";
import { isAuthorized } from "./auth";
import { AUTH_REQUIRED_ERROR } from "./auth-constants";

export async function requireWriteAuth(req: Request): Promise<NextResponse | null> {
  if (await isAuthorized(req)) return null;
  return NextResponse.json(
    { error: AUTH_REQUIRED_ERROR },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}
