#!/usr/bin/env python3
"""Build a historical in-play validation snapshot set from ESPN completed games.

Reconstructs live states from play-by-play (NBA) and goal events (football), with
closing DraftKings spread/total as the pre-match prior. Live team-stat snapshots are
not available historically, so the validation exercises the score/clock-driven core.
"""
import datetime as dt
import json
import re
import time
import urllib.request

ESPN = "https://site.api.espn.com/apis/site/v2/sports"
TODAY = dt.date(2026, 12, 19)


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "GreenLightValidation/1.0"})
    for _ in range(2):
        try:
            with urllib.request.urlopen(req, timeout=12) as r:
                return json.loads(r.read().decode())
        except Exception:
            time.sleep(0.4)
    return None


def dates(n=5):
    return [(TODAY - dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(1, n + 1)]


def parse_clock_min(display):
    m = re.search(r"(\d+)(?::(\d+))?(?:\+(\d+))?", str(display or ""))
    if not m:
        return 0.0
    mins = float(m.group(1))
    if m.group(2):
        mins += float(m.group(2)) / 60.0
    if m.group(3):
        mins += float(m.group(3))
    return mins


def basketball_snapshots():
    snapshots = []
    games = 0
    seen = set()
    for d in dates(10):
        sb = get(f"{ESPN}/basketball/nba/scoreboard?dates={d}")
        if not sb:
            continue
        for ev in sb.get("events", []):
            if ev.get("status", {}).get("type", {}).get("state") != "post":
                continue
            if games >= 20:
                break
            eid = ev["id"]
            if eid in seen:
                continue
            seen.add(eid)
            summary = get(f"{ESPN}/basketball/nba/summary?event={eid}")
            if not summary:
                continue
            pc = (summary.get("pickcenter") or [{}])[0]
            spread = pc.get("spread")
            total = pc.get("overUnder")
            if spread is None or total is None:
                continue
            comp = summary.get("header", {}).get("competitions", [{}])[0]
            comps = comp.get("competitors", [])
            home = next((c for c in comps if c.get("homeAway") == "home"), None)
            away = next((c for c in comps if c.get("homeAway") == "away"), None)
            if not home or not away:
                continue
            final_home = int(home.get("score", 0))
            final_away = int(away.get("score", 0))
            if final_home == final_away:
                continue
            pred_margin = -float(spread)  # spread is home line: +3.5 means home underdog
            pred_home = float(total) / 2 + pred_margin / 2
            pred_away = float(total) / 2 - pred_margin / 2
            plays = summary.get("plays") or []
            game_states = []
            for p in plays:
                if not p.get("scoringPlay"):
                    continue
                period = int((p.get("period") or {}).get("number") or 1)
                clock = (p.get("clock") or {}).get("displayValue", "")
                hs = int(p.get("homeScore") or 0)
                aw = int(p.get("awayScore") or 0)
                if period <= 4:
                    left = parse_clock_min(clock)
                    elapsed = (period - 1) * 12 + (12 - min(max(left, 0), 12))
                else:
                    left = parse_clock_min(clock)
                    elapsed = 48 + (period - 5) * 5 + (5 - min(max(left, 0), 5))
                if elapsed >= 47.0:
                    continue
                game_states.append({
                    "period": period,
                    "clockLeftMin": round(left, 3),
                    "homeScore": hs,
                    "awayScore": aw,
                    "predHome": round(pred_home, 2),
                    "predAway": round(pred_away, 2),
                    "sigmaMargin": 11.5,
                    "finalHome": final_home,
                    "finalAway": final_away,
                    "gameId": eid,
                })
            # Thin dense games to at most ~90 snapshots while keeping each period represented.
            if len(game_states) > 90:
                step = len(game_states) / 90
                game_states = [game_states[int(i * step)] for i in range(90)]
            if game_states:
                snapshots.extend(game_states)
                games += 1
        if games >= 20:
            break
    return snapshots, games


def football_snapshots(league_codes):
    snapshots = []
    games = 0
    for lg in league_codes:
        found = 0
        for d in dates(10):
            sb = get(f"{ESPN}/soccer/{lg}/scoreboard?dates={d}")
            if not sb:
                continue
            for ev in sb.get("events", []):
                if ev.get("status", {}).get("type", {}).get("state") != "post":
                    continue
                if games >= 24:
                    return snapshots, games
                if found >= 3:
                    break
                eid = ev["id"]
                summary = get(f"{ESPN}/soccer/{lg}/summary?event={eid}")
                if not summary:
                    continue
                pc = (summary.get("pickcenter") or [{}])[0]
                total = pc.get("overUnder")
                spread = pc.get("spread")
                if total is None or spread is None:
                    continue
                comp = summary.get("header", {}).get("competitions", [{}])[0]
                comps = comp.get("competitors", [])
                home = next((c for c in comps if c.get("homeAway") == "home"), None)
                away = next((c for c in comps if c.get("homeAway") == "away"), None)
                if not home or not away:
                    continue
                final_home = int(home.get("score", 0))
                final_away = int(away.get("score", 0))
                supremacy = -float(spread)
                lh = max(0.2, (float(total) + supremacy) / 2)
                la = max(0.2, (float(total) - supremacy) / 2)
                goals = []
                for ke in summary.get("keyEvents") or []:
                    t = str((ke.get("type") or {}).get("text") or "").lower()
                    text = str(ke.get("text") or "")
                    if "goal" not in t and "penalt" not in t:
                        continue
                    if "missed" in t or "saved" in t or "disallowed" in t:
                        continue
                    m = re.search(r"Goal!\s+.*?(\d+)\s*,\s*.*?(\d+)", text)
                    if not m:
                        continue
                    minute = parse_clock_min((ke.get("clock") or {}).get("displayValue") or "")
                    if minute <= 0:
                        m2 = re.search(r"(\d+)'", text)
                        minute = float(m2.group(1)) if m2 else 0
                    goals.append((minute, int(m.group(1)), int(m.group(2))))
                goals.sort(key=lambda x: x[0])
                for minute in [10, 20, 30, 40, 50, 60, 70, 80, 86]:
                    hs, aw = 0, 0
                    for gm, gh, ga in goals:
                        if gm <= minute:
                            hs, aw = gh, ga
                    if minute >= 88:
                        continue
                    snapshots.append({
                        "league": lg,
                        "minute": minute,
                        "homeScore": hs,
                        "awayScore": aw,
                        "lh": round(lh, 3),
                        "la": round(la, 3),
                        "finalHome": final_home,
                        "finalAway": final_away,
                        "gameId": eid,
                    })
                games += 1
                found += 1
        if games >= 24:
            break
    return snapshots, games


def main():
    football_data = json.load(open("data/football.json"))
    leagues = [lg.get("espn") for lg in football_data.get("leagues", []) if lg.get("espn")]
    bb_snaps, bb_games = basketball_snapshots()
    fb_snaps, fb_games = football_snapshots(leagues[:8])
    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "source": "ESPN completed-game summaries; closing DraftKings lines as pre-match priors; live states reconstructed from scoring plays/goals (no historical team-stat snapshots)",
        "basketball": {"games": bb_games, "snapshots": bb_snaps},
        "football": {"games": fb_games, "snapshots": fb_snaps},
    }
    with open("data/live_validation.json", "w") as f:
        json.dump(out, f)
    print(json.dumps({"basketball": {"games": bb_games, "snapshots": len(bb_snaps)}, "football": {"games": fb_games, "snapshots": len(fb_snaps)}}))


if __name__ == "__main__":
    main()
