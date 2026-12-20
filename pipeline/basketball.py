import datetime as dt
import io
import json
import math
import os

import numpy as np
import pandas as pd

from common import DATA, SESSION, fetch_json, fetch_text, phi, r, write_json

REPO = "xtheredshirtx/fanduel-player-data"
BASE = f"https://raw.githubusercontent.com/{REPO}/main/NBA/csv/"


def _csv_names(season: str) -> list[str]:
    prefix = f"NBA_players_game_log_{season}_as_of_"
    names: list[str] = []
    try:
        items = fetch_json(f"https://api.github.com/repos/{REPO}/contents/NBA/csv", cache_key="fanduel_nba_csv.json", timeout=30, max_age_hours=6)
        names = sorted(it["name"] for it in items if it["name"].startswith(prefix) and it["name"].endswith(".csv"))
    except Exception as e:  # noqa: BLE001
        print(f"warning: GitHub listing failed for {season} ({e}); probing recent dates", flush=True)
    if names:
        return names
    # Listing can be rate-limited; raw.githubusercontent has no such limit, so probe recent dates.
    for back in range(0, 14):
        day = (dt.date.today() - dt.timedelta(days=back)).isoformat()
        probe = f"{prefix}{day}.csv"
        try:
            r = SESSION.head(BASE + probe, timeout=20)
            if r.status_code == 200:
                return [probe]
        except Exception:
            continue
    # Last resort: reuse the file the current data was built from (keeps the site on data, never crashes).
    try:
        prev = json.loads((DATA / "basketball.json").read_text(encoding="utf-8"))
        src = str(prev.get("sourceCsv", ""))
        if season in src:
            return [src]
    except Exception:
        pass
    raise RuntimeError(f"no NBA player log CSV found for {season}")


def latest_csv(season: str) -> str:
    name = _csv_names(season)[-1]
    try:
        day = dt.date.fromisoformat(name.rsplit("as_of_", 1)[-1].removesuffix(".csv"))
        age_days = (dt.date.today() - day).days
        if age_days > 4:
            print(f"warning: newest NBA log file for {season} is {age_days} days old ({name})", flush=True)
    except Exception:
        pass
    return name


def load_logs(season: str) -> pd.DataFrame:
    name = latest_csv(season)
    text = fetch_text(BASE + name, cache_key="nba_log_" + name, timeout=60, max_age_hours=12)
    df = pd.read_csv(io.StringIO(text))
    df = df.rename(columns={
        "Date": "date", "Player": "player", "ID": "id", "Team": "team", "Opp": "opp", "Pos": "pos",
        "Points": "pts", "Rebounds": "reb", "Assists": "ast", "Blocks": "blk", "Steals": "stl",
        "Turnovers": "tov", "Minutes": "min", "FGM": "fgm", "FGA": "fga", "3PM": "tpm", "3PA": "tpa",
        "FTM": "ftm", "FTA": "fta", "Off Reb": "oreb", "Def Reb": "dreb", "Fouls": "pf", "FD Pts": "fdpts",
    })
    num = ["pts", "reb", "ast", "blk", "stl", "tov", "min", "fgm", "fga", "tpm", "tpa", "ftm", "fta", "oreb", "dreb", "pf", "fdpts"]
    for c in num:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df["date"] = pd.to_datetime(df["date"])
    df = df.dropna(subset=["pts", "reb", "ast", "min", "fga", "fta", "tov", "oreb"])
    df = df[df["min"] > 0].copy()
    df["season"] = season
    df = df.sort_values(["date", "player"]).reset_index(drop=True)
    df.attrs["sourceCsv"] = name
    return df


def team_games(logs: pd.DataFrame) -> pd.DataFrame:
    tg = logs.groupby(["date", "team", "opp"], as_index=False).agg(
        pts=("pts", "sum"), fga=("fga", "sum"), fta=("fta", "sum"), tov=("tov", "sum"), oreb=("oreb", "sum"),
        fgm=("fgm", "sum"), tpm=("tpm", "sum"), players=("player", "nunique"),
    )
    opp = tg[["date", "team", "pts"]].rename(columns={"team": "opp", "pts": "opp_pts"})
    tg = tg.merge(opp, on=["date", "opp"], how="left")
    tg = tg.dropna(subset=["opp_pts"])
    tg["poss"] = tg["fga"] + 0.44 * tg["fta"] + tg["tov"] - tg["oreb"]
    return tg.sort_values(["date", "team"]).reset_index(drop=True)


