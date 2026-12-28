#!/usr/bin/env python3
"""Train and evaluate a silent NBA player-props challenger model.

Free public historical player logs are used for past seasons. The model never
creates betting lines: the holdout uses a neutral evaluation threshold derived
from prior games only for scoring, and production picks still require a real
bookmaker quote.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

BASE_URL = "https://raw.githubusercontent.com/xtheredshirtx/fanduel-player-data/main/NBA/csv"
CSV_INDEX_URL = "https://api.github.com/repos/xtheredshirtx/fanduel-player-data/contents/NBA/csv"
SOURCE_SEASONS = ("2024-25", "2025-26", "2026-27")
STAT_COLUMNS = {"pts": "Points", "reb": "Rebounds", "ast": "Assists", "tpm": "3PM"}
STATS = tuple(STAT_COLUMNS)
TRAIN_SEASONS = ("2024-25", "2025-26")
HOLDOUT_SEASON = "2026-27"
ALPHA = 10.0
MIN_HOLDOUT_ROWS = 500
MIN_MAE_IMPROVEMENT = 0.01
MIN_BRIER_IMPROVEMENT = 0.002


def normal_cdf(z: np.ndarray | float) -> np.ndarray:
    arr = np.asarray(z, dtype=float)
    return 0.5 * (1.0 + np.vectorize(math.erf)(arr / math.sqrt(2.0)))


def resolve_sources(seasons: tuple[str, ...] = SOURCE_SEASONS) -> dict[str, str]:
    """Pick the newest published game-log CSV per season; snapshots roll daily."""
    req = urllib.request.Request(CSV_INDEX_URL, headers={"User-Agent": "greenlight-props-training"})
    with urllib.request.urlopen(req, timeout=60) as res:
        listing = json.load(res)
    names = [entry["name"] for entry in listing if entry.get("type") == "file"]
    sources: dict[str, str] = {}
    for season in seasons:
        matches = sorted(n for n in names if n.startswith(f"NBA_players_game_log_{season}_as_of_") and n.endswith(".csv"))
        if matches:
            sources[season] = f"{BASE_URL}/{matches[-1]}"
    return sources


def load_logs(seasons: tuple[str, ...] | list[str]) -> pd.DataFrame:
    frames = []
    sources = resolve_sources(tuple(seasons))
    missing = [s for s in seasons if s not in sources]
    if missing:
        raise RuntimeError(f"no published game-log CSV found for seasons: {missing}")
    for season in seasons:
        url = sources[season]
        with urllib.request.urlopen(url, timeout=60) as res:
            df = pd.read_csv(res)
        df["Season"] = season
        frames.append(df)
    data = pd.concat(frames, ignore_index=True)
    data["Date"] = pd.to_datetime(data["Date"], errors="coerce")
    for col in ["Points", "Rebounds", "Assists", "3PM", "Minutes"]:
        data[col] = pd.to_numeric(data[col], errors="coerce")
    data = data.dropna(subset=["Date", "Player", "ID", "Minutes", "Points", "Rebounds", "Assists", "3PM"])
    data = data.sort_values(["Player", "Date"]).reset_index(drop=True)
    data["days_rest"] = data.groupby("Player", sort=False)["Date"].diff().dt.days.clip(0, 14).fillna(7.0)
    return data


def feature_columns(stat: str) -> list[str]:
    cross = [f"{other}_{'roll5'}" for other in STATS if other != stat]
    return [
        f"{stat}_roll5", f"{stat}_roll10", f"{stat}_roll20", f"{stat}_season",
        "min_roll5", "min_season", "days_rest", *cross,
    ]


def feature_columns_matchup(stat: str) -> list[str]:
    """Challenger features: the base set plus opponent-memory, all pre-game."""
    return feature_columns(stat) + [f"opp_def_{stat}", f"{stat}_vs_opp"]


def _opponent_memory(df: pd.DataFrame) -> pd.DataFrame:
    """Per-row pre-game opponent-defence and player-vs-opponent indices.

    Every value uses rows dated strictly before the current game: a defence's
    own game is shifted out of its allowance, and a player's history against
    the opponent excludes tonight. Ratios centre on 1.0 so a first meeting or
    an unseen opponent is neutral rather than missing.
    """
    out = df.copy()
    out["_row"] = np.arange(len(out))
    for stat, col in STAT_COLUMNS.items():
        league_by_date = out.groupby("Date", sort=True)[col].mean()
        league_pre = league_by_date.shift(1).expanding().mean()

        per_game = out.groupby(["Opp", "Date"], sort=True)[col].mean().reset_index(name="allowed")
        per_game = per_game.sort_values(["Opp", "Date"])
        grp = per_game.groupby("Opp", sort=False)["allowed"]
        per_game["opp_allowed_season"] = grp.transform(lambda s: s.shift(1).expanding().mean())
        per_game["opp_allowed_roll10"] = grp.transform(lambda s: s.shift(1).rolling(10, min_periods=3).mean())
        per_game["opp_allowed"] = per_game[["opp_allowed_season", "opp_allowed_roll10"]].mean(axis=1)
        defence = dict(zip(zip(per_game["Opp"], per_game["Date"]), per_game["opp_allowed"]))

        league_map = dict(zip(out["Date"], out["Date"].map(league_pre)))
        opp_def = np.array(
            [defence.get((o, d), np.nan) / league_map.get(d, np.nan) for o, d in zip(out["Opp"], out["Date"])]
        )
        out[f"opp_def_{stat}"] = pd.Series(opp_def, index=out.index).fillna(1.0)

        vs = out.sort_values(["Player", "Date"])
        same_pair = vs[
            (vs["Player"] == vs["Player"].shift(1)) & (vs["Opp"] == vs["Opp"].shift(1))
        ].copy()
        pair = same_pair.groupby(["Player", "Opp"], sort=False)[col]
        same_pair["vs_pre"] = pair.transform(lambda s: s.shift(1).expanding().mean())
        season_pre = vs.groupby("Player", sort=False)[col].transform(lambda s: s.shift(1).expanding().mean())
        same_pair["season_pre"] = season_pre.reindex(same_pair.index)
        ratio = (same_pair["vs_pre"] / same_pair["season_pre"]).where(
            same_pair["vs_pre"].notna() & (same_pair["season_pre"] > 0)
        )
        same_pair[f"{stat}_vs_opp"] = ratio.fillna(1.0)
        out = out.merge(same_pair[["_row", f"{stat}_vs_opp"]], on="_row", how="left")
        out[f"{stat}_vs_opp"] = out[f"{stat}_vs_opp"].fillna(1.0)

    return out.drop(columns=["_row"])


def add_features(df: pd.DataFrame) -> pd.DataFrame:
    """Build strictly pre-game rollups; today's result is never an input."""
    out = df.copy()
    if "days_rest" not in out:
        out["days_rest"] = out.groupby("Player", sort=False)["Date"].diff().dt.days.clip(0, 14).fillna(7.0)
    grouped = out.groupby("Player", sort=False)
    for stat, col in STAT_COLUMNS.items():
        target = grouped[col]
        for w in (5, 10, 20):
            out[f"{stat}_roll{w}"] = target.transform(lambda s, w=w: s.shift(1).rolling(w, min_periods=2).mean())
        out[f"{stat}_season"] = target.transform(lambda s: s.shift(1).expanding().mean())
    out["min_roll5"] = grouped["Minutes"].transform(lambda s: s.shift(1).rolling(5, min_periods=2).mean())
    out["min_season"] = grouped["Minutes"].transform(lambda s: s.shift(1).expanding().mean())
    return _opponent_memory(out)


