"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { ChevronDown, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { Fixture, FootballBoard, Selection } from "@/lib/football";
import { formatKickoff, formatSeasonHistory, formatTimeIST, pct, plainSelectionReason } from "@/lib/format";
import { splitDashboardWindow } from "@/lib/tab-window";
import { ConsistencyBar, DotList, EdgePill, MorePicks, ProbBar, SectionHead, TeamBadge, TierBadge, TopMarketPanel, VerdictPill } from "@/components/ui";
import { pickEdge, sortByEdgeDesc, tierForEdge } from "@/lib/pick-tiers";
import { FootballPicksView } from "@/components/FootballPicksView";

const KEY_GROUPS = ["Match result", "Double chance", "Draw no bet", "Handicap", "Total goals", "Both teams to score"];
const GROUP_ORDER = [
  "Match result", "Double chance", "Draw no bet", "Handicap", "Total goals", "Both teams to score",
  "Team totals", "Clean sheet", "Win to nil", "Odd / Even", "Winning margin", "Half-time", "Half-time / Full-time", "Correct score",
];

type MarketTab = "key" | "teams" | "half" | "scores" | "all";

function leagueGroups(list: Fixture[]): [string, Fixture[]][] {
  const m = new Map<string, Fixture[]>();
  for (const fx of list) {
    if (!m.has(fx.leagueShort)) m.set(fx.leagueShort, []);
    m.get(fx.leagueShort)!.push(fx);
  }
  return [...m.entries()];
}

function tabGroups(tab: MarketTab, s: Selection): boolean {
  if (s.verdict === "avoid") return false;
  if (tab === "all") return true;
  if (tab === "key") return KEY_GROUPS.includes(s.group);
  if (tab === "teams") return ["Team totals", "Clean sheet", "Win to nil", "Odd / Even", "Winning margin"].includes(s.group);
  if (tab === "half") return ["Half-time", "Half-time / Full-time"].includes(s.group);
  if (tab === "scores") return s.group === "Correct score";
  return true;
}

function SelectionRow({ s }: { s: Selection }) {
  const hasOdds = s.odds !== null;
  const seasonText = formatSeasonHistory(s.hist?.seasons);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[4px] px-3 py-2.5 odd:bg-white/[0.022] hover:bg-white/[0.04]">
      <div className="min-w-0 flex-1 basis-[46%] sm:basis-auto">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-[var(--heading)]">{s.label}</span>
          {hasOdds && s.marketVerified ? (
            <>
              {s.verdict === "green" ? (
                <TierBadge tier={tierForEdge(s.edge ?? pickEdge(s.prob, s.odds, s.implied))} small />
              ) : null}
              <VerdictPill verdict={s.verdict} small />
            </>
          ) : <span className="pill pill-neutral" style={{ fontSize: 10, padding: "2px 7px" }}>Model view</span>}
        </div>
        {s.hist ? (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[var(--faint)]">
            <span>
              Hit <span className="mono text-[var(--ink)]">{pct(s.hist.rate)}</span> of the time in similar matches <span className="text-[var(--faint)]">({s.hist.n} tracked)</span>
            </span>
            <ConsistencyBar value={s.hist.consistency} />
          </div>
        ) : (
          <div className="mt-1 text-[11.5px] text-[var(--faint)]">Not enough past matches yet to rate this one</div>
        )}
        {seasonText ? (
          <div className="mt-1 text-[11px] leading-relaxed text-[var(--faint)]">
            <span className="uppercase tracking-wider">Season history</span> · {seasonText}
          </div>
        ) : null}
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--muted)]">
          {plainSelectionReason({ label: s.label, prob: s.prob, odds: s.odds, implied: s.implied, edge: s.edge })}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-3 sm:ml-0">
        <div className="text-right">
          <div className="mono text-[16px] font-bold leading-none text-[var(--heading)]">{pct(s.prob)}</div>
          <div className="mt-1 text-[10px] uppercase tracking-wider text-[var(--faint)]">chance</div>
        </div>
        {hasOdds ? (
          <div className="text-right">
            <div className="mono text-[13px] font-semibold leading-none text-[var(--ink)]">
              {s.odds !== null ? s.odds.toFixed(2) : s.american} <span className="text-[11px] font-normal text-[var(--faint)]">({s.american})</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-end gap-1.5">
              <span className="text-[10px] text-[var(--faint)]">mkt {pct(s.implied)}</span>
              {s.bestOdds != null && s.bestOdds > (s.odds ?? 0) + 0.005 ? (
                <span className="mono text-[10px] text-[var(--accent)]">
                  best {s.bestOdds.toFixed(2)}{s.bestProvider ? ` · ${s.bestProvider}` : ""}{s.bookCount ? ` (${s.bookCount} books)` : ""}
                </span>
              ) : s.bestProvider ? (
                <span className="text-[10px] text-[var(--faint)]">{s.bestProvider}{s.bookCount ? ` · ${s.bookCount} books` : ""}</span>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="w-[72px]" />
        )}
        {hasOdds ? <EdgePill edge={s.edge} /> : <span className="w-[72px]" />}
      </div>
    </div>
  );
}

