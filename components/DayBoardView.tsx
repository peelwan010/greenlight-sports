import type { DayBoard, DayFixture, DayTip, DaySport } from "@/lib/day-archive";
import { formatKickoff, pct } from "@/lib/format";

const TIER: Record<DayTip["verdict"], { label: string; pill: string; rank: number }> = {
  green: { label: "Strong", pill: "pill-green", rank: 0 },
  lean: { label: "Medium", pill: "pill-lean", rank: 1 },
  neutral: { label: "Maybe", pill: "pill-neutral", rank: 2 },
  trap: { label: "Risky", pill: "pill-trap", rank: 3 },
  avoid: { label: "Unlikely", pill: "pill-avoid", rank: 4 },
};

const OUTCOME: Record<number, { label: string; cls: string }> = {
  1: { label: "Won", cls: "text-[var(--accent)]" },
  0.75: { label: "Half win", cls: "text-[var(--accent)]" },
  0.5: { label: "Tie", cls: "text-[var(--ink)]" },
  0.25: { label: "Half loss", cls: "text-[#fb7d8a]" },
  0: { label: "Lost", cls: "text-[#fb7d8a]" },
};

function outcomeOf(tip: DayTip): { label: string; cls: string } | null {
  if (tip.outcome === null) return null;
  return OUTCOME[tip.outcome] ?? { label: tip.outcomeLabel ?? "Settled", cls: "text-[var(--ink)]" };
}

export function tierLabel(v: DayTip["verdict"]): string {
  return TIER[v]?.label ?? v;
}

function tierPill(tip: DayTip) {
  const t = TIER[tip.verdict] ?? TIER.neutral;
  return (
    <span className={`pill ${t.pill}`} style={{ fontSize: 10, padding: "2px 7px" }}>
      {t.label}
    </span>
  );
}

