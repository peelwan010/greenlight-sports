import SportBoardView from "@/components/SportBoardView";

export const dynamic = "force-dynamic";

export default function TennisPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <SportBoardView sport="tennis" />
    </div>
  );
}