function FixtureDetail({ fx }: { fx: Fixture }) {
  const [tab, setTab] = useState<MarketTab>("key");
  const keyGreens = useMemo(
    () =>
      tab === "key"
        ? sortByEdgeDesc(
            fx.markets.filter((s) => s.verdict === "green" && s.marketVerified === true && s.odds !== null),
            (s) => s.edge ?? pickEdge(s.prob, s.odds, s.implied),
          )
        : [],
    [fx.markets, tab],
  );
  const greenKeys = useMemo(() => new Set(keyGreens.map((s) => s.key)), [keyGreens]);
  const filtered = useMemo(() => {
    const groups = new Map<string, Selection[]>();
    for (const s of fx.markets) {
      if (!tabGroups(tab, s)) continue;
      if (tab === "key" && greenKeys.has(s.key)) continue;
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group)!.push(s);
    }
    return [...groups.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  }, [fx, tab, greenKeys]);
  const tabs: { id: MarketTab; label: string }[] = [
    { id: "key", label: "Top tips" },
    { id: "teams", label: "Teams & margins" },
    { id: "half", label: "Half-time" },
    { id: "scores", label: "Correct score" },
    { id: "all", label: "Everything" },
  ];

  const renderGroups = (list: [string, Selection[]][]) =>
    list.map(([group, items]) => (
      <div key={group}>
        <div className="mb-1.5 flex items-center gap-2 px-1">
          <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--faint)]">{group}</span>
          <span className="h-px flex-1 bg-white/[0.06]" />
          <span className="text-[11px] text-[var(--faint)]">{items.length}</span>
        </div>
        <div className="space-y-0.5">
          {items
            .slice()
            .sort((a, b) => b.prob - a.prob)
            .map((s) => <SelectionRow key={s.key} s={s} />)}
        </div>
      </div>
    ));

  if (fx.predictionSupported === false) {
    return (
      <div className="mt-3 border-t border-white/[0.07] pt-4">
        <div className="flex items-center justify-center gap-3">
          <div className="flex min-w-0 items-center justify-end gap-2">
            <span className="truncate text-[14px] font-bold text-[var(--heading)]">{fx.home.short}</span>
            <TeamBadge abbr={fx.home.abbr} name={fx.home.short} size={26} />
          </div>
          <span className="mono shrink-0 text-[12px] text-[var(--faint)]">vs</span>
          <div className="flex min-w-0 items-center gap-2">
            <TeamBadge abbr={fx.away.abbr} name={fx.away.short} size={26} />
            <span className="truncate text-[14px] font-bold text-[var(--heading)]">{fx.away.short}</span>
          </div>
        </div>
        <div className="card-soft mt-4 p-4 text-[13px] leading-relaxed text-[var(--muted)]">
          <div className="label mb-2">About this fixture</div>
          <p>{fx.dots[0] ?? "Only fixture details are available for this competition."}</p>
          <p className="mt-2">
            No forecast, tip or probability is shown because no shared prediction model is available
            for this fixture.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 border-t border-white/[0.07] pt-4">
      <div className="mb-4">
        <div className="flex items-center justify-center gap-3">
          <div className="flex min-w-0 items-center justify-end gap-2">
            <span className="truncate text-[14px] font-bold text-[var(--heading)]">{fx.home.short}</span>
            <TeamBadge abbr={fx.home.abbr} name={fx.home.short} size={26} />
          </div>
          <span className="mono shrink-0 text-[12px] text-[var(--faint)]">vs</span>
          <div className="flex min-w-0 items-center gap-2">
            <TeamBadge abbr={fx.away.abbr} name={fx.away.short} size={26} />
            <span className="truncate text-[14px] font-bold text-[var(--heading)]">{fx.away.short}</span>
          </div>
        </div>
        {(fx.neutralSite || fx.knockout || fx.tieNote || (fx.evidenceQuality && fx.evidenceQuality !== "high")) && (
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            {fx.neutralSite && (
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-[var(--muted)]">Neutral venue</span>
            )}
            {(fx.knockout || fx.tieNote) && (
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-[var(--muted)]">Knockout · 90 min forecast</span>
            )}
            {fx.evidenceQuality && fx.evidenceQuality !== "high" && (
              <span className="rounded-full border border-[var(--amber)]/30 bg-[var(--amber)]/10 px-2.5 py-1 text-[10.5px] font-medium text-[var(--amber)]">
                {fx.evidenceQuality === "low" ? "Low evidence · fallback ratings" : "Partial evidence · fallback rating"}
              </span>
            )}
          </div>
        )}
        <div className="mx-auto mt-3 max-w-md">
          <ProbBar
            parts={[
              { label: `${fx.home.short} win`, value: fx.headline.home, color: "var(--accent)" },
              { label: "Draw", value: fx.headline.draw, color: "var(--faint)" },
              { label: `${fx.away.short} win`, value: fx.headline.away, color: "var(--blue)" },
            ]}
            height={8}
          />
          <div className="mt-1.5 grid grid-cols-3 text-center text-[11.5px] text-[var(--faint)]">
            <span><span className="mono font-semibold text-[var(--ink)]">{pct(fx.headline.home)}</span> home</span>
            <span><span className="mono font-semibold text-[var(--ink)]">{pct(fx.headline.draw)}</span> draw</span>
            <span><span className="mono font-semibold text-[var(--ink)]">{pct(fx.headline.away)}</span> away</span>
          </div>
        </div>
      </div>

      <div className="mb-4">
        <TopMarketPanel market={fx.topMarket} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card-soft p-4">
          <div className="label mb-2.5">Why we like this match</div>
          <DotList items={fx.dots} />
          {fx.intel && (
            <div className="mt-4 grid gap-2 border-t border-white/[0.07] pt-3 sm:grid-cols-2">
              {([["home", fx.intel.home], ["away", fx.intel.away]] as const).map(([side, t]) => (
                <div key={side} className="text-[12px] leading-relaxed">
                  <div className="mono text-[11px] uppercase tracking-wide text-[var(--faint)]">{t.team} team news</div>
                  {t.out.length ? (
                    <div className="mt-0.5 text-[var(--amber)]">Out: {t.out.map((p) => p.name).join(", ")}</div>
                  ) : (
                    <div className="mt-0.5 text-[var(--accent)]">Nobody flagged out or doubtful</div>
                  )}
                  {t.doubtful.length > 0 && <div className="text-[var(--amber)]">Doubtful: {t.doubtful.map((p) => p.name).join(", ")}</div>}
                  <div className="text-[var(--muted)]">{t.restLabel}</div>
                  <div className="text-[var(--muted)]">
                    {t.lineupStatus === "confirmed" ? `Starting eleven confirmed (${t.lineup.length} starters)` : "Starting eleven not announced yet"}
                    {t.congestion === "very_busy" ? " · very busy schedule" : t.congestion === "busy" ? " · busy schedule" : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card-soft p-4">
          <div className="label mb-2.5 text-[var(--amber)]">What could go wrong</div>
          <DotList items={fx.risks} tone="amber" />
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/[0.07] pt-3 text-center">
            <div>
              <div className="label">Most likely score</div>
              <div className="mono mt-1 text-[14px] text-[var(--heading)]">{fx.lambdaHome.toFixed(1)} – {fx.lambdaAway.toFixed(1)}</div>
            </div>
            <div>
              <div className="label">Team strength gap</div>
              <div className="mono mt-1 text-[14px] text-[var(--heading)]">{fx.eloDiff > 0 ? "+" : ""}{fx.eloDiff.toFixed(0)}</div>
            </div>
            <div>
              <div className="label">Past similar matches</div>
              <div className="mono mt-1 text-[14px] text-[var(--heading)]">{fx.bucketN}</div>
            </div>
          </div>
        </div>
      </div>

      {fx.monteCarlo ? (
        <details className="mt-4 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
          <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
            Monte Carlo simulation details · {fx.monteCarlo.samples} runs
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-5">
            <div>
              <div className="label">Home win (sim)</div>
              <div className="mono mt-1 text-[13px] text-[var(--heading)]">{pct(fx.monteCarlo.homeWin)}</div>
            </div>
            <div>
              <div className="label">Draw (sim)</div>
              <div className="mono mt-1 text-[13px] text-[var(--heading)]">{pct(fx.monteCarlo.draw)}</div>
            </div>
            <div>
              <div className="label">Away win (sim)</div>
              <div className="mono mt-1 text-[13px] text-[var(--heading)]">{pct(fx.monteCarlo.awayWin)}</div>
            </div>
            <div>
              <div className="label">Over 2.5 / BTTS</div>
              <div className="mono mt-1 text-[13px] text-[var(--heading)]">{pct(fx.monteCarlo.over25)} / {pct(fx.monteCarlo.btts)}</div>
            </div>
            <div>
              <div className="label">Mean score (sim)</div>
              <div className="mono mt-1 text-[13px] text-[var(--heading)]">{fx.monteCarlo.meanHome.toFixed(2)}–{fx.monteCarlo.meanAway.toFixed(2)}</div>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[var(--faint)]">Seeded simulation of the same Dixon-Coles score model, shown for inspection only — the main numbers above use exact probabilities.</p>
        </details>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <div className="label">Every prediction for this match · big % = more likely to happen</div>
        <div className="hide-scroll-x flex max-w-full flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`chip !px-3 !py-1.5 !text-[12px] ${tab === t.id ? "chip-active" : ""}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 space-y-4">
        {keyGreens.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--accent)]">Strong picks · ranked by edge</span>
              <span className="h-px flex-1 bg-white/[0.06]" />
              <span className="text-[11px] text-[var(--faint)]">{keyGreens.length}</span>
            </div>
            <div className="space-y-0.5">
              {keyGreens.map((s) => <SelectionRow key={s.key} s={s} />)}
            </div>
          </div>
        )}
        {tab === "key" && keyGreens.length === 0 && (
          <p className="empty-note">No strong pick for this match right now. Other picks are under More picks.</p>
        )}
        {tab === "key" ? (
          <MorePicks count={filtered.reduce((n, [, items]) => n + items.length, 0)}>
            {renderGroups(filtered)}
          </MorePicks>
        ) : (
          renderGroups(filtered)
        )}
        {!filtered.length && <div className="p-4 text-sm text-[var(--faint)]">No predictions in this group for this match.</div>}
      </div>
    </div>
  );
}

function TeamLine({ team, size = 22 }: { team: Fixture["home"]; size?: number }) {
  return (
    <div className={`flex min-w-0 items-center gap-2`}>
      <TeamBadge abbr={team.abbr} name={team.short} size={size} />
      <span className="truncate text-[13.5px] font-semibold leading-tight text-[var(--heading)]">{team.short}</span>
      <span className="mono ml-auto hidden text-[11px] text-[var(--faint)] md:inline">{team.elo.toFixed(0)}</span>
    </div>
  );
}

function OneXTwo({ fx }: { fx: Fixture }) {
  const cells = [
    { k: "1", v: fx.headline.home },
    { k: "X", v: fx.headline.draw },
    { k: "2", v: fx.headline.away },
  ];
  const best = Math.max(fx.headline.home, fx.headline.draw, fx.headline.away);
  return (
    <div className="grid grid-cols-3 gap-1" aria-label="Home win, draw and away win chances">
      {cells.map((c) => (
        <div
          key={c.k}
          className={`rounded-[4px] border px-1 py-1 text-center ${
            c.v === best ? "border-[var(--accent)]/35 bg-[var(--accent)]/[0.09]" : "border-white/[0.07] bg-white/[0.03]"
          }`}
        >
          <div className="text-[9.5px] font-bold uppercase tracking-wider text-[var(--faint)]">{c.k}</div>
          <div className={`mono text-[12px] font-semibold leading-tight ${c.v === best ? "text-[var(--accent)]" : "text-[var(--ink)]"}`}>{pct(c.v)}</div>
        </div>
      ))}
    </div>
  );
}

export function FixtureCard({ fx, open, onToggle, updatedAt }: { fx: Fixture; open: boolean; onToggle: () => void; updatedAt?: string | null }) {
  const anyLive = fx.statusState === "in";
  const statusLabel = anyLive ? "LIVE" : fx.statusState === "post" ? "Final" : "Scheduled";
  return (
    <article className={`card overflow-hidden transition-colors ${open ? "border-[var(--accent)]/30" : "hover:border-white/[0.16]"}`}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="block w-full text-left">
        <div className="grid grid-cols-[44px_1fr_18px] items-center gap-x-3 px-4 pb-3 pt-4 sm:grid-cols-[56px_1fr_150px_18px] sm:px-5">
          <div className="text-center">
            {anyLive ? (
              <span className="mono inline-flex items-center gap-1 text-[11px] font-bold text-[var(--red)]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--red)] motion-reduce:animate-none" />
                LIVE
              </span>
            ) : (
              <>
                <span className="mono text-[12.5px] font-semibold text-[var(--ink)] sm:hidden">{formatTimeIST(fx.kickoff)}</span>
                <span className="mono hidden text-[12.5px] font-semibold leading-tight text-[var(--ink)] sm:block">{formatKickoff(fx.kickoff)}</span>
              </>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <TeamLine team={fx.home} />
            <TeamLine team={fx.away} />
            <div className="pt-1 sm:hidden">
              {fx.predictionSupported === false ? (
                <span className="inline-flex rounded-[4px] border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-[var(--muted)]">
                  Fixture only · no model
                </span>
              ) : (
                <OneXTwo fx={fx} />
              )}
            </div>
          </div>

          <div className="hidden sm:block">
            {fx.predictionSupported === false ? (
              <span className="inline-flex rounded-[4px] border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-[var(--muted)]">
                Fixture only · no model
              </span>
            ) : (
              <OneXTwo fx={fx} />
            )}
          </div>

          <ChevronDown size={16} className={`shrink-0 text-[var(--faint)] transition-transform ${open ? "rotate-180" : ""}`} />
        </div>

        <div className="px-4 pb-4 sm:px-5">
          <TopMarketPanel market={fx.topMarket} fixtureOnly={fx.predictionSupported === false} />
        </div>
      </button>
      {open && (
        <div className="bg-black/20 px-4 pb-5 sm:px-5">
          <FixtureDetail fx={fx} />
          {updatedAt ? (
            <p className="mt-4 text-[11px] text-[var(--faint)]">Data updated {formatTimeIST(updatedAt)}</p>
          ) : null}
        </div>
      )}
    </article>
  );
}

export default function FootballBoardClient({
  initial,
  tabMode = "all",
  now,
  embedded = false,
}: {
  initial: FootballBoard;
  tabMode?: "all" | "today" | "upcoming";
  now?: number;
  embedded?: boolean;
}) {
  const [board, setBoard] = useState<FootballBoard>(initial);
  const [league, setLeague] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "in" | "pre" | "post">("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [mountedAt] = useState(() => Date.now());
  const [prevInitial, setPrevInitial] = useState(initial);

  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setBoard(initial);
  }

  const clock = Math.max(now ?? 0, tick || mountedAt);

  useEffect(() => {
    if (tabMode === "all") return;
    const timer = setInterval(() => setTick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [tabMode]);

  const refresh = () => {
    setError(null);
    startTransition(async () => {
      try {
        const res = await fetch("/api/football?league=all&force=1&days=3", { cache: "no-store" });
        if (!res.ok) throw new Error("Live feed request failed");
        const json = (await res.json()) as FootballBoard;
        setBoard(json);
        const status = json.refresh?.status ?? "success";
        setFeedback(
          status === "success"
            ? { tone: "ok", text: "Updated successfully — showing the latest provider data." }
            : status === "partial"
              ? { tone: "warn", text: "Some providers refreshed. Showing the latest available data for the rest." }
              : { tone: "warn", text: "Refresh failed. Previous data is being displayed." },
        );
      } catch {
        setFeedback({ tone: "warn", text: "Refresh failed. Showing the previous data." });
        setError("Could not reach the live feed. Showing the last snapshot — try again in a moment.");
      }
    });
  };

  const windowed = useMemo(() => {
    if (tabMode === "all") return board.fixtures;
    const split = splitDashboardWindow(
      board.fixtures.map((fx) => ({ ...fx, sport: "football" as const, completedAt: fx.completedAt ?? null })),
      clock,
    );
    const ordered = tabMode === "today" ? [...split.live, ...split.today] : split.upcoming;
    const byId = new Map(board.fixtures.map((fx) => [fx.id, fx]));
    return ordered.map((fx) => byId.get(fx.id)).filter((fx): fx is Fixture => Boolean(fx));
  }, [board.fixtures, tabMode, clock]);

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: windowed.length };
    for (const fx of windowed) m[fx.league] = (m[fx.league] ?? 0) + 1;
    return m;
  }, [windowed]);

  const fixtures = useMemo(() => {
    const q = query.trim().toLowerCase();
    return windowed.filter((f) => {
      if (league !== "all" && f.league !== league) return false;
      if (statusFilter !== "all" && f.statusState !== statusFilter) return false;
      if (!q) return true;
      return [f.home.name, f.home.short, f.away.name, f.away.short, f.leagueName, f.leagueShort]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [windowed, league, query, statusFilter]);
  const greenCount = useMemo(
    () => fixtures.reduce((n, f) => n + f.topPicks.filter((p) => p.verdict === "green").length, 0),
    [fixtures],
  );

  return (
    <>
      {!embedded && (
      <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
        <span className={`pill ${board.live ? "pill-green" : "pill-trap"}`}>
          {board.live ? <Wifi size={12} /> : <WifiOff size={12} />}
          {board.live ? "Live feed connected" : "Showing snapshot"}
        </span>
        <span className="text-[12px] leading-relaxed text-[var(--faint)]">
          {board.refresh?.status === "failed"
            ? `Provider unavailable · ${board.refresh.lastSuccessAt ? `last successful update ${formatTimeIST(board.refresh.lastSuccessAt)}` : "no successful update yet"}`
            : board.refresh?.status === "partial"
              ? `Some providers delayed · ${board.refresh.lastSuccessAt ? `last successful update ${formatTimeIST(board.refresh.lastSuccessAt)}` : "no successful update yet"}`
              : `Fixtures and odds updated ${formatTimeIST(board.refresh?.lastSuccessAt ?? board.fetchedAt)}`}{" "}
          · ratings through {board.ratingsThrough}
        </span>
        <button type="button" className="btn ml-auto" onClick={refresh} disabled={pending}>
          <RefreshCw size={14} className={pending ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
          {pending ? "Fetching latest…" : "Refresh live data"}
        </button>
      </div>
      )}
      {!embedded && feedback && (
        <div
          role="status"
          className={`mb-5 rounded-[4px] border px-4 py-3 text-[13px] ${
            feedback.tone === "ok"
              ? "border-[var(--accent)]/30 bg-[var(--accent)]/[0.08] text-[var(--accent)]"
              : "border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] text-[var(--amber)]"
          }`}
        >
          {feedback.text}
        </div>
      )}
      {!embedded && error && <div className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">{error}</div>}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search teams, leagues or countries"
          aria-label="Search fixtures"
          className="input w-full sm:w-72"
        />
        <div className="hide-scroll-x flex gap-1.5" role="group" aria-label="Match status">
          {[
            { key: "all", label: "All", count: fixtures.length },
            { key: "in", label: "Live", count: fixtures.filter((f) => f.statusState === "in").length },
            { key: "pre", label: "Pre-match", count: fixtures.filter((f) => f.statusState === "pre").length },
            { key: "post", label: "Finished", count: fixtures.filter((f) => f.statusState === "post").length },
          ].map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setStatusFilter(s.key as typeof statusFilter)}
              className={`chip ${statusFilter === s.key ? "chip-active" : ""}`}
              aria-pressed={statusFilter === s.key}
            >
              {s.label}
              <span className={`mono text-[10.5px] ${statusFilter === s.key ? "text-[var(--on-accent)]/70" : "text-[var(--faint)]"}`}>{s.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="mb-7 flex flex-wrap items-center gap-3">
        <div className="hide-scroll-x flex gap-1.5">
          {[{ espn: "all", short: "All leagues" }, ...board.leagues].map((l) => (
            <button key={l.espn} type="button" onClick={() => setLeague(l.espn)} className={`chip ${league === l.espn ? "chip-active" : ""}`} aria-pressed={league === l.espn}>
              {l.short}
              <span className={`mono text-[10.5px] ${league === l.espn ? "text-[var(--on-accent)]/70" : "text-[var(--faint)]"}`}>{counts[l.espn] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      <SectionHead
        eyebrow="Football predictions"
        title={
          fixtures.length
            ? tabMode === "today"
              ? `${fixtures.length} live or starting within 12 hours`
              : tabMode === "upcoming"
                ? `${fixtures.length} match${fixtures.length === 1 ? "" : "es"} in 12–24 hours`
                : `${fixtures.length} upcoming match${fixtures.length === 1 ? "" : "es"}`
            : tabMode === "today"
              ? "No live or imminent matches"
              : tabMode === "upcoming"
                ? "No matches in 12–24 hours"
                : "No upcoming matches found"
        }
        sub={
          fixtures.length
            ? `${greenCount} strong tips where the simulation and three seasons of real results agree. Open any match to see every tip, how often it has landed, and the reasoning behind each call.`
            : "The ESPN feed did not return fixtures for this window in this selection. Try Refresh, or pick another league."
        }
      />

      {fixtures.length > 0 && (
        <FootballPicksView fixtures={fixtures} fetchedAt={board.refresh?.lastSuccessAt ?? board.fetchedAt} nowMs={clock} />
      )}

      {fixtures.length > 0 && (
        <details className="mt-8 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
          <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
            Detailed match cards ({fixtures.length})
          </summary>
          <div className="mt-4 space-y-8">
            {leagueGroups(fixtures).map(([lg, list]) => (
              <section key={lg}>
                <div className="mb-3 flex items-center gap-2.5 px-1">
                  <span className="text-[12.5px] font-extrabold uppercase tracking-[0.08em] text-[var(--heading)]">{lg}</span>
                  <span className="mono text-[11px] text-[var(--faint)]">{list.length} matches</span>
                  <span className="h-px flex-1 bg-white/[0.08]" />
                </div>
                <div className="space-y-3">
                  {list.map((fx) => (
                    <FixtureCard key={fx.id} fx={fx} open={openId === fx.id} onToggle={() => setOpenId(openId === fx.id ? null : fx.id)} updatedAt={board.fetchedAt} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </details>
      )}

      {!fixtures.length && (
        <div className="card p-8 text-center">
          <p className="text-[15px] font-semibold text-[var(--heading)]">Nothing scheduled in this window</p>
          <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[var(--muted)]">
            Leagues pause for international breaks and cup weekends. Hit refresh later, or check the {league === "all" ? "other leagues" : "All leagues tab"}.
          </p>
        </div>
      )}

      <details className="mt-12 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
        <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
          How to read this page
        </summary>
        <div className="mt-3 grid gap-x-8 gap-y-2.5 border-t border-white/[0.07] pt-4 text-[12.5px] leading-relaxed text-[var(--muted)] sm:grid-cols-2">
          <p><span className="font-semibold text-[var(--heading)]">Chance %</span> — how often this outcome comes out in thousands of simulated runs of the match.</p>
          <p><span className="font-semibold text-[var(--heading)]">&quot;Hit X% of the time&quot;</span> — how often the same kind of bet actually landed in real matches like this one, over the last three seasons.</p>
          <p><span className="font-semibold text-[var(--accent)]">Strong tip</span> — both the simulation and the real history agree it lands often, and it keeps landing season after season.</p>
          <p><span className="font-semibold text-[var(--amber)]">Risky</span> — looks tempting on paper, but real matches have punished it recently. Treat as a maybe, not a banker.</p>
        </div>
      </details>
    </>
  );
}
