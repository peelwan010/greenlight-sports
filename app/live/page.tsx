import { getLiveBoard } from "@/lib/live";
import LiveBoardClient from "@/components/LiveBoard";

export const dynamic = "force-dynamic";

export default async function LivePage() {
  const board = await getLiveBoard().catch(() => null);
  if (!board) {
    return (
      <main className="mx-auto w-full max-w-[1180px] px-4 pb-16 pt-6 sm:px-6">
        <p className="card-soft p-4 text-[13px] text-[var(--amber)]">Live scores could not load right now. Try refreshing in a moment.</p>
      </main>
    );
  }
  return <LiveBoardClient initial={board} />;
}
