import { getBasketballBoard } from "@/lib/basketball";
import BasketballBoardClient from "@/components/BasketballBoard";

export const dynamic = "force-dynamic";

export default async function BasketballPage() {
  const board = await getBasketballBoard({});
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <div className="label mb-2">Basketball · NBA</div>
        <h1 className="text-[26px] font-extrabold tracking-tight text-white sm:text-[34px]">
          Player props that <span className="text-[#4ade80]">keep hitting</span>
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[#a9aeb5]">
          Every player&apos;s night is simulated from usage, minutes and opponent pace, then each line is checked against how often that player actually cleared it
          over the season and the last 10 games. The lines that have been landing consistently surface first — with the reasoning written out.
        </p>
      </div>
      <BasketballBoardClient initial={board} />
    </div>
  );
}
