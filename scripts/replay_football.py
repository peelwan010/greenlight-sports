"""Build the causal replay inputs for the exact football verdict backtest.

Only things known before kick-off are supplied here: Elo from earlier matches,
Poisson ratings refitted weekly on earlier matches, and historical profiles from
completed seasons (the same inputs the live board uses). Availability, rest and
lineups are not available historically and are therefore neutral (1.0).

Run: python3 scripts/replay_football.py
Output: data/replay_football.json
"""
import datetime as dt
import glob
import io
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import football as pf  # noqa: E402

CACHE = ROOT / "pipeline" / ".cache"
SEASONS = ["2021-22", "2022-23", "2023-24", "2024-25", "2025-26"]
TEST_SEASONS = ["2023-24", "2024-25", "2025-26"]
MAX_PROFILE_SEASONS = 3


def load_cached(prefix: str):
    hits = sorted(glob.glob(str(CACHE / f"{prefix}-*")))
    if not hits:
        raise SystemExit(f"missing cache for {prefix}")
    return Path(hits[0]).read_text(encoding="utf-8", errors="replace")


def load_matches():
    out = []
    for season in SEASONS:
        raw = json.loads(load_cached(f"of_{season}_en.1.json"))
        for m in raw["matches"]:
            sc = m.get("score")
            ft = sc.get("ft") if isinstance(sc, dict) else (sc if isinstance(sc, list) else None)
            if not ft or len(ft) != 2:
                continue
            ht = sc.get("ht") if isinstance(sc, dict) else None
            out.append({
                "season": season,
                "date": pd.Timestamp(m["date"]),
                "home": m["team1"],
                "away": m["team2"],
                "hg": int(ft[0]),
                "ag": int(ft[1]),
                "hthg": int(ht[0]) if ht and len(ht) == 2 and ht[0] is not None else None,
                "htag": int(ht[1]) if ht and len(ht) == 2 and ht[1] is not None else None,
            })
    # Stable sort by date only, the same ordering pipeline/football.py uses.
    out.sort(key=lambda m: m["date"])
    return out


def load_odds():
    text = load_cached("epl_results_with_odds.csv")
    odds = pd.read_csv(io.StringIO(text), low_memory=False)
    alias = pf._odds_alias()
    table = {}
    for _, r in odds.iterrows():
        try:
            h = alias.get(str(r["home_team"]), str(r["home_team"]) + " FC")
            a = alias.get(str(r["away_team"]), str(r["away_team"]) + " FC")
            tbl = pf.team_norm(h)
            taw = pf.team_norm(a)
            rec = {
                "home": float(r["market_avg_1x2_home_close"]),
                "draw": float(r["market_avg_1x2_draw_close"]),
                "away": float(r["market_avg_1x2_away_close"]),
                "over25": float(r["market_avg_over25_close"]),
                "under25": float(r["market_avg_under25_close"]),
            }
            opening = {
                "home": float(r["market_avg_1x2_home"]),
                "draw": float(r["market_avg_1x2_draw"]),
                "away": float(r["market_avg_1x2_away"]),
                "over25": float(r["market_avg_over25"]),
                "under25": float(r["market_avg_under25"]),
            }
            if not all(np.isfinite(list(rec.values()))):
                continue
            if not all(np.isfinite(list(opening.values()))):
                opening = None
        except Exception:
            continue
        table[(str(r["season"]), str(r["date"])[:10], tbl, taw)] = {"close": rec, "open": opening}
    return table


def causal_elo(matches, name_map, league="eng.1"):
    """Replay the production Elo loop from pipeline/football.py exactly.

    Same starting point (1500 at the first HIST_SEASON), same matches that
    update Elo (only HIST_SEASONS, sorted by date as the pipeline does), same
    update rule (ELO_HOME=55, K=20, goal-difference multiplier) and the same
    team keys (espnMaps.openToKey, falling back to "h:" + team_norm).
    Earlier seasons feed the Poisson fit only and never move Elo, because the
    pipeline never did that either.
    """
    def key(nm: str) -> str:
        return name_map.get(nm, "h:" + pf.team_norm(nm))

    elo = {}
    hist = [m for m in matches if m["season"] in pf.HIST_SEASONS]
    hist.sort(key=lambda m: m["date"])
    for m in hist:
        kh, ka = (league, key(m["home"])), (league, key(m["away"]))
        rh = elo.get(kh, 1500.0)
        ra = elo.get(ka, 1500.0)
        diff = (rh + pf.ELO_HOME) - ra
        m["eloDiff"] = diff
        m["fav_home"] = diff >= 0
        k = 20.0
        gd = abs(m["hg"] - m["ag"])
        mult = 1.0 if gd <= 1 else (1.5 if gd == 2 else (1.75 if gd == 3 else 2.0))
        sh = 1.0 if m["hg"] > m["ag"] else (0.5 if m["hg"] == m["ag"] else 0.0)
        exp_h = 1 / (1 + 10 ** ((ra - (rh + pf.ELO_HOME)) / 400))
        elo[kh] = rh + k * mult * (sh - exp_h)
        elo[ka] = ra + k * mult * ((1 - sh) - (1 - exp_h))
    return elo


