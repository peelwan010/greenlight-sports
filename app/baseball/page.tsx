import SportBoardView from "@/components/SportBoardView";
import SportDisabled from "@/components/SportDisabled";
import { isSportEnabled } from "@/lib/sport-settings";

export const dynamic = "force-dynamic";

export default async function BaseballPage() {
  const enabled = await isSportEnabled("mlb");
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {enabled ? <SportBoardView sport="mlb" /> : <SportDisabled league="MLB" label="Baseball" boardPath="/baseball" />}
    </div>
  );
}
