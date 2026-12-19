"""Build the causal replay inputs for the exact basketball prop rule backtest.

For every player-game from the 2026-27 logs (from each player's 8th game on), the
replay uses only what was known before tip-off: earlier game logs, last season's
logs, the player's minutes trend before the game, and the opponent's rolling
defensive factor from earlier dates (clipped 0.85-1.15, same as the pipeline).
Usage-gap lifts need historical injury reports, which are not available, so the
gap factor is neutral (1.0) in the replay and every live pick with an active gap
lift is outside this backtest.

Run: python3 scripts/replay_basketball.py
Output: data/replay_basketball.json
"""
import datetime as dt
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
STATS = ["pts", "reb", "ast", "tpm"]


def build_opp_factors(logs26: pd.DataFrame):
    allowed_prior = {}
    for c in STATS:
        ag = logs26.groupby(["opp", "date"], as_index=False)[c].sum().sort_values("date")
        ag["prior_team"] = ag.groupby("opp")[c].transform(lambda s: s.shift(1).expanding().mean())
        daily = ag.groupby("date")[c].mean().sort_index()
        league_prior = daily.shift(1).expanding().mean()
        ag["league_prior"] = ag["date"].map(league_prior)
        ag["factor"] = (ag["prior_team"] / ag["league_prior"]).clip(0.85, 1.15).round(4)
        allowed_prior[c] = ag.set_index(["opp", "date"])["factor"]
    return allowed_prior


def main():
    # Read the raw logs from the same cache the pipeline uses; never hit the network.
    cache = ROOT / "pipeline" / ".cache"

    def read_season(season: str) -> pd.DataFrame:
        hits = sorted(cache.glob(f"nba_log_NBA_players_game_log_{season}_as_of_*.csv-*"))
        if not hits:
            raise SystemExit(f"missing cached player logs for {season}")
        df = pd.read_csv(hits[-1])
        df = df.rename(columns={
            "Date": "date", "Player": "player", "ID": "id", "Team": "team", "Opp": "opp", "Pos": "pos",
            "Points": "pts", "Rebounds": "reb", "Assists": "ast", "Minutes": "min", "3PM": "tpm",
        })
        for c in ("pts", "reb", "ast", "min", "tpm"):
            df[c] = pd.to_numeric(df[c], errors="coerce")
        df["date"] = pd.to_datetime(df["date"])
        return df.dropna(subset=["pts", "reb", "ast", "min", "tpm"])

    logs26 = read_season("2026-27")
    logs25 = read_season("2025-26")
    allowed = build_opp_factors(logs26)

    players = []
    for pid, grp in logs26.groupby("id"):
        g = grp.sort_values("date")
        if len(g) < 9:
            continue
        g25 = logs25[logs25["id"] == pid].sort_values("date")
        rows = []
        for _, r in g.iterrows():
            rows.append({
                "date": r["date"].strftime("%Y-%m-%d"), "opp": str(r["opp"]), "min": int(r["min"]),
                "pts": int(r["pts"]), "reb": int(r["reb"]), "ast": int(r["ast"]), "tpm": int(r["tpm"]),
            })
        prev = [{
            "date": r["date"].strftime("%Y-%m-%d"), "opp": str(r["opp"]), "min": int(r["min"]),
            "pts": int(r["pts"]), "reb": int(r["reb"]), "ast": int(r["ast"]), "tpm": int(r["tpm"]),
        } for _, r in g25.iterrows()]
        last = g.iloc[-1]
        players.append({
            "id": str(pid), "name": str(last["player"]), "team": str(last["team"]), "pos": str(last["pos"]),
            "rows": rows, "prev": prev,
        })

    factors = {}
    for c in STATS:
        by_date = {}
        for (opp, date), fac in allowed[c].items():
            d = pd.Timestamp(date).strftime("%Y-%m-%d")
            if np.isfinite(fac):
                by_date.setdefault(d, {})[str(opp)] = float(fac)
        factors[c] = by_date

    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "method": {
            "walkForward": "inputs strictly before each game date; player must have at least 7 prior games this season",
            "oppFactor": "opponent rolling prior allowed per stat / rolling prior league average, clipped 0.85-1.15",
            "unavailable": ["historical injury reports (usage-gap lift held at 1.0)", "first-quarter split logs", "player prop market odds"],
        },
        "factors": factors,
        "players": players,
    }
    path = ROOT / "data" / "replay_basketball.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {path} players={len(players)} size={path.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
