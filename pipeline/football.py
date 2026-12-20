import datetime as dt
import math
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher

import numpy as np
import pandas as pd

from common import fetch_json, fetch_text, norm, r, write_json

LEAGUES = [
    {"espn": "eng.1", "of": "en.1", "name": "Premier League", "short": "EPL", "country": "England"},
    {"espn": "esp.1", "of": "es.1", "name": "La Liga", "short": "LaLiga", "country": "Spain"},
    {"espn": "ita.1", "of": "it.1", "name": "Serie A", "short": "Serie A", "country": "Italy"},
    {"espn": "ger.1", "of": "de.1", "name": "Bundesliga", "short": "Bundesliga", "country": "Germany"},
    {"espn": "fra.1", "of": "fr.1", "name": "Ligue 1", "short": "Ligue 1", "country": "France"},
    {"espn": "ned.1", "of": "nl.1", "name": "Eredivisie", "short": "Eredivisie", "country": "Netherlands"},
    {"espn": "por.1", "of": "pt.1", "name": "Primeira Liga", "short": "Liga Portugal", "country": "Portugal"},
    {"espn": "eng.2", "of": "en.2", "name": "Championship", "short": "Championship", "country": "England"},
]

HIST_SEASONS = ["2023-24", "2024-25", "2025-26"]
CUR_SEASON = "2026-27"
ELO_HOME = 55.0
HALF_LIFE_DAYS = 230.0

STOP = set("fc afc cf sc ac as ss ssc ca ud rcd rc cd sv vfl vfb tsg spvgg fsv bv ev club de football calcio".split())
GENERIC = {"united", "city", "real", "sporting", "racing", "olympique", "stade", "club"}

OVERRIDES = {
    ("ita.1", "FC Internazionale Milano"): "Internazionale",
    ("ger.1", "1. FC Köln"): "FC Cologne",
    ("esp.1", "RCD Espanyol de Barcelona"): "Espanyol",
    ("por.1", "Sporting Clube de Portugal"): "Sporting CP",
}


def team_norm(s: str) -> str:
    s = norm(s)
    toks = []
    for t in s.split():
        if t in STOP:
            continue
        if t.isdigit() and len(t) in (2, 4):
            continue
        toks.append(t)
    return " ".join(toks)


def match_espn(league: str, of_name: str, espn_names: list[str]) -> str | None:
    if (league, of_name) in OVERRIDES:
        return OVERRIDES[(league, of_name)]
    no = team_norm(of_name)
    best, bs = None, 0.0
    for e in espn_names:
        ne = team_norm(e)
        score = SequenceMatcher(None, no, ne).ratio()
        if no == ne:
            score = 1.0
        elif no and (no in ne or ne in no):
            score = max(score, 0.9)
        else:
            shared = (set(no.split()) & set(ne.split())) - GENERIC
            if shared:
                score = max(score, 0.82)
        if score > bs:
            best, bs = e, score
    return best if bs >= 0.72 else None


def fetch_openfootball(season: str, of_code: str, allow_stale: bool = False):
    url = f"https://raw.githubusercontent.com/openfootball/football.json/master/{season}/{of_code}.json"
    # Past seasons are immutable, so an expired cache is a safe fallback for them.
    return fetch_json(url, cache_key=f"of_{season}_{of_code}.json", max_age_hours=24 * 7, allow_stale=allow_stale)


def fetch_espn_teams(espn_code: str):
    url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{espn_code}/teams"
    d = fetch_json(url, cache_key=f"espn_teams_{espn_code}.json", max_age_hours=24)
    return [t["team"] for t in d["sports"][0]["leagues"][0]["teams"]]


def fetch_espn_day(espn_code: str, day: str):
    url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{espn_code}/scoreboard?dates={day.replace('-', '')}"
    try:
        return fetch_json(url, cache_key=f"espn_sb_{espn_code}_{day}.json", max_age_hours=24 * 5, timeout=25)
    except Exception:
        return {"events": []}


def elo_update(ra: float, rb: float, score_a: float, k: float = 20.0):
    exp = 1 / (1 + 10 ** ((rb - ra) / 400))
    return ra + k * (score_a - exp), rb + k * (1 - score_a)


