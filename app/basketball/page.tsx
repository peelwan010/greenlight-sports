import DashboardTabs from "@/components/DashboardTabs";
import SportDisabled from "@/components/SportDisabled";
import { isSportEnabled } from "@/lib/sport-settings";

export const dynamic = "force-dynamic";

export default async function BasketballPage() {
  const enabled = await isSportEnabled("nba");
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {enabled ? <DashboardTabs sport="basketball" /> : <SportDisabled league="NBA" label="Basketball" boardPath="/basketball" />}
    </div>
  );
}