def fit_ridge(X: np.ndarray, y: np.ndarray, alpha: float = ALPHA) -> dict[str, Any]:
    mean = X.mean(axis=0)
    std = X.std(axis=0)
    std = np.where(std < 1e-8, 1.0, std)
    Z = (X - mean) / std
    Z = np.column_stack([np.ones(len(Z)), Z])
    penalty = np.eye(Z.shape[1]) * alpha
    penalty[0, 0] = 0.0
    weights = np.linalg.solve(Z.T @ Z + penalty, Z.T @ y)
    return {"mean": mean.tolist(), "std": std.tolist(), "weights": weights.tolist()}


def predict_ridge(model: dict[str, Any], X: np.ndarray) -> np.ndarray:
    Z = (X - np.asarray(model["mean"])) / np.asarray(model["std"])
    Z = np.column_stack([np.ones(len(Z)), Z])
    return Z @ np.asarray(model["weights"])


def baseline_projection(frame: pd.DataFrame, stat: str) -> np.ndarray:
    """The shipped-style statistical baseline: recent-window blend, no learned weights."""
    return 0.5 * frame[f"{stat}_roll5"].to_numpy(float) + 0.3 * frame[f"{stat}_roll10"].to_numpy(float) + 0.2 * frame[f"{stat}_season"].to_numpy(float)