# ---------------- market outcome helpers ----------------
def outcomes(m: dict) -> dict:
    hg, ag = int(m["hg"]), int(m["ag"])
    hthg, htag = m.get("hthg"), m.get("htag")
    fav_home = m["fav_home"]
    res = {
        "home": 1 if hg > ag else 0,
        "draw": 1 if hg == ag else 0,
        "away": 1 if ag > hg else 0,
        "fav_win": 1 if ((hg > ag) if fav_home else (ag > hg)) else 0,
        "fav_dc": 1 if ((hg >= ag) if fav_home else (ag >= hg)) else 0,
        "over05": 1 if hg + ag >= 1 else 0,
        "over15": 1 if hg + ag >= 2 else 0,
        "over25": 1 if hg + ag >= 3 else 0,
        "over35": 1 if hg + ag >= 4 else 0,
        "under25": 1 if hg + ag <= 2 else 0,
        "under35": 1 if hg + ag <= 3 else 0,
        "btts": 1 if (hg > 0 and ag > 0) else 0,
        "odd": 1 if (hg + ag) % 2 == 1 else 0,
        "home_cs": 1 if ag == 0 else 0,
        "away_cs": 1 if hg == 0 else 0,
        "home_over05": 1 if hg >= 1 else 0,
        "home_over15": 1 if hg >= 2 else 0,
        "home_over25": 1 if hg >= 3 else 0,
        "away_over05": 1 if ag >= 1 else 0,
        "away_over15": 1 if ag >= 2 else 0,
        "away_over25": 1 if ag >= 3 else 0,
        "home_win_to_nil": 1 if (hg > ag and ag == 0) else 0,
        "away_win_to_nil": 1 if (ag > hg and hg == 0) else 0,
        "home_by2": 1 if hg - ag >= 2 else 0,
        "away_by2": 1 if ag - hg >= 2 else 0,
    }
    if hthg is not None and htag is not None:
        res.update({
            "ht_home": 1 if hthg > htag else 0,
            "ht_draw": 1 if hthg == htag else 0,
            "ht_away": 1 if htag > hthg else 0,
            "ht_over05": 1 if hthg + htag >= 1 else 0,
            "ht_over15": 1 if hthg + htag >= 2 else 0,
        })
    return res


def poisson_glm(matches: list[dict], weights: np.ndarray, reg: float = 3.0):
    """Ridge-regularised Poisson regression (Newton/IRLS) for attack/defence ratings."""
    teams = sorted({m["home"] for m in matches} | {m["away"] for m in matches})
    idx = {t: i for i, t in enumerate(teams)}
    n = len(teams)
    m = len(matches)
    p = 2 + 2 * n
    Xh = np.zeros((m, p)); Xa = np.zeros((m, p))
    Xh[:, 0] = 1.0; Xa[:, 0] = 1.0
    Xh[:, 1] = 1.0
    for k, mt in enumerate(matches):
        h, a = idx[mt["home"]], idx[mt["away"]]
        Xh[k, 2 + h] = 1.0
        Xh[k, 2 + n + a] = 1.0
        Xa[k, 2 + a] = 1.0
        Xa[k, 2 + n + h] = 1.0
    X = np.vstack([Xh, Xa])
    y = np.concatenate([np.array([mt["hg"] for mt in matches], float), np.array([mt["ag"] for mt in matches], float)])
    w = np.concatenate([weights, weights])
    pen = np.zeros(p); pen[2:] = reg
    beta = np.zeros(p)
    beta[0] = math.log(max(0.1, float(y.mean())))
    beta[1] = 0.2
    for _ in range(40):
        eta = np.clip(X @ beta, -4.0, 3.0)
        lam = np.exp(eta)
        grad = X.T @ (w * (y - lam)) - pen * beta
        H = (X * (w * lam)[:, None]).T @ X + np.diag(pen + 1e-6)
        step = np.linalg.solve(H, grad)
        beta += step
        if float(np.max(np.abs(step))) < 1e-8:
            break
    mu = float(beta[0]); home_adv = float(beta[1])
    att = beta[2:2 + n].copy(); dfn = beta[2 + n:].copy()
    att -= att.mean(); dfn -= dfn.mean()
    return teams, att, dfn, mu, home_adv


