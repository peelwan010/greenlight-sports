import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from train_nba_props import (
    add_features,
    evaluate_gate,
    feature_columns,
    fit_ridge,
    predict_ridge,
    promote_model,
    rollback_model,
)


def sample_logs() -> pd.DataFrame:
    rows = []
    for day in range(1, 6):
        rows.append({
            "Date": pd.Timestamp(f"2026-01-0{day}"),
            "Player": "Test Player", "ID": 1, "Team": "TST", "Opp": "OPP",
            "Season": "2026-27", "Points": 20 + day, "Rebounds": 5 + day,
            "Assists": 4 + day, "3PM": 2 + day % 2, "Minutes": 30,
        })
    return pd.DataFrame(rows)


class FeatureTests(unittest.TestCase):
    def test_features_do_not_use_current_game_result(self):
        a = sample_logs()
        b = a.copy()
        b.loc[b.index[-1], "Points"] = 99
        fa = add_features(a)
        fb = add_features(b)
        cols = feature_columns("pts")
        self.assertAlmostEqual(float(fa[cols].iloc[-1]["pts_roll5"]), float(fb[cols].iloc[-1]["pts_roll5"]))
        self.assertAlmostEqual(float(fa[cols].iloc[-1]["pts_season"]), float(fb[cols].iloc[-1]["pts_season"]))

    def test_ridge_prediction_is_finite(self):
        X = np.array([[1.0, 2.0], [2.0, 3.0], [3.0, 5.0], [4.0, 4.0]])
        y = np.array([2.0, 3.0, 5.0, 4.0])
        model = fit_ridge(X, y, alpha=2.0)
        pred = predict_ridge(model, X)
        self.assertTrue(np.all(np.isfinite(pred)))


class GateTests(unittest.TestCase):
    def metrics(self, mae=0.02, brier=0.01):
        return {
            stat: {
                "n_holdout": 1000, "maeImprovement": mae, "brierImprovement": brier,
            }
            for stat in ("pts", "reb", "ast", "tpm")
        }

    def test_promotes_only_clear_holdout_win(self):
        self.assertTrue(evaluate_gate(self.metrics())["promote"])

    def test_rejects_weak_or_inconsistent_win(self):
        self.assertFalse(evaluate_gate(self.metrics(mae=0.0, brier=0.0))["promote"])
        bad = self.metrics()
        bad["pts"]["brierImprovement"] = -0.01
        self.assertFalse(evaluate_gate(bad)["promote"])


class RegistryTests(unittest.TestCase):
    def test_promote_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            registry_path = root / "registry.json"
            artifact = root / "candidate.json"
            candidate = {"modelVersion": "nba-props-test", "promotionEligible": True}
            artifact.write_text(json.dumps(candidate), encoding="utf-8")
            registry_path.write_text(json.dumps({
                "schemaVersion": 1,
                "active": {"name": "statistical-baseline", "version": "statistical-v1"},
                "history": [],
            }), encoding="utf-8")
            promote_model(registry_path, candidate, artifact)
            after = json.loads(registry_path.read_text(encoding="utf-8"))
            self.assertEqual(after["active"]["version"], "nba-props-test")
            rollback_model(registry_path)
            rolled = json.loads(registry_path.read_text(encoding="utf-8"))
            self.assertEqual(rolled["active"]["version"], "statistical-v1")

    def test_cannot_promote_without_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            registry_path = Path(tmp) / "registry.json"
            with self.assertRaises(ValueError):
                promote_model(registry_path, {"modelVersion": "x", "promotionEligible": False}, Path("x.json"))


if __name__ == "__main__":
    unittest.main()
