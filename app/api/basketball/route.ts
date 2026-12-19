import { NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const board = await getBasketballBoard({ force });
    return NextResponse.json(board);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "basketball board failed" }, { status: 500 });
  }
}