def fit_poisson(matches: list[dict], ref_date: dt.date, reg: float = 3.0):
    teams = sorted({m["home"] for m in matches} | {m["away"] for m in matches})
    idx = {t: i for i, t in enumerate(teams)}
    n = len(teams)
    hi = np.array([idx[m["home"]] for m in matches], dtype=int)
    ai = np.array([idx[m["away"]] for m in matches], dtype=int)
    hg = np.array([m["hg"] for m in matches], dtype=float)
    ag = np.array([m["ag"] for m in matches], dtype=float)
    ref_ts = pd.Timestamp(ref_date)
    age = np.array([(ref_ts - pd.Timestamp(m["date"])).days for m in matches], dtype=float)
    w = np.exp(-math.log(2) * np.clip(age, 0, None) / HALF_LIFE_DAYS)
    w *= np.where(age <= 150, 1.25, 1.0)

    teams, att, dfn, mu, home_adv = poisson_glm(matches, w, reg=reg)

    # Dixon-Coles rho by weighted grid search on low scores
    lh = np.exp(mu + home_adv + att[hi] + dfn[ai])
    la = np.exp(mu + att[ai] + dfn[hi])
    best_rho, best_ll = 0.0, -1e18
    low = (hg <= 1) & (ag <= 1)
    for rho in np.linspace(-0.18, 0.18, 37):
        tau = np.ones(len(matches))
        m00 = low & (hg == 0) & (ag == 0)
        m01 = low & (hg == 0) & (ag == 1)
        m10 = low & (hg == 1) & (ag == 0)
        m11 = low & (hg == 1) & (ag == 1)
        tau[m00] = 1 - lh[m00] * la[m00] * rho
        tau[m01] = 1 + lh[m01] * rho
        tau[m10] = 1 + la[m10] * rho
        tau[m11] = 1 - rho
        if np.any(tau <= 0):
            continue
        ll = float(np.sum(w[low] * np.log(tau[low])))
        if ll > best_ll:
            best_ll, best_rho = ll, float(rho)

    return {
        "teams": teams,
        "att": {t: float(att[idx[t]]) for t in teams},
        "def": {t: float(dfn[idx[t]]) for t in teams},
        "mu": float(mu),
        "homeAdv": float(home_adv),
        "rho": best_rho,
    }


def score_matrix(lh: float, la: float, rho: float, max_goals: int = 9) -> np.ndarray:
    k = np.arange(max_goals + 1)
    ph = np.exp(-lh) * lh ** k / np.array([math.factorial(i) for i in k])
    pa = np.exp(-la) * la ** k / np.array([math.factorial(i) for i in k])
    mat = np.outer(ph, pa)
    mat[0, 0] *= max(0.0, 1 - lh * la * rho)
    mat[0, 1] *= max(0.0, 1 + lh * rho)
    mat[1, 0] *= max(0.0, 1 + la * rho)
    mat[1, 1] *= max(0.0, 1 - rho)
    return mat / mat.sum()


def probs_from_matrix(mat: np.ndarray):
    n = mat.shape[0]
    hg = np.arange(n)[:, None]
    ag = np.arange(n)[None, :]
    tot = hg + ag
    return {
        "home": float(mat[hg > ag].sum()),
        "draw": float(mat[hg == ag].sum()),
        "away": float(mat[hg < ag].sum()),
        "over15": float(mat[tot >= 2].sum()),
        "over25": float(mat[tot >= 3].sum()),
        "over35": float(mat[tot >= 4].sum()),
        "btts": float(mat[(hg > 0) & (ag > 0)].sum()),
    }


def _fetch_day_task(espn_code: str, day: str):
    return day, fetch_espn_day(espn_code, day)