def build_basketball():
    today = dt.date.today()
    logs24 = load_logs("2024-25")
    logs25 = load_logs("2025-26")
    logs26 = load_logs("2026-27")
    logs_all = pd.concat([logs25, logs26], ignore_index=True)

    tg25 = team_games(logs25)
    tg26 = team_games(logs26)
    tg = pd.concat([tg25.assign(season="2025-26"), tg26.assign(season="2026-27")], ignore_index=True).sort_values("date").reset_index(drop=True)

    # ---- team Elo walk-forward ----
    elo: dict[str, float] = {}
    tg["elo_home_pre"] = 0.0
    tg["elo_away_pre"] = 0.0
    acc_n = acc_ok = 0
    brier = ll = 0.0
    hc_n = hc_ok = 0
    first_date = tg["date"].min()
    for i, row in tg.iterrows():
        h, a = row["team"], row["opp"]
        rh, ra = elo.get(h, 1500.0), elo.get(a, 1500.0)
        tg.at[i, "elo_home_pre"] = rh
        tg.at[i, "elo_away_pre"] = ra
        exp_h = 1 / (1 + 10 ** ((ra - rh) / 400))
        won_h = row["pts"] > row["opp_pts"]
        if row["season"] == "2026-27" and (row["date"] - first_date).days > 14:
            acc_n += 1
            acc_ok += int((exp_h >= 0.5) == won_h)
            brier += (exp_h - (1.0 if won_h else 0.0)) ** 2
            ll += -(math.log(max(exp_h, 1e-6)) if won_h else math.log(max(1 - exp_h, 1e-6)))
            if max(exp_h, 1 - exp_h) >= 0.65:
                hc_n += 1
                hc_ok += int((exp_h >= 0.5) == won_h)
        k = 18.0 * (1 + 0.5 * min(abs(row["pts"] - row["opp_pts"]), 20) / 20)
        sh = 1.0 if won_h else 0.0
        elo[h] = rh + k * (sh - exp_h)
        elo[a] = ra + k * ((1 - sh) - (1 - exp_h))

    # ---- team ratings (recency weighted) ----
    ref = tg26["date"].max()
    w26 = np.exp(-(ref - tg26["date"]).dt.days / 60.0)
    w25 = np.exp(-(ref - tg25["date"]).dt.days / 60.0) * 0.35
    # weighted per-team averages
    frames = []
    for df, w in ((tg26, w26), (tg25, w25)):
        d = df.assign(w=w.values)
        frames.append(pd.concat([d[["team", "pts", "opp_pts", "poss", "w"]].rename(columns={"pts": "for", "opp_pts": "against"}),
                                 d[["opp", "opp_pts", "pts", "poss", "w"]].rename(columns={"opp": "team", "opp_pts": "for", "pts": "against"})]))
    tf = pd.concat(frames, ignore_index=True)
    agg = tf.groupby("team").apply(lambda g: pd.Series({
        "for": np.average(g["for"], weights=g["w"]),
        "against": np.average(g["against"], weights=g["w"]),
        "wf": g["w"].sum(),
    }), include_groups=False).reset_index()
    lg_avg = float(np.average(agg["for"], weights=agg["wf"]))
    lg_poss = float(np.average(tf["poss"], weights=tf["w"]))

    # pace (possessions) per team, recent
    pace_frames = []
    for df, w in ((tg26, w26), (tg25, w25)):
        d = df.assign(w=w)
        pace_frames.append(d[["team", "poss", "w"]])
        pace_frames.append(d[["opp", "poss", "w"]].rename(columns={"opp": "team"}))
    pf = pd.concat(pace_frames, ignore_index=True)
    pace = pf.groupby("team").apply(lambda g: np.average(g["poss"], weights=g["w"]) / lg_poss, include_groups=False).to_dict()

    # sigma estimates from residual totals and margins
    resid_total, resid_margin = [], []
    for _, row in tg26.iterrows():
        h, a = row["team"], row["opp"]
        if h in pace and a in pace:
            pm = (pace[h] + pace[a]) / 2
            eh = lg_avg * (agg.loc[agg.team == h, "for"].iloc[0] / lg_avg) * (agg.loc[agg.team == a, "against"].iloc[0] / lg_avg) * pm * 1.02
            ea = lg_avg * (agg.loc[agg.team == a, "for"].iloc[0] / lg_avg) * (agg.loc[agg.team == h, "against"].iloc[0] / lg_avg) * pm * 0.98
            resid_total.append((row["pts"] + row["opp_pts"]) - (eh + ea))
            resid_margin.append((row["pts"] - row["opp_pts"]) - (eh - ea))
    sigma_total = float(np.std(resid_total)) if len(resid_total) > 30 else 19.0
    sigma_margin = float(np.std(resid_margin)) if len(resid_margin) > 30 else 13.0

    # form & recent
    team_meta = {}
    for t in sorted(set(tg26["team"])):
        g = tg26[tg26["team"] == t].sort_values("date")
        w = int((g["pts"] > g["opp_pts"]).sum())
        team_meta[t] = {
            "abbr": t,
            "logo": f"https://a.espncdn.com/i/teamlogos/nba/500/{t.lower()}.png",
            "elo": round(elo.get(t, 1500.0), 1),
            "off": round(float(agg.loc[agg.team == t, "for"].iloc[0]) / lg_avg, 4) if (agg.team == t).any() else 1.0,
            "def": round(float(agg.loc[agg.team == t, "against"].iloc[0]) / lg_avg, 4) if (agg.team == t).any() else 1.0,
            "pace": round(float(pace.get(t, 1.0)), 4),
            "season": {"gp": int(len(g)), "w": w, "l": int(len(g) - w),
                       "ppg": round(float(g["pts"].mean()), 1) if len(g) else 0,
                       "oppPpg": round(float(g["opp_pts"].mean()), 1) if len(g) else 0},
            "last10": [
                {"date": row["date"].strftime("%Y-%m-%d"), "opp": row["opp"], "pts": int(row["pts"]), "oppPts": int(row["opp_pts"]), "w": bool(row["pts"] > row["opp_pts"])}
                for _, row in g.tail(10).iterrows()
            ],
        }

    # ---- player logs export ----
    players = {}
    l25 = logs25.copy(); l26 = logs26.copy()
    l25["date_s"] = l25["date"].dt.strftime("%Y-%m-%d")
    l26["date_s"] = l26["date"].dt.strftime("%Y-%m-%d")
    cols = ["date_s", "opp", "min", "pts", "reb", "ast", "tpm", "stl", "blk", "tov", "fga", "fta"]
    # latest team per player in 2026-27
    latest = l26.sort_values("date").groupby("id").tail(1).set_index("id")
    for pid, grp in l26.groupby("id"):
        name = str(latest.at[pid, "player"])
        team = str(latest.at[pid, "team"])
        pos = str(latest.at[pid, "pos"])
        g26 = grp.sort_values("date")
        g25 = l25[l25["id"] == pid].sort_values("date")
        if len(g26) < 3:
            continue
        gl26 = [[row["date_s"], row["opp"], int(row["min"]), int(row["pts"]), int(row["reb"]), int(row["ast"]), int(row["tpm"]), int(row["stl"]), int(row["blk"]), int(row["tov"]), int(row["fga"]), int(row["fta"])] for _, row in g26.iterrows()]
        gl25 = [[row["date_s"], row["opp"], int(row["min"]), int(row["pts"]), int(row["reb"]), int(row["ast"]), int(row["tpm"]), int(row["stl"]), int(row["blk"]), int(row["tov"]), int(row["fga"]), int(row["fta"])] for _, row in g25.tail(40).iterrows()]
        players[str(pid)] = {
            "id": str(pid), "name": name, "team": team, "pos": pos,
            "games": int(len(g26)), "min": round(float(g26["min"].mean()), 1),
            "ppg": round(float(g26["pts"].mean()), 1), "rpg": round(float(g26["reb"].mean()), 1),
            "apg": round(float(g26["ast"].mean()), 1), "tpg": round(float(g26["tpm"].mean()), 2),
            "lastDate": str(latest.at[pid, "date_s"]),
            "logs26": gl26, "logs25": gl25,
        }

    # ---- team defensive factors by stat (2026-27, what each team allows vs league average) ----
    def team_allowed(df: pd.DataFrame, col: str) -> pd.Series:
        allowed = df.groupby(["opp", "date"], as_index=False)[col].sum()
        return allowed.groupby("opp")[col].mean()

    allowed_league = {col: float(tg26_allowed[col].mean()) for col, tg26_allowed in {
        c: logs26.assign(pts=logs26["pts"]).groupby(["opp", "date"], as_index=False)[c].sum() for c in ("pts", "reb", "ast", "tpm")
    }.items()}
    team_def = {}
    for c in ("pts", "reb", "ast", "tpm"):
        per_team = logs26.groupby(["opp", "date"], as_index=False)[c].sum().groupby("opp")[c].mean()
        team_def[c] = {t: round(float(per_team.get(t, allowed_league[c])) / allowed_league[c], 4) for t in team_meta}
    league_avgs = {c: round(allowed_league[c], 2) for c in allowed_league}

    # ---- player prop calibration backtest (2026-27, walk-forward, standard lines) ----
    std_lines = {"pts": [9.5, 14.5, 19.5, 24.5, 29.5], "reb": [3.5, 5.5, 7.5, 9.5], "ast": [1.5, 3.5, 5.5, 7.5], "tpm": [0.5, 1.5, 2.5, 3.5]}
    std_floors = {"pts": 4.5, "reb": 2.0, "ast": 1.8, "tpm": 0.9}
    labels = {"pts": "Points", "reb": "Rebounds", "ast": "Assists", "tpm": "Threes"}
    # rolling prior allowed factor for the opponent (strictly before each game date)
    allowed_prior = {}
    for c in ("pts", "reb", "ast", "tpm"):
        ag_ = logs26.groupby(["opp", "date"], as_index=False)[c].sum().sort_values("date")
        ag_["prior_team"] = ag_.groupby("opp")[c].transform(lambda s: s.shift(1).expanding().mean())
        daily = ag_.groupby("date")[c].mean().sort_index()
        league_prior = daily.shift(1).expanding().mean()
        ag_["league_prior"] = ag_["date"].map(league_prior)
        ag_["factor"] = (ag_["prior_team"] / ag_["league_prior"]).clip(0.85, 1.15)
        allowed_prior[c] = ag_.set_index(["opp", "date"])["factor"]

    prop_bt = {}
    for stat, lines_for_stat in std_lines.items():
        floor = std_floors[stat]
        pairs = []
        for pid, grp in l26.groupby("id"):
            g = grp.sort_values("date")
            vals = g[stat].astype(float).values
            opps = g["opp"].astype(str).values
            dates = g["date"].values
            for i in range(8, len(g)):
                prior = vals[:i]
                recent = vals[max(0, i - 15):i]
                wts = 0.88 ** np.arange(len(recent))[::-1]
                ewma = float(np.average(recent, weights=wts))
                base = 0.72 * ewma + 0.28 * float(prior.mean())
                try:
                    fac = float(allowed_prior[stat].get((opps[i], dates[i]), 1.0))
                except Exception:
                    fac = 1.0
                if not np.isfinite(fac):
                    fac = 1.0
                mu = base * (0.55 + 0.45 * fac)
                sd = max(float(recent.std(ddof=1)) if len(recent) > 2 else floor, floor)
                for line in lines_for_stat:
                    p_over = 1 - phi((line - mu) / sd)
                    actual = 1 if vals[i] > line else 0
                    pairs.append((p_over, actual))
        if not pairs:
            prop_bt[stat] = {"label": labels[stat], "n": 0, "lines": lines_for_stat}
            continue
        arr = np.array(pairs)
        p, y = arr[:, 0], arr[:, 1]
        bins = []
        for lo in np.arange(0.0, 1.0, 0.1):
            m = (p >= lo) & (p < lo + 0.1 + (1e-9 if lo >= 0.899 else 0))
            if m.sum() < 20:
                continue
            bins.append({"label": f"{int(lo*100)}-{int(round((lo+0.1)*100))}%", "n": int(m.sum()),
                         "pred": round(float(p[m].mean()), 3), "actual": round(float(y[m].mean()), 3)})
        high = p >= 0.70
        mid = (p >= 0.60) & (p < 0.70)
        prop_bt[stat] = {
            "label": labels[stat], "n": int(len(p)), "brier": round(float(np.mean((p - y) ** 2)), 4),
            "baseRate": round(float(y.mean()), 3), "meanPred": round(float(p.mean()), 3),
            "lines": lines_for_stat,
            "bins": bins,
            "highConf": {"threshold": 0.70, "n": int(high.sum()), "pred": round(float(p[high].mean()), 3) if high.any() else None,
                         "actual": round(float(y[high].mean()), 3) if high.any() else None},
            "midConf": {"threshold": 0.60, "n": int(mid.sum()), "pred": round(float(p[mid].mean()), 3) if mid.any() else None,
                        "actual": round(float(y[mid].mean()), 3) if mid.any() else None},
        }

    # season averages for 2024-25 baseline
    base2425 = {}
    for pid, grp in logs24.groupby("id"):
        base2425[str(pid)] = [round(float(grp["pts"].mean()), 1), round(float(grp["reb"].mean()), 1), round(float(grp["ast"].mean()), 1)]

    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "sourceCsv": str(logs26.attrs.get("sourceCsv", "")),
        "ratingsThrough": ref.strftime("%Y-%m-%d"),
        "league": {"avgPoints": round(lg_avg, 2), "avgPoss": round(lg_poss, 1), "sigmaTotal": round(sigma_total, 2), "sigmaMargin": round(sigma_margin, 2), "homeBoost": 1.02},
        "teams": team_meta,
        "teamDef": team_def,
        "leagueAvgs": league_avgs,
        "stdLines": std_lines,
        "stdFloors": std_floors,
        "players": players,
        "base2425": base2425,
        "backtest": {
            "teamElo": {"games": acc_n, "accuracy": round(acc_ok / max(acc_n, 1), 4), "brier": round(brier / max(acc_n, 1), 4),
                        "logLoss": round(ll / max(acc_n, 1), 4),
                        "highConf": {"threshold": 0.65, "n": hc_n, "accuracy": round(hc_ok / max(hc_n, 1), 4) if hc_n else None}},
            "playerProps": prop_bt,
        },
    }
    write_json("basketball.json", out)
    return out
