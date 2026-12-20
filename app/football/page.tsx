import { getFootballDashboard } from "@/lib/dashboard-window";
import DashboardTabs from "@/components/DashboardTabs";

export const dynamic = "force-dynamic";

export default async function FootballPage() {
  const dashboard = await getFootballDashboard();
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <DashboardTabs initial={dashboard} />
    </div>
  );
}