def fetch_current_season(league: dict, espn_by_name: dict[str, str], team_meta: dict, today: dt.date):
    start = dt.date(today.year if today.month >= 7 else today.year - 1, 8, 1)
    end = today - dt.timedelta(days=1)
    days = [(start + dt.timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]
    rows = []
    with ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(_fetch_day_task, league["espn"], d) for d in days]
        for fut in as_completed(futs):
            day, data = fut.result()
            for ev in data.get("events", []):
                comp = ev.get("competitions", [{}])[0]
                status = comp.get("status", ev.get("status", {}))
                st = status.get("type", {})
                if not (st.get("completed") or st.get("state") == "post"):
                    continue
                cs = comp.get("competitors", [])
                home = next((c for c in cs if c.get("homeAway") == "home"), None)
                away = next((c for c in cs if c.get("homeAway") == "away"), None)
                if not home or not away:
                    continue
                try:
                    hg, ag = int(home["score"]), int(away["score"])
                except Exception:
                    continue
                hname, aname = home["team"]["displayName"], away["team"]["displayName"]
                hkey = espn_by_name.get(hname) or team_norm(hname)
                akey = espn_by_name.get(aname) or team_norm(aname)
                if hkey not in team_meta:
                    team_meta[hkey] = {
                        "id": home["team"].get("id"), "name": hname, "short": home["team"].get("shortDisplayName", hname),
                        "abbr": home["team"].get("abbreviation", ""), "logo": home["team"].get("logo", ""), "league": league["espn"],
                    }
                if akey not in team_meta:
                    team_meta[akey] = {
                        "id": away["team"].get("id"), "name": aname, "short": away["team"].get("shortDisplayName", aname),
                        "abbr": away["team"].get("abbreviation", ""), "logo": away["team"].get("logo", ""), "league": league["espn"],
                    }
                rows.append({
                    "date": pd.Timestamp(ev.get("date", day)[:10]),
                    "league": league["espn"], "season": CUR_SEASON,
                    "home": hkey, "away": akey, "hg": hg, "ag": ag, "hthg": None, "htag": None,
                    "source": "espn",
                })
    return rows