def over_probability(mu: np.ndarray, sigma: float, line: np.ndarray) -> np.ndarray:
    return 1.0 - normal_cdf((line - mu) / max(sigma, 1e-6))


def brier(probs: np.ndarray, actual_over: np.ndarray) -> float:
    return float(np.mean((probs - actual_over) ** 2))


def train_stat(train: pd.DataFrame, holdout: pd.DataFrame, stat: str, matchup: bool = False) -> dict[str, Any]:
    col = STAT_COLUMNS[stat]
    cols = feature_columns_matchup(stat) if matchup else feature_columns(stat)
    fit = train.dropna(subset=cols + [col]).copy()
    test = holdout.dropna(subset=cols + [col]).copy()
    X_train = fit[cols].to_numpy(float)
    y_train = fit[col].to_numpy(float)
    model = fit_ridge(X_train, y_train)
    train_pred = predict_ridge(model, X_train)
    sigma = float(max(np.std(y_train - train_pred, ddof=1), 0.25))

    X_test = test[cols].to_numpy(float)
    y_test = test[col].to_numpy(float)
    model_pred = predict_ridge(model, X_test)
    base_pred = baseline_projection(test, stat)
    base_resid = y_train - baseline_projection(fit, stat)
    base_sigma = float(max(np.std(base_resid, ddof=1), 0.25))

    model_mae = float(np.mean(np.abs(y_test - model_pred)))
    base_mae = float(np.mean(np.abs(y_test - base_pred)))
    # Neutral evaluation threshold from pre-game baseline, never used as a betting line.
    line = np.round(base_pred * 2.0) / 2.0
    actual_over = (y_test > line).astype(float)
    model_probs = over_probability(model_pred, sigma, line)
    base_probs = over_probability(base_pred, base_sigma, line)
    model_brier = brier(model_probs, actual_over)
    base_brier = brier(base_probs, actual_over)
    return {
        "stat": stat,
        "n_train": int(len(fit)),
        "n_holdout": int(len(test)),
        "mae": model_mae,
        "baselineMae": base_mae,
        "maeImprovement": (base_mae - model_mae) / base_mae if base_mae else 0.0,
        "brier": model_brier,
        "baselineBrier": base_brier,
        "brierImprovement": base_brier - model_brier,
        "sigma": sigma,
        "model": model,
        "features": cols,
        "note": "Evaluation threshold is pre-game baseline rounded to 0.5; not a bookmaker line.",
    }


def evaluate_gate(metrics: dict[str, dict[str, Any]]) -> dict[str, Any]:
    eligible = [m for m in metrics.values() if m["n_holdout"] >= MIN_HOLDOUT_ROWS]
    mae_wins = sum(1 for m in eligible if m["maeImprovement"] >= MIN_MAE_IMPROVEMENT)
    brier_wins = sum(1 for m in eligible if m["brierImprovement"] >= MIN_BRIER_IMPROVEMENT)
    worst_brier_delta = min((m["brierImprovement"] for m in eligible), default=0.0)
    enough_stats = len(eligible) >= 3
    promote = (
        enough_stats
        and mae_wins >= 3
        and brier_wins >= 3
        and worst_brier_delta >= -0.005
    )
    return {
        "promote": bool(promote),
        "eligibleStats": len(eligible),
        "maeWins": mae_wins,
        "brierWins": brier_wins,
        "worstBrierImprovement": worst_brier_delta,
        "thresholds": {
            "minHoldoutRows": MIN_HOLDOUT_ROWS,
            "minMaeImprovement": MIN_MAE_IMPROVEMENT,
            "minBrierImprovement": MIN_BRIER_IMPROVEMENT,
            "requiredStatWins": 3,
            "minEligibleStats": 3,
        },
    }


