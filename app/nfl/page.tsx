import SportBoardView from "@/components/SportBoardView";
import SportDisabled from "@/components/SportDisabled";
import { isSportEnabled } from "@/lib/sport-settings";

export const dynamic = "force-dynamic";

export default async function NflPage() {
  const enabled = await isSportEnabled("nfl");
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {enabled ? <SportBoardView sport="nfl" /> : <SportDisabled league="NFL" label="American football" boardPath="/nfl" />}
    </div>
  );
}