def build_football():
    today = dt.date.today()
    ref_date = today - dt.timedelta(days=1)
    all_matches: list[dict] = []
    team_meta: dict[str, dict] = {}
    league_meta: dict[str, dict] = {}
    espn_name_maps: dict[str, dict] = {}
    hist_by_league: dict[str, list[dict]] = {}
    cur_by_league: dict[str, list[dict]] = {}

    for lg in LEAGUES:
        code = lg["espn"]
        try:
            espn_teams = fetch_espn_teams(code)
        except Exception as e:  # noqa: BLE001
            print(f"warning: skipping league {code}: team list unavailable ({e})", flush=True)
            continue
        espn_names = [t["displayName"] for t in espn_teams]
        cur_of = fetch_openfootball(CUR_SEASON, lg["of"])
        of_cur_names = sorted({m["team1"] for m in cur_of["matches"]} | {m["team2"] for m in cur_of["matches"]})
        name_map: dict[str, str] = {}
        espn_by_name: dict[str, str] = {}
        for ename in espn_names:
            key = team_norm(ename)
            espn_by_name[ename] = key
            t = next(t for t in espn_teams if t["displayName"] == ename)
            team_meta[key] = {
                "id": t.get("id"), "name": ename, "short": t.get("shortDisplayName", ename),
                "abbr": t.get("abbreviation", ""), "logo": t.get("logo", ""), "league": code,
            }
        for oname in of_cur_names:
            matched = match_espn(code, oname, espn_names)
            if matched:
                name_map[oname] = espn_by_name[matched]
                # store alias for runtime (ESPN full name -> key handled separately)
        espn_name_maps[code] = {
            "espnToKey": espn_by_name,
            "openToKey": name_map,
        }

        def resolve(league_code: str, nm: str) -> str:
            if nm in name_map:
                return name_map[nm]
            return "h:" + team_norm(nm)

        # historical openfootball
        hl = []
        for season in HIST_SEASONS:
            data = fetch_openfootball(season, lg["of"], allow_stale=True)
            for m in data["matches"]:
                sc = m.get("score")
                if isinstance(sc, dict):
                    ft = sc.get("ft")
                    ht = sc.get("ht") or [None, None]
                elif isinstance(sc, list):
                    ft = sc
                    ht = [None, None]
                else:
                    continue
                if not ft or len(ft) != 2:
                    continue
                hl.append({
                    "date": pd.Timestamp(m["date"]), "league": code, "season": season,
                    "home": resolve(code, m["team1"]), "away": resolve(code, m["team2"]),
                    "hg": int(ft[0]), "ag": int(ft[1]),
                    "hthg": (int(ht[0]) if ht and ht[0] is not None else None),
                    "htag": (int(ht[1]) if ht and ht[1] is not None else None),
                    "source": "openfootball",
                })
        hist_by_league[code] = hl
        all_matches.extend(hl)

        # current season via ESPN
        cl = fetch_current_season(lg, espn_by_name, team_meta, today)
        cur_by_league[code] = cl
        all_matches.extend(cl)

        league_meta[code] = {
            "espn": code, "name": lg["name"], "short": lg["short"], "country": lg["country"],
            "avgGoals": round(float(np.mean([m["hg"] + m["ag"] for m in hl[-380:]])) if hl else 2.7, 2),
            "homeWinRate": round(float(np.mean([m["hg"] > m["ag"] for m in hl[-380:]])) if hl else 0.45, 3),
        }

    if len(league_meta) < 6:
        raise RuntimeError(f"only {len(league_meta)}/{len(LEAGUES)} leagues available; keeping previous football.json")

    # sort
    for m in all_matches:
        m["date"] = pd.Timestamp(m["date"])
    all_matches.sort(key=lambda m: (m["date"], m["league"]))

    # Elo + consistency profiles
    elo: dict[tuple[str, str], float] = {}
    profiles: dict[str, dict] = {}
    for lg in LEAGUES:
        code = lg["espn"]
        ms = sorted(hist_by_league[code] + cur_by_league[code], key=lambda m: m["date"])
        prof = {"all": {"n": 0, "totals": {}, "seasons": {}}, "buckets": {}}
        overall = prof["all"]
        for m in ms:
            rh = elo.get((code, m["home"]), 1500.0)
            ra = elo.get((code, m["away"]), 1500.0)
            diff = (rh + ELO_HOME) - ra
            m["fav_home"] = diff >= 0
            m["eloDiff"] = diff
            if m["season"] in HIST_SEASONS:
                ad = abs(diff)
                if ad < 50:
                    b = "even"
                else:
                    side = "home" if diff > 0 else "away"
                    tier = "50_150" if ad < 150 else ("150_300" if ad < 300 else "300p")
                    b = f"{side}_{tier}"
                oc = outcomes(m)
                bucket = prof["buckets"].setdefault(b, {"n": 0, "totals": {}, "seasons": {}})
                for holder in (overall, bucket):
                    holder["n"] += 1
                    s = holder["seasons"].setdefault(m["season"], {"n": 0, "counts": {}})
                    s["n"] += 1
                    for k, v in oc.items():
                        holder["totals"][k] = holder["totals"].get(k, 0) + v
                        s["counts"][k] = s["counts"].get(k, 0) + v
            # Elo update
            k = 20.0
            gd = abs(m["hg"] - m["ag"])
            mult = 1.0 if gd <= 1 else (1.5 if gd == 2 else (1.75 if gd == 3 else 2.0))
            sh = 1.0 if m["hg"] > m["ag"] else (0.5 if m["hg"] == m["ag"] else 0.0)
            exp_h = 1 / (1 + 10 ** ((ra - (rh + ELO_HOME)) / 400))
            nh = rh + k * mult * (sh - exp_h)
            na = ra + k * mult * ((1 - sh) - (1 - exp_h))
            elo[(code, m["home"])] = nh
            elo[(code, m["away"])] = na
        profiles[code] = prof

    # Fit Poisson per league + team summaries
    teams_out: dict[str, dict] = {}
    models_out: dict[str, dict] = {}
    for lg in LEAGUES:
        code = lg["espn"]
        ms_hist = hist_by_league[code]
        ms_cur = cur_by_league[code]
        ms_all = ms_hist + ms_cur
        fit = fit_poisson(ms_all, ref_date)
        models_out[code] = {"mu": fit["mu"], "homeAdv": fit["homeAdv"], "rho": fit["rho"]}

        recent_cur = sorted(ms_cur, key=lambda m: m["date"])
        for t, att in fit["att"].items():
            if t.startswith("h:"):
                continue  # only current-season teams need full cards
            tm = team_meta.get(t, {"name": t, "short": t, "abbr": t[:3].upper(), "logo": "", "league": code, "id": None})
            tg = [m for m in recent_cur if m["home"] == t or m["away"] == t]
            tg.sort(key=lambda m: m["date"])
            season_games = len(tg)
            wins = sum(1 for m in tg if (m["home"] == t and m["hg"] > m["ag"]) or (m["away"] == t and m["ag"] > m["hg"]))
            draws = sum(1 for m in tg if m["hg"] == m["ag"])
            gf = sum(m["hg"] if m["home"] == t else m["ag"] for m in tg)
            ga = sum(m["ag"] if m["home"] == t else m["hg"] for m in tg)

            last10 = tg[-10:]
            form = []
            for m in last10:
                is_home = m["home"] == t
                f, a = (m["hg"], m["ag"]) if is_home else (m["ag"], m["hg"])
                res = "W" if f > a else ("D" if f == a else "L")
                opp_key = m["away"] if is_home else m["home"]
                form.append({
                    "date": m["date"].strftime("%Y-%m-%d"), "opp": team_meta.get(opp_key, {}).get("short", opp_key.replace("h:", "")),
                    "home": is_home, "gf": f, "ga": a, "res": res,
                })
            # last 10 over/btts rates
            recent_all = sorted([m for m in ms_all if m["home"] == t or m["away"] == t], key=lambda m: m["date"])[-10:]
            rates = {
                "over25": round(float(np.mean([m["hg"] + m["ag"] >= 3 for m in recent_all])), 3) if recent_all else 0,
                "btts": round(float(np.mean([m["hg"] > 0 and m["ag"] > 0 for m in recent_all])), 3) if recent_all else 0,
                "scored2": round(float(np.mean([(m["hg"] if m["home"] == t else m["ag"]) >= 2 for m in recent_all])), 3) if recent_all else 0,
                "conceded2": round(float(np.mean([(m["ag"] if m["home"] == t else m["hg"]) >= 2 for m in recent_all])), 3) if recent_all else 0,
            }
            # last 5 meetings vs this team's upcoming opponents not needed; store recent matches with results
            recent = []
            for m in tg[-8:]:
                is_home = m["home"] == t
                opp_key = m["away"] if is_home else m["home"]
                recent.append({
                    "date": m["date"].strftime("%Y-%m-%d"), "opp": team_meta.get(opp_key, {}).get("short", opp_key.replace("h:", "")),
                    "home": is_home, "gf": m["hg"] if is_home else m["ag"], "ga": m["ag"] if is_home else m["hg"],
                })
            teams_out[f"{code}:{t}"] = {
                **tm,
                "key": t,
                "league": code,
                "elo": round(elo.get((code, t), 1500.0), 1),
                "att": round(att, 4),
                "def": round(fit["def"][t], 4),
                "season": {"gp": season_games, "w": wins, "d": draws, "l": season_games - wins - draws, "gf": gf, "ga": ga,
                           "ppg": round((3 * wins + draws) / season_games, 2) if season_games else 0},
                "form": form,
                "rates": rates,
                "recent": recent,
            }

    # ---------------- EPL odds backtest ----------------
    backtest = epl_backtest()

    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "ratingsThrough": ref_date.isoformat(),
        "leagues": list(league_meta.values()),
        "models": models_out,
        "teams": teams_out,
        "profiles": profiles,
        "espnMaps": espn_name_maps,
        "backtest": backtest,
    }
    write_json("football.json", out)
    return out


