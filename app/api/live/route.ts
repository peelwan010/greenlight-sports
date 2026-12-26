import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET() {
  return serveBoardSnapshotOr503("/api/live");
}
