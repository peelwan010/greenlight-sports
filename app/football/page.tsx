import { getFootballBoard } from "@/lib/football";
import { loadThreeDayBoards } from "@/lib/day-service";
import FootballBoardClient from "@/components/FootballBoard";
import DayTabs from "@/components/DayTabs";

export const dynamic = "force-dynamic";

export default async function FootballPage() {
  const board = await getFootballBoard({ days: 4 });
  const initial = await loadThreeDayBoards({ sport: "football", football: board });
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <div className="label mb-2">Football · 8 leagues</div>
        <h1 className="text-[26px] font-extrabold tracking-tight text-white sm:text-[34px]">
          Consistency-first <span className="text-[#c2f56d]">football markets</span>
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[#a9bbb0]">
          Every upcoming match is simulated thousands of times per goal distribution, then checked against what has actually been landing for three seasons
          in the same strength band. The result sits next to the live market price — with the reasoning written out.
        </p>
      </div>
      <DayTabs
        initial={initial}
        sport="football"
        sportLabel="Football"
        today={<FootballBoardClient initial={board} />}
      />
    </div>
  );
}