def _odds_alias() -> dict[str, str]:
    return {
        "Arsenal": "Arsenal FC", "Aston Villa": "Aston Villa FC", "Bournemouth": "AFC Bournemouth",
        "Brentford": "Brentford FC", "Brighton": "Brighton & Hove Albion FC", "Burnley": "Burnley FC",
        "Chelsea": "Chelsea FC", "Crystal Palace": "Crystal Palace FC", "Everton": "Everton FC",
        "Fulham": "Fulham FC", "Ipswich": "Ipswich Town FC", "Leeds": "Leeds United FC",
        "Leicester": "Leicester City FC", "Liverpool": "Liverpool FC", "Luton": "Luton Town FC",
        "Man City": "Manchester City FC", "Man United": "Manchester United FC",
        "Newcastle": "Newcastle United FC", "Nott'm Forest": "Nottingham Forest FC",
        "Sheffield United": "Sheffield United FC", "Southampton": "Southampton FC",
        "Sunderland": "Sunderland AFC", "Tottenham": "Tottenham Hotspur FC",
        "West Ham": "West Ham United FC", "Wolves": "Wolverhampton Wanderers FC",
        "Norwich": "Norwich City FC", "Watford": "Watford FC", "Birmingham": "Birmingham City FC",
    }


def epl_backtest():
    url = "https://raw.githubusercontent.com/AnishKhetani/premier-league-data/main/data/processed/results_with_odds.csv"
    try:
        text = fetch_text(url, cache_key="epl_results_with_odds.csv", timeout=60, max_age_hours=24 * 14)
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}
    import io
    odds = pd.read_csv(io.StringIO(text), low_memory=False)
    alias = _odds_alias()

    seasons_needed = ["2021-22", "2022-23"] + HIST_SEASONS
    of_matches: dict[str, list[dict]] = {}
    for s in seasons_needed:
        d = fetch_openfootball(s, "en.1", allow_stale=True)
        rows = []
        for m in d["matches"]:
            sc = m.get("score")
            ft = sc.get("ft") if isinstance(sc, dict) else (sc if isinstance(sc, list) else None)
            if not ft or len(ft) != 2:
                continue
            rows.append({"date": m["date"], "home": m["team1"], "away": m["team2"], "hg": int(ft[0]), "ag": int(ft[1])})
        of_matches[s] = rows

    def fit_season(train: list[dict], test: list[dict], reg=3.0):
        teams = sorted({m["home"] for m in train} | {m["away"] for m in train})
        idx = {t: i for i, t in enumerate(teams)}
        # newer season weighted more (half of the training window is the most recent season)
        w = np.array([1.0 if i < len(train) // 2 else 1.6 for i in range(len(train))])
        teams, att, dfn, mu, home_adv = poisson_glm(train, w, reg=reg)
        return teams, idx, att, dfn, mu, home_adv

    def predict(teams, idx, att, dfn, mu, home_adv, home, away):
        if home not in idx or away not in idx:
            return None
        lh = math.exp(mu + home_adv + att[idx[home]] + dfn[idx[away]])
        la = math.exp(mu + att[idx[away]] + dfn[idx[home]])
        mat = score_matrix(lh, la, 0.0)
        return probs_from_matrix(mat)

    results = []
    all_bets = []  # (edge picks)
    all_gl = []
    for test_season in HIST_SEASONS:
        train_seasons = seasons_needed[seasons_needed.index(test_season) - 2: seasons_needed.index(test_season)]
        train = [m for s in train_seasons for m in of_matches[s]]
        fit = fit_season(train, [])
        os_ = odds[odds["season"] == test_season].copy()
        brier_model, brier_mkt, ll_model, ll_mkt, n = 0.0, 0.0, 0.0, 0.0, 0
        brier_o25_model, brier_o25_mkt, n_o25 = 0.0, 0.0, 0
        for m in of_matches[test_season]:
            d = m["date"]
            cand = os_[os_["date"] == d]
            if len(cand) == 0:
                continue
            oh = alias.get(str(cand.iloc[0]["home_team"]), str(cand.iloc[0]["home_team"]) + " FC")
            # match team by alias/fuzzy
            row = None
            for _, rr in cand.iterrows():
                ah = alias.get(str(rr["home_team"]), str(rr["home_team"]) + " FC")
                aa = alias.get(str(rr["away_team"]), str(rr["away_team"]) + " FC")
                if team_norm(ah) == team_norm(m["home"]) and team_norm(aa) == team_norm(m["away"]):
                    row = rr
                    break
            if row is None:
                continue
            try:
                oh, od, oa = float(row["market_avg_1x2_home_close"]), float(row["market_avg_1x2_draw_close"]), float(row["market_avg_1x2_away_close"])
                oo, ou = float(row["market_avg_over25_close"]), float(row["market_avg_under25_close"])
            except Exception:
                continue
            if not all(np.isfinite([oh, od, oa, oo, ou])):
                continue
            p = predict(fit[0], fit[1], fit[2], fit[3], fit[4], fit[5], m["home"], m["away"])
            if p is None:
                continue
            mp = np.array([p["home"], p["draw"], p["away"]])
            imp = np.array([1 / oh, 1 / od, 1 / oa]); imp = imp / imp.sum()
            imp_o = np.array([1 / oo, 1 / ou]); imp_o = imp_o / imp_o.sum()
            y = np.array([1.0 if m["hg"] > m["ag"] else 0.0, 1.0 if m["hg"] == m["ag"] else 0.0, 1.0 if m["ag"] > m["hg"] else 0.0])
            yo = 1.0 if m["hg"] + m["ag"] >= 3 else 0.0
            brier_model += float(np.sum((mp - y) ** 2)); brier_mkt += float(np.sum((imp - y) ** 2))
            ll_model += -float(np.sum(y * np.log(np.clip(mp, 1e-9, 1)))); ll_mkt += -float(np.sum(y * np.log(np.clip(imp, 1e-9, 1))))
            brier_o25_model += (p["over25"] - yo) ** 2; brier_o25_mkt += (imp_o[0] - yo) ** 2
            n += 1; n_o25 += 1
            # value bets (1X2 + O/U 2.5)
            for i, (odds_val, label) in enumerate([(oh, "home"), (od, "draw"), (oa, "away")]):
                ev = mp[i] * odds_val - 1
                if ev > 0.05:
                    profit = odds_val - 1 if y[i] == 1 else -1
                    all_bets.append({"market": "1x2", "profit": profit, "won": int(y[i]), "ev": ev})
            ev_o = p["over25"] * oo - 1
            if ev_o > 0.05:
                all_bets.append({"market": "over25", "profit": (oo - 1) if yo == 1 else -1, "won": int(yo), "ev": ev_o})
            ev_u = (1 - p["over25"]) * ou - 1
            if ev_u > 0.05:
                all_bets.append({"market": "under25", "profit": (ou - 1) if yo == 0 else -1, "won": int(yo == 0), "ev": ev_u})
            # green light: favourite strongest model prob >= 60 and agrees with market favourite
            pick = int(np.argmax(mp)); mk_pick = int(np.argmax(imp))
            if mp[pick] >= 0.60 and pick == mk_pick:
                odds_pick = [oh, od, oa][pick]
                all_gl.append({"profit": (odds_pick - 1) if y[pick] == 1 else -1, "won": int(y[pick])})
        results.append({
            "season": test_season, "matches": n,
            "modelBrier": round(brier_model / max(n, 1), 4), "marketBrier": round(brier_mkt / max(n, 1), 4),
            "modelLogLoss": round(ll_model / max(n, 1), 4), "marketLogLoss": round(ll_mkt / max(n, 1), 4),
            "over25BrierModel": round(brier_o25_model / max(n_o25, 1), 4), "over25BrierMarket": round(brier_o25_mkt / max(n_o25, 1), 4),
        })

    def summarise(bets):
        if not bets:
            return {"bets": 0, "hitRate": None, "roi": None, "profit": 0}
        return {
            "bets": len(bets),
            "hitRate": round(sum(b["won"] for b in bets) / len(bets), 4),
            "roi": round(sum(b["profit"] for b in bets) / len(bets), 4),
            "profit": round(sum(b["profit"] for b in bets), 2),
        }

    total_n = sum(x["matches"] for x in results)
    return {
        "seasons": results,
        "overall": {
            "matches": total_n,
            "modelBrier": round(sum(x["modelBrier"] * x["matches"] for x in results) / max(total_n, 1), 4),
            "marketBrier": round(sum(x["marketBrier"] * x["matches"] for x in results) / max(total_n, 1), 4),
            "modelLogLoss": round(sum(x["modelLogLoss"] * x["matches"] for x in results) / max(total_n, 1), 4),
            "marketLogLoss": round(sum(x["marketLogLoss"] * x["matches"] for x in results) / max(total_n, 1), 4),
            "over25BrierModel": round(sum(x["over25BrierModel"] * x["matches"] for x in results) / max(total_n, 1), 4),
            "over25BrierMarket": round(sum(x["over25BrierMarket"] * x["matches"] for x in results) / max(total_n, 1), 4),
        },
        "valueBets": summarise(all_bets),
        "greenLight": summarise(all_gl),
        "valueByMarket": {
            mk: summarise([b for b in all_bets if b["market"] == mk]) for mk in ("1x2", "over25", "under25")
        },
    }
