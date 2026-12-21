import { basketballData, footballData } from "@/lib/data";
import { pct } from "@/lib/format";
import { SectionHead, Stat } from "@/components/ui";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { buildModelTracking, type ModelTrackingReport } from "@/lib/model-tracking";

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

export default async function RecordPage() {
  let tracking: ModelTrackingReport | null = null;
  try {
    const db = await resolveLedgerDb();
    tracking = buildModelTracking(await listPredictions(db, 5000));
  } catch {
    tracking = null;
  }
  const driftTone = tracking?.drift.status === "regression" ? "text-[var(--red)]" : tracking?.drift.status === "improving" ? "text-[var(--accent)]" : "text-[var(--amber)]";
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <div className="mb-8">
        <div className="label mb-2 text-[var(--accent)]">Accountability</div>
        <h1 className="text-[24px] font-extrabold tracking-tight text-[var(--heading)] sm:text-[30px]">
          Does the bot <span className="text-[var(--accent)]">actually get it right?</span>
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[var(--muted)]">
          Every number below comes from replaying this exact model against real past results — {fb.overall.matches.toLocaleString("en-GB")} football matches,{" "}
          {bb.teamElo.games.toLocaleString("en-GB")} NBA games and {bb.playerProps.pts.n.toLocaleString("en-GB")} player picks. Where the model misses, it
          says so in its own numbers.
        </p>
      </div>

      <section className="mb-10">
        <SectionHead
          eyebrow="Live record"
          title="How the model's published picks have done"
          sub="Picks from the past 30 days after results came in, compared with the earlier record. The number of picks is shown so a small run is never mistaken for proof."
        />
        {tracking && tracking.overall.n > 0 ? (
          <div className="card-soft p-4 sm:p-5">
            <div className="grid gap-3 sm:grid-cols-4">
              <Stat label="Graded picks" value={tracking.overall.n.toLocaleString("en-GB")} sub={`${tracking.recent.n} in last 30 days · ${tracking.baseline.n} earlier`} />
              <Stat label="Prediction error (Brier)" value={tracking.overall.brier === null ? "—" : tracking.overall.brier.toFixed(4)} sub="lower is better — how close the chances were" />
              <Stat label="Confidence error (log loss)" value={tracking.overall.logLoss === null ? "—" : tracking.overall.logLoss.toFixed(4)} sub="lower is better — punishes overconfidence" />
              <Stat label="Probability accuracy" value={tracking.overall.ece === null ? "—" : (tracking.overall.ece * 100).toFixed(2) + "%"} sub="gap between predicted and actual rates" />
            </div>
            <div className="mt-4 border-t border-white/[0.06] pt-3 text-[12.5px]">
              <span className="label mr-2 !text-[10px]">By model version</span>
              <span className={`mono uppercase ${driftTone}`}>{tracking.drift.status}</span>
              <span className="text-[var(--muted)]"> — {tracking.drift.message}</span>
            </div>
            {tracking.byModelVersion.length > 0 && (
              <div className="mt-3 overflow-hidden rounded-[4px] border border-white/[0.07]">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="bg-white/[0.03] text-left">
                      <th className="px-3 py-2 font-medium text-[var(--faint)]">Version</th>
                      <th className="px-3 py-2 text-right font-medium text-[var(--faint)]">Settled</th>
                      <th className="px-3 py-2 text-right font-medium text-[var(--faint)]">Error</th>
                      <th className="px-3 py-2 text-right font-medium text-[var(--faint)]">Overconfidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tracking.byModelVersion.map((v) => (
                      <tr key={v.modelVersion} className="border-t border-white/[0.05]">
                        <td className="mono px-3 py-2 text-[var(--ink)]">{v.modelVersion}</td>
                        <td className="mono px-3 py-2 text-right">{v.n}</td>
                        <td className="mono px-3 py-2 text-right">{v.brier === null ? "—" : v.brier.toFixed(4)}</td>
                        <td className="mono px-3 py-2 text-right">{v.logLoss === null ? "—" : v.logLoss.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <p className="card-soft p-5 text-[13px] text-[var(--muted)]">
            No graded picks yet. Once board picks finish and are checked, the rolling accuracy will appear here automatically.
          </p>
        )}
      </section>

      <section className="mb-10">
        <SectionHead
          eyebrow="Football"
          title="How football picks compare with the odds"
          sub="Test on past matches: the model predicts each English Premier League game using only what it knew before kick-off, then the result is compared with how the odds priced it."
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="card p-4">
            <Stat label="Matches graded" value={fb.overall.matches.toLocaleString("en-GB")} sub={`${fb.seasons.length} seasons, 2023-24 to 2025-26`} />
          </div>
          <div className="card p-4">
            <Stat
              label="Strong picks"
              value={`${pct(fb.greenLight.hitRate)} won`}
              sub={`${fb.greenLight.bets} graded picks · return ${fb.greenLight.roi >= 0 ? "+" : ""}${(fb.greenLight.roi * 100).toFixed(1)}% — roughly break-even after the margin built into the odds, which is what an honest picker should be`}
              accent="lime"
            />
          </div>
          <div className="card p-4">
            <Stat
              label="Over 2.5 goals"
              value={`${pct(fb.valueByMarket.over25.hitRate)} won`}
              sub={`${fb.valueByMarket.over25.bets} graded picks · return +${(fb.valueByMarket.over25.roi * 100).toFixed(1)}% — a small sample, not yet proof of an advantage over the odds`}
              accent="lime"
            />
          </div>
        </div>
        <div className="card-soft mt-3 p-4">
          <div className="label mb-2">Honest read</div>
          <p className="text-[13px] leading-relaxed text-[var(--muted)]">
            On match results the odds are slightly sharper than the model (error {fb.overall.marketBrier} vs {fb.overall.modelBrier}). That is why this site
            leads with win rates and consistency instead of claiming to beat the odds. The Over 2.5 return rests on {fb.valueByMarket.over25.bets} picks, which is too few to call an advantage; track it, don&apos;t count on it.
          </p>
        </div>
      </section>

      <section className="mb-10">
        <SectionHead
          eyebrow="Basketball"
          title="NBA games and player picks"
          sub="Game-winner picks checked on every NBA game, and player picks checked across the full season of box scores."
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="card p-4">
            <Stat label="Game winner" value={pct(bb.teamElo.accuracy)} sub={`${bb.teamElo.games.toLocaleString("en-GB")} games graded`} accent="lime" />
          </div>
          <div className="card p-4">
            <Stat
              label="Confident picks"
              value={pct(bb.teamElo.highConf.accuracy)}
              sub={`${bb.teamElo.highConf.n.toLocaleString("en-GB")} games where the model had a clear favourite — it lands about ${Math.round(bb.teamElo.highConf.accuracy * 100)} times in 100`}
              accent="lime"
            />
          </div>
          <div className="card p-4">
            <Stat
              label="Points picks graded"
              value={bb.playerProps.pts.n.toLocaleString("en-GB")}
              sub="Rebounds and assists picks are checked the same way, in similar volume"
            />
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <CalibTable title="Points picks: predicted vs actual" bins={bb.playerProps.pts.bins} />
          <CalibTable title="Rebounds picks: predicted vs actual" bins={bb.playerProps.reb.bins} />
        </div>
      </section>

      <section className="card-soft p-4 sm:p-5">
        <div className="label mb-2">What this page is not</div>
        <p className="text-[13px] leading-relaxed text-[var(--muted)]">
          This is a test of the model on past matches, not a list of yesterday&apos;s picks — history is the fair way to judge a tool before you trust it with
          anything. Past win rates never guarantee the next pick. Where the numbers show the model is roughly break-even against the odds, that is stated above
          rather than hidden. 18+.
        </p>
      </section>
    </div>
  );
}