function TipTable({ fixture, board }: { fixture: DayFixture; board: DayBoard }) {
  const showResults = board.day === "yesterday" || fixture.statusState === "post";
  const tips = [...fixture.tips].sort((a, b) => (TIER[a.verdict]?.rank ?? 9) - (TIER[b.verdict]?.rank ?? 9));
  if (!tips.length) {
    return <p className="mt-3 text-[13px] text-[var(--muted)]">No usable predictions were captured for this match.</p>;
  }
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[420px] border-collapse text-left text-[12px]">
        <caption className="sr-only">
          Predictions for {fixture.homeTeam} vs {fixture.awayTeam}
        </caption>
        <thead>
          <tr className="text-[10px] uppercase tracking-[0.12em] text-[var(--faint)]">
            <th scope="col" className="border-b border-white/[0.08] py-2 pr-3 font-medium">Prediction</th>
            <th scope="col" className="border-b border-white/[0.08] py-2 pr-3 font-medium">Confidence</th>
            <th scope="col" className="border-b border-white/[0.08] py-2 pr-3 text-right font-medium">Win chance</th>
            <th scope="col" className="border-b border-white/[0.08] py-2 pr-3 text-right font-medium">Odds</th>
            {showResults && <th scope="col" className="border-b border-white/[0.08] py-2 font-medium">Result</th>}
          </tr>
        </thead>
        <tbody>
          {tips.map((t, i) => {
            const o = outcomeOf(t);
            return (
              <tr key={`${t.key}-${i}`} className="border-t border-white/[0.05] align-top first:border-t-0">
                <td className="py-2.5 pr-3">
                  <div className="text-[var(--ink)]">{t.label}</div>
                  <div className="mt-0.5 text-[10px] text-[var(--faint)]">{t.group}</div>
                </td>
                <td className="py-2.5 pr-3 whitespace-nowrap">{tierPill(t)}</td>
                <td className="tnum py-2.5 pr-3 text-right text-[var(--ink)]">{pct(t.prob)}</td>
                <td className="tnum py-2.5 pr-3 text-right text-[var(--muted)]">
                  {t.odds !== null ? t.odds.toFixed(2) : "—"}
                </td>
                {showResults && (
                  <td className="py-2.5 whitespace-nowrap">
                    {o ? (
                      <span className={o.cls} title={t.detail ?? undefined}>
                        {o.label}
                        {t.actualValue !== null && t.actualValue !== 0 && (
                          <span className="ml-1 text-[10px] text-[var(--faint)]">({t.actualValue})</span>
                        )}
                      </span>
                    ) : (
                      <span className="text-[var(--faint)]">Pending</span>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FixtureCard({ fixture, board }: { fixture: DayFixture; board: DayBoard }) {
  const post = fixture.statusState === "post" && fixture.homeScore !== null && fixture.awayScore !== null;
  const titleId = `match-${board.day}-${fixture.sport}-${fixture.id}`;
  const openByDefault = board.day === "yesterday";
  return (
    <article className="card min-w-0 p-5" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.12em] text-[var(--faint)]">
        <span className="pill pill-neutral" style={{ fontSize: 10, padding: "2px 7px" }}>{fixture.leagueShort || fixture.league}</span>
        <span>{formatKickoff(fixture.kickoff)}</span>
        <span aria-hidden="true">·</span>
        <span>{fixture.sport === "football" ? "Football" : "Basketball"}</span>
      </div>

      <h4 id={titleId} className="mt-3 text-[15.5px] font-semibold leading-snug text-[var(--heading)]">
        <span>{fixture.homeTeam}</span>
        <span className="mx-2 font-normal text-[var(--faint)]">vs</span>
        <span>{fixture.awayTeam}</span>
      </h4>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
        {post ? (
          <>
            <span className="tnum rounded-[4px] bg-white/[0.06] px-2.5 py-1 font-semibold text-[var(--heading)]">
              {fixture.homeTeam} {fixture.homeScore}–{fixture.awayScore} {fixture.awayTeam}
            </span>
            <span className="text-[var(--accent)]">Full time</span>
            {fixture.homeHtScore !== null && fixture.awayHtScore !== null && fixture.sport === "football" && (
              <span className="text-[11px] text-[var(--faint)]">HT {fixture.homeHtScore}–{fixture.awayHtScore}</span>
            )}
          </>
        ) : (
          <span className="text-[var(--muted)]">Upcoming · result not in yet</span>
        )}
        <span className="tnum text-[11px] text-[var(--faint)]">{fixture.tips.length} predictions</span>
      </div>

      {board.day === "yesterday" ? (
        <TipTable fixture={fixture} board={board} />
      ) : (
        <details className="group mt-4">
          <summary className="cursor-pointer select-none py-1 text-[12px] font-medium text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
            All predictions ({fixture.tips.length})
          </summary>
          <TipTable fixture={fixture} board={board} />
        </details>
      )}
    </article>
  );
}

function TierSummary({ board }: { board: DayBoard }) {
  const buckets: Record<string, { strong: number; wins: number; losses: number; pushes: number; pending: number }> = {};
  for (const f of board.fixtures) {
    for (const t of f.tips) {
      const label = tierLabel(t.verdict);
      const b = (buckets[label] ??= { strong: 0, wins: 0, losses: 0, pushes: 0, pending: 0 });
      b.strong++;
      if (t.outcome === null) b.pending++;
      else if (t.outcome >= 0.75) b.wins++;
      else if (t.outcome <= 0.25) b.losses++;
      else b.pushes++;
    }
  }
  const order = ["Strong", "Medium", "Maybe", "Risky"];
  const keys = order.filter((k) => buckets[k]);
  if (!keys.length) return null;
  return (
    <div className="card-soft mb-8 p-5" aria-label="Yesterday accuracy summary">
      <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--faint)]">Accuracy · checked against final scores</div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        {keys.map((k) => {
          const b = buckets[k];
          return (
            <div key={k}>
              <dt className="text-[11px] uppercase tracking-[0.1em] text-[var(--muted)]">{k} picks</dt>
              <dd className="tnum mt-1.5 text-[16px] font-semibold text-[var(--heading)]">
                {b.wins}W · {b.losses}L · {b.pushes}P
              </dd>
              <dd className="mt-0.5 text-[10.5px] text-[var(--faint)]">
                {b.wins + b.losses + b.pushes} graded{b.pending ? ` · ${b.pending} pending` : ""}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function groupByLeague(fixtures: DayFixture[]): [string, DayFixture[]][] {
  const map = new Map<string, DayFixture[]>();
  for (const f of fixtures) {
    const key = f.leagueShort || f.league;
    (map.get(key) ?? map.set(key, []).get(key)!).push(f);
  }
  return [...map.entries()];
}

function SportSection({ sport, fixtures, board }: { sport: DaySport; fixtures: DayFixture[]; board: DayBoard }) {
  if (!fixtures.length) return null;
  const name = sport === "football" ? "Football" : "Basketball";
  return (
    <section aria-label={`${name} ${board.day} predictions`} className="mt-9 first:mt-0">
      <h3 className="text-[12.5px] font-bold uppercase tracking-[0.14em] text-[var(--accent)]">{name}</h3>
      {groupByLeague(fixtures).map(([league, list]) => (
        <div key={league} className="mt-5">
          <h4 className="mb-2.5 text-[11px] uppercase tracking-[0.12em] text-[var(--faint)]">{league}</h4>
          <div className="grid gap-4 lg:grid-cols-2">
            {list.map((f) => <FixtureCard key={`${f.sport}-${f.id}-${f.dayIst}`} fixture={f} board={board} />)}
          </div>
        </div>
      ))}
    </section>
  );
}

export default function DayBoardView({
  board,
  sport = "all",
}: {
  board: DayBoard;
  sport?: DaySport | "all";
}) {
  const fixtures = sport === "all" ? board.fixtures : board.fixtures.filter((f) => f.sport === sport);
  const football = fixtures.filter((f) => f.sport === "football");
  const basketball = fixtures.filter((f) => f.sport === "basketball");
  const emptyLabel = board.day === "yesterday" ? "yesterday" : board.day === "tomorrow" ? "tomorrow" : "today";

  if (!fixtures.length) {
    return (
      <div className="card-soft p-5 text-[13px] text-[var(--muted)]">
        <p className="font-medium text-[var(--ink)]">No archived predictions for {emptyLabel} yet.</p>
        <p className="mt-1">
          {board.day === "yesterday"
            ? "Predictions are saved automatically whenever a board loads. Once today's board has been opened, yesterday's calls and final scores stay here."
            : "Fixtures and predictions appear here as soon as the feed publishes them; they are archived automatically and kept for the rolling three-day window."}
        </p>
      </div>
    );
  }

  return (
    <div>
      {board.day === "yesterday" && <TierSummary board={board} />}
      <SportSection sport="football" fixtures={football} board={board} />
      <SportSection sport="basketball" fixtures={basketball} board={board} />
    </div>
  );
}