def run_training(out_dir: Path, now: dt.datetime | None = None) -> dict[str, Any]:
    now = now or dt.datetime.now(dt.timezone.utc)
    logs = add_features(load_logs(list(SOURCE_SEASONS)))
    train = logs[logs["Season"].isin(TRAIN_SEASONS)]
    holdout = logs[logs["Season"] == HOLDOUT_SEASON]
    base_metrics: dict[str, dict[str, Any]] = {}
    challenger_metrics: dict[str, dict[str, Any]] = {}
    artifacts: dict[str, Any] = {}
    for stat in STATS:
        result = train_stat(train, holdout, stat)
        base_metrics[stat] = {k: v for k, v in result.items() if k not in {"model", "features"}}
        challenger = train_stat(train, holdout, stat, matchup=True)
        challenger_metrics[stat] = {k: v for k, v in challenger.items() if k not in {"model", "features"}}
        artifacts[stat] = {"model": challenger["model"], "features": challenger["features"], "sigma": challenger["sigma"]}
    gate = evaluate_gate(challenger_metrics)
    # The challenger replaces the plain feature model only if it also beats it
    # on holdout MAE for most stats, not merely the shipped-style baseline.
    mae_wins_vs_plain = sum(
        1 for stat in STATS
        if challenger_metrics[stat]["mae"] <= base_metrics[stat]["mae"]
    )
    gate["challengerVsPlainMaeWins"] = mae_wins_vs_plain
    gate["promote"] = bool(gate["promote"] and mae_wins_vs_plain >= 3)
    metrics = challenger_metrics
    version = f"nba-props-{now.strftime('%Y%m%dT%H%M%SZ')}"
    artifact = {
        "schemaVersion": 1,
        "modelVersion": version,
        "createdAt": now.isoformat(),
        "trainSeasons": list(TRAIN_SEASONS),
        "holdoutSeason": HOLDOUT_SEASON,
        "sources": resolve_sources(SOURCE_SEASONS),
        "promotionEligible": gate["promote"],
        "activeByDefault": False,
        "gate": gate,
        "metrics": metrics,
        "baselineMetrics": base_metrics,
        "stats": artifacts,
        "note": "Silent challenger artifact. It does not replace the production model unless promotionEligible is true and a human promotes it.",
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    candidate_path = out_dir / f"candidate-{version}.json"
    candidate_path.write_text(json.dumps(artifact, indent=2) + "\n", encoding="utf-8")
    (out_dir / "latest-evaluation.json").write_text(json.dumps({**artifact, "stats": {}}, indent=2) + "\n", encoding="utf-8")
    return {**artifact, "artifactPath": str(candidate_path)}


def promote_model(registry_path: Path, candidate: dict[str, Any], artifact_path: Path) -> dict[str, Any]:
    if not candidate.get("promotionEligible"):
        raise ValueError("candidate did not pass the holdout promotion gate")
    registry = json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else {"schemaVersion": 1, "active": None, "history": []}
    if registry.get("active"):
        registry.setdefault("history", []).append(registry["active"])
    registry["active"] = {
        "name": "nba-props-ml",
        "version": candidate["modelVersion"],
        "artifact": str(artifact_path),
        "activatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    registry_path.write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")
    return registry


def rollback_model(registry_path: Path, version: str | None = None) -> dict[str, Any]:
    registry = json.loads(registry_path.read_text(encoding="utf-8"))
    history = registry.get("history", [])
    if not history:
        raise ValueError("no previous model version is available to roll back to")
    if version is None:
        previous = history.pop()
        registry["history"] = history
        registry["active"] = previous
    else:
        match = next((h for h in history if h.get("version") == version), None)
        if match is None:
            raise ValueError(f"version {version} is not in the rollback history")
        registry["history"] = [h for h in history if h is not match]
        registry["active"] = match
    registry_path.write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")
    return registry


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", default="artifacts/nba-props", help="where candidate JSON artifacts are written")
    args = parser.parse_args()
    result = run_training(Path(args.out_dir))
    print(json.dumps({
        "artifact": result["artifactPath"],
        "modelVersion": result["modelVersion"],
        "holdoutSeason": result["holdoutSeason"],
        "promotionEligible": result["promotionEligible"],
        "gate": result["gate"],
        "metrics": result["metrics"],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
