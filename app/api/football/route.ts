import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const league = url.searchParams.get("league") ?? "all";
  const days = Math.min(6, Math.max(1, Number(url.searchParams.get("days") ?? 5)));
  const canonical = `/api/football?league=${encodeURIComponent(league)}&days=${days}`;
  const snapshot = await serveBoardSnapshotOr503(canonical);
  return snapshot;
}
