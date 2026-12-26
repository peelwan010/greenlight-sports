import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";
import { parseBoardTab } from "@/lib/board-slices";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const tab = parseBoardTab(url.searchParams.get("tab"));
  return serveBoardSnapshotOr503(`/api/overview?tab=${tab}`, { fallbacks: ["/api/overview"] });
}
