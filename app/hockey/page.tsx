import SportBoardView from "@/components/SportBoardView";
import SportDisabled from "@/components/SportDisabled";
import { isSportEnabled } from "@/lib/sport-settings";

export const dynamic = "force-dynamic";

export default async function HockeyPage() {
  const enabled = await isSportEnabled("nhl");
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {enabled ? <SportBoardView sport="nhl" /> : <SportDisabled league="NHL" label="Ice hockey" boardPath="/hockey" />}
    </div>
  );
}
