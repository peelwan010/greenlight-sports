import { basketballData, footballData } from "@/lib/data";
import { pct } from "@/lib/format";
import { SectionHead, Stat } from "@/components/ui";

export const dynamic = "force-dynamic";

const fb: any = (footballData() as any).backtest;
const bb: any = (basketballData() as any).backtest;

function CalibTable({ title, bins }: { title: string; bins: { label: string; n: number; pred: number; actual: number }[] }) {
  return (
    <div>
      <div className="label mb-2">{title}</div>
      <div className="overflow-hidden rounded-[4px] border border-white/[0.07]">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="bg-white/[0.03] text-left">
              <th className="px-3 py-2 font-medium text-[var(--faint)]">Model said</th>
              <th className="px-3 py-2 font-medium text-[var(--faint)]">Happened</th>
              <th className="px-3 py-2 text-right font-medium text-[var(--faint)]">Lines</th>
            </tr>
          </thead>
          <tbody>
            {bins.map((b) => {
              const honest = Math.abs(b.pred - b.actual) <= 0.06;
              return (
                <tr key={b.label} className="border-t border-white/[0.05]">
                  <td className="mono px-3 py-2 text-[var(--ink)]">{pct(b.pred)}</td>
                  <td className={`mono px-3 py-2 ${honest ? "text-[var(--accent)]" : "text-[var(--amber)]"}`}>{pct(b.actual)}</td>
                  <td className="mono px-3 py-2 text-right text-[var(--faint)]">{b.n.toLocaleString("en-GB")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--faint)]">Green means the model said it and it happened within 6 points — the definition of honest.</p>
    </div>
  );
}

export default function RecordPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <div className="mb-8">
        <div className="label mb-2 text-[var(--accent)]">Accountability</div>
        <h1 className="text-[24px] font-extrabold tracking-tight text-[var(--heading)] sm:text-[30px]">
          Does the bot <span className="text-[var(--accent)]">actually get it right?</span>
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[var(--muted)]">
          Every number below comes from replaying this exact model against real past results — {fb.overall.matches.toLocaleString("en-GB")} football matches,{" "}
          {bb.teamElo.games.toLocaleString("en-GB")} NBA games and {bb.playerProps.pts.n.toLocaleString("en-GB")} player-prop lines. Where the model misses, it
          says so in its own numbers.
        </p>
      </div>

      <section className="mb-10">
        <SectionHead
          eyebrow="Football"
          title="Head-to-head with the bookmakers"
          sub="Walk-forward test: the model predicts each EPL match using only what it knew before kick-off, then it is graded against the closing market on the same match."
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="card p-4">
            <Stat label="Matches graded" value={fb.overall.matches.toLocaleString("en-GB")} sub={`${fb.seasons.length} seasons, 2023-24 to 2025-26`} />
          </div>
          <div className="card p-4">
            <Stat
              label="Strong tips (green light)"
              value={`${pct(fb.greenLight.hitRate)} hit`}
              sub={`${fb.greenLight.bets} tracked bets · ROI ${fb.greenLight.roi >= 0 ? "+" : ""}${(fb.greenLight.roi * 100).toFixed(1)}% — roughly break-even against the market margin, which is what an honest picker should be`}
              accent="lime"
            />
          </div>
          <div className="card p-4">
            <Stat
              label="Over 2.5 goals"
              value={`${pct(fb.valueByMarket.over25.hitRate)} hit`}
              sub={`${fb.valueByMarket.over25.bets} tracked bets · ROI +${(fb.valueByMarket.over25.roi * 100).toFixed(1)}% — a small sample, not yet evidence of an edge over the closing line`}
              accent="lime"
            />
          </div>
        </div>
        <div className="card-soft mt-3 p-4">
          <div className="label mb-2">Honest read</div>
          <p className="text-[13px] leading-relaxed text-[var(--muted)]">
            On 1X2 match results the market is slightly sharper than the model (Brier {fb.overall.marketBrier} vs {fb.overall.modelBrier}). That is why this site
            leads with hit rates and consistency instead of claiming to beat the book. The Over 2.5 ROI rests on {fb.valueByMarket.over25.bets} bets, which is too few to call an edge; track it, don&apos;t bank on it.
          </p>
        </div>
      </section>

      <section className="mb-10">
        <SectionHead
          eyebrow="Basketball"
          title="NBA games and player props"
          sub="Elo game picks graded on every NBA game, and player-prop lines graded across the full season of box scores."
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="card p-4">
            <Stat label="Game winner" value={pct(bb.teamElo.accuracy)} sub={`${bb.teamElo.games.toLocaleString("en-GB")} games graded`} accent="lime" />
          </div>
          <div className="card p-4">
            <Stat
              label="Confident picks"
              value={pct(bb.teamElo.highConf.accuracy)}
              sub={`${bb.teamElo.highConf.n.toLocaleString("en-GB")} games where the model gave a clear favourite — it lands about ${Math.round(bb.teamElo.highConf.accuracy * 100)} times in 100`}
              accent="lime"
            />
          </div>
          <div className="card p-4">
            <Stat
              label="Points lines graded"
              value={bb.playerProps.pts.n.toLocaleString("en-GB")}
              sub="Rebounds and assists lines are graded the same way, in similar volume"
            />
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <CalibTable title="Points lines: calibration" bins={bb.playerProps.pts.bins} />
          <CalibTable title="Rebounds lines: calibration" bins={bb.playerProps.reb.bins} />
        </div>
      </section>

      <section className="card-soft p-4 sm:p-5">
        <div className="label mb-2">What this page is not</div>
        <p className="text-[13px] leading-relaxed text-[var(--muted)]">
          This is a backtest of the model against history, not a ledger of yesterday&apos;s picks — history is the fair way to judge a tool before you trust it with
          anything. Past hit rates never guarantee the next bet. Where the numbers show the model roughly break-even against the market margin, that is stated above
          rather than hidden. 18+.
        </p>
      </section>
    </div>
  );
}
