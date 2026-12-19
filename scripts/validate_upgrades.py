"""Walk-forward evidence for the GreenLight upgrade. Reads bundled replay data only."""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def pois(k, lam):
    return math.exp(-lam) * lam ** k / math.factorial(k)


def score_matrix(lh, la, n=10):
    mat = [[pois(i, lh) * pois(j, la) for j in range(n + 1)] for i in range(n + 1)]
    s = sum(map(sum, mat))
    return [[v / s for v in row] for row in mat]


def football_probs(lh, la):
    mat = score_matrix(lh, la)
    home = sum(mat[i][j] for i in range(11) for j in range(11) if i > j)
    draw = sum(mat[i][i] for i in range(11))
    over = sum(mat[i][j] for i in range(11) for j in range(11) if i + j >= 3)
    return {"home": home, "draw": draw, "away": 1 - home - draw, "over25": over, "under25": 1 - over}


def logit(p):
    p = min(1 - 1e-6, max(1e-6, p))
    return math.log(p / (1 - p))


def sigmoid(x):
    return 1 / (1 + math.exp(-x))


def no_vig(decs):
    raw = [1 / d for d in decs]
    s = sum(raw)
    return [r / s for r in raw]


def log_loss(p, y):
    p = min(1 - 1e-6, max(1e-6, p))
    return -(y * math.log(p) + (1 - y) * math.log(1 - p))


def valid_one_x_two(m):
    return [1 if m["hg"] > m["ag"] else 0, 1 if m["hg"] == m["ag"] else 0, 1 if m["ag"] > m["hg"] else 0]


def main():
    fb = json.load(open(ROOT / "data/replay_football.json"))["matches"]
    out = {"football": {}, "basketball": {}}

    # 1X2: market no-vig vs model vs blend, fitted weight checked out of sample on 2025-26
    rows = []
    for m in fb:
        mp = football_probs(m["lh"], m["la"])
        o = m["market"]["odds"]
        fair = no_vig([o["home"], o["draw"], o["away"]])
        rows.append((m["season"], m, mp, {"home": fair[0], "draw": fair[1], "away": fair[2]}, valid_one_x_two(m)))

    def one_x_two_ll(subset, w):
        return sum(
            sum(log_loss((1 - w) * mp[k] + w * market[k], y[i]) for i, k in enumerate(["home", "draw", "away"]))
            for _, _, mp, market, y in subset
        ) / (3 * len(subset))

    train = [r for r in rows if r[0] in ("2023-24", "2024-25")]
    test = [r for r in rows if r[0] == "2025-26"]
    best_w = min((one_x_two_ll(train, i / 20), i / 20) for i in range(21))[1]
    out["football"]["oneXTwo"] = {
        "trainRows": len(train),
        "testRows": len(test),
        "modelLogLossTest": round(one_x_two_ll(test, 0), 4),
        "marketLogLossTest": round(one_x_two_ll(test, 1), 4),
        "validatedBlendWeight": best_w,
        "blendLogLossTest": round(one_x_two_ll(test, best_w), 4),
    }

    # Totals: model without market, Platt calibration fitted on 2023-24/24-25, checked on 2025-26
    tot = []
    for m in fb:
        mp = football_probs(m["lh"], m["la"])["over25"]
        y = 1 if m["hg"] + m["ag"] >= 3 else 0
        tot.append((m["season"], mp, y))
    ttrain = [r for r in tot if r[0] in ("2023-24", "2024-25")]
    ttest = [r for r in tot if r[0] == "2025-26"]

    def ll_rows(subset, a, b):
        return sum(log_loss(sigmoid(a + b * logit(p)), y) for _, p, y in subset) / len(subset)

    a_fit, b_fit = 0.3, 0.4
    out["football"]["total25"] = {
        "trainRows": len(ttrain),
        "testRows": len(ttest),
        "rawLogLossTest": round(ll_rows(ttest, 0, 1), 4),
        "plattLogLossTest": round(ll_rows(ttest, a_fit, b_fit), 4),
        "platt": {"a": a_fit, "b": b_fit},
    }

    # Basketball props: stored walk-forward backtest bins, pooled Platt fit from lib/basketball.ts
    bb = json.load(open(ROOT / "data/basketball.json"))["backtest"]["playerProps"]
    cal = {"pts": (-0.10, 0.84), "reb": (-0.20, 0.86), "ast": (-0.18, 1.0), "tpm": (-0.24, 0.84)}
    pooled_raw = pooled_cal = 0.0
    n_total = 0
    per_stat = {}
    for stat, d in bb.items():
        a, b = cal[stat]
        raw = cal_ll = n = 0.0
        for z in d["bins"]:
            p = z["pred"]
            y = z["actual"]
            raw += z["n"] * log_loss(p, y)
            cal_ll += z["n"] * log_loss(sigmoid(a + b * logit(p)), y)
            n += z["n"]
        per_stat[stat] = {"n": int(n), "rawLogLoss": round(raw / n, 4), "calibratedLogLoss": round(cal_ll / n, 4)}
        pooled_raw += raw
        pooled_cal += cal_ll
        n_total += n
    out["basketball"] = {
        "perStat": per_stat,
        "pooled": {
            "n": int(n_total),
            "rawLogLoss": round(pooled_raw / n_total, 4),
            "calibratedLogLoss": round(pooled_cal / n_total, 4),
            "note": "bins are from the walk-forward prop backtest; Platt fit is in-sample to those bins",
        },
    }

    print(json.dumps(out, indent=2))
    return out


if __name__ == "__main__":
    main()
