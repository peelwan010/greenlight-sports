import SportBoardView from "@/components/SportBoardView";
import SportDisabled from "@/components/SportDisabled";
import { isSportEnabled } from "@/lib/sport-settings";

export const dynamic = "force-dynamic";

export default async function TennisPage() {
  const enabled = await isSportEnabled("tennis");
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {enabled ? <SportBoardView sport="tennis" /> : <SportDisabled league="Tennis" label="Tennis" boardPath="/tennis" />}
    </div>
  );
}