def bucket_of(diff: float) -> str:
    ad = abs(diff)
    if ad < 50:
        return "even"
    side = "home" if diff > 0 else "away"
    tier = "50_150" if ad < 150 else ("150_300" if ad < 300 else "300p")
    return f"{side}_{tier}"


def add_outcome(holder, oc):
    holder["n"] += 1
    for k, v in oc.items():
        holder["totals"][k] = holder["totals"].get(k, 0) + int(v)


def profile_for(season: str, by_season: dict):
    """Profiles from the completed HIST_SEASONS before `season` (up to three), same shape and window as data/football.json."""
    prior = [s for s in pf.HIST_SEASONS if s < season][-MAX_PROFILE_SEASONS:]
    prof = {"all": {"n": 0, "totals": {}, "seasons": {}}, "buckets": {}}
    for s in prior:
        for m in by_season[s]:
            oc = pf.outcomes(m)
            b = bucket_of(m["eloDiff"])
            bucket = prof["buckets"].setdefault(b, {"n": 0, "totals": {}, "seasons": {}})
            for holder in (prof["all"], bucket):
                add_outcome(holder, oc)
                sh = holder["seasons"].setdefault(s, {"n": 0, "counts": {}})
                sh["n"] += 1
                for k, v in oc.items():
                    sh["counts"][k] = sh["counts"].get(k, 0) + int(v)
    return prof


def main():
    matches = load_matches()
    odds_table = load_odds()
    name_map = json.loads((ROOT / "data" / "football.json").read_text(encoding="utf-8"))["espnMaps"]["eng.1"]["openToKey"]
    causal_elo(matches, name_map)
    by_season = {}
    for m in matches:
        by_season.setdefault(m["season"], []).append(m)

    profiles = {s: profile_for(s, by_season) for s in TEST_SEASONS}
    rows = []
    refits = 0
    for test_season in TEST_SEASONS:
        test = by_season[test_season]
        train_base = [m for m in matches if m["season"] < test_season]
        current = []
        fit = None
        fit_date = None
        for m in test:
            # Weekly walk-forward refit: training data is strictly before the fixture date.
            if fit is None or (m["date"] - fit_date).days >= 7:
                train = train_base + [x for x in current if x["date"] < m["date"]]
                fit = pf.fit_poisson(train, m["date"].date())
                fit_date = m["date"]
                refits += 1
            att = fit["att"].get(m["home"])
            dfn_h = fit["def"].get(m["home"])
            att_a = fit["att"].get(m["away"])
            dfn = fit["def"].get(m["away"])
            if None in (att, dfn_h, att_a, dfn):
                current.append(m)
                continue
            lh = math.exp(fit["mu"] + fit["homeAdv"] + att + dfn)
            la = math.exp(fit["mu"] + att_a + dfn_h)
            date_s = m["date"].strftime("%Y-%m-%d")
            mk = odds_table.get((test_season, date_s, pf.team_norm(m["home"]), pf.team_norm(m["away"])))
            market = None
            if mk:
                close = mk["close"]
                imp = np.array([1 / close["home"], 1 / close["draw"], 1 / close["away"]])
                imp = imp / imp.sum()
                imp_o = np.array([1 / close["over25"], 1 / close["under25"]])
                imp_o = imp_o / imp_o.sum()
                market = {
                    # odds = closing market average; open = market average before the line moved
                    # (the price a bettor could take), used for ROI and CLV.
                    "odds": close,
                    "open": mk["open"],
                    "prob": {"home": float(imp[0]), "draw": float(imp[1]), "away": float(imp[2]), "over25": float(imp_o[0]), "under25": float(imp_o[1])},
                }
            rows.append({
                "season": test_season, "date": date_s, "home": m["home"], "away": m["away"],
                "hg": m["hg"], "ag": m["ag"], "hthg": m["hthg"], "htag": m["htag"],
                "lh": round(lh, 4), "la": round(la, 4), "rho": fit["rho"],
                "eloDiff": round(m["eloDiff"], 2), "market": market,
            })
            current.append(m)

    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "method": {
            "elo": "exact replay of the pipeline/football.py Elo loop: 1500 at the first HIST_SEASON, only HIST_SEASONS update Elo in date order, ELO_HOME=55, K=20, goal-diff multiplier, team keys from espnMaps.openToKey",
            "poisson": "production fit_poisson refitted weekly on all matches strictly before the fixture date (prior seasons + current season so far)",
            "profiles": f"completed seasons before each test season, up to {MAX_PROFILE_SEASONS}, bucketed by causal Elo at match time",
            "market": "odds = football-data.co.uk market average at close; open = market average before the close (price taken, used for ROI and CLV); prob = no-vig closing probabilities",
            "unavailable": ["injuries / availability", "rest and congestion", "confirmed line-ups"],
            "refits": refits,
        },
        "profiles": profiles,
        "matches": rows,
    }
    out_path = ROOT / "data" / "replay_football.json"
    out_path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {out_path} matches={len(rows)} refits={refits} size={out_path.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
