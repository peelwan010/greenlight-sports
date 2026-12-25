import { NextResponse } from "next/server";
import { readHealth } from "@/lib/health";

export const dynamic = "force-dynamic";

export async function GET() {
  const { status, body } = await readHealth();
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
