import hashlib
import json
import math
import os
import re
import time
import unicodedata
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
CACHE = Path(__file__).resolve().parent / ".cache"
DATA = ROOT / "data"
CACHE.mkdir(parents=True, exist_ok=True)
DATA.mkdir(parents=True, exist_ok=True)

UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
SESSION = requests.Session()
SESSION.headers.update(UA)


def _cache_path(key: str) -> Path:
    safe = re.sub(r"[^a-zA-Z0-9_.-]", "_", key)[:180]
    digest = hashlib.md5(key.encode()).hexdigest()[:8]
    return CACHE / f"{safe}-{digest}"


def fetch_text(url: str, cache_key: str | None = None, timeout: int = 40, retries: int = 3, max_age_hours: float = 24) -> str:
    path = _cache_path(cache_key or url)
    if path.exists():
        age = time.time() - path.stat().st_mtime
        if age < max_age_hours * 3600:
            return path.read_text(encoding="utf-8", errors="replace")
    last_err = None
    for attempt in range(retries):
        try:
            r = SESSION.get(url, timeout=timeout)
            if r.status_code == 200:
                text = r.content.decode("utf-8-sig", errors="replace")
                path.write_text(text, encoding="utf-8")
                return text
            last_err = f"HTTP {r.status_code}"
        except Exception as e:  # noqa: BLE001
            last_err = str(e)
        time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"fetch failed {url}: {last_err}")


def fetch_json(url: str, cache_key: str | None = None, **kw):
    return json.loads(fetch_text(url, cache_key=cache_key, **kw))


def write_json(name: str, obj) -> None:
    path = DATA / name
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    path.write_text(raw, encoding="utf-8")
    print(f"wrote {name}: {len(raw)/1024:.0f} KB")


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    return " ".join(s.split())


def safe_div(a, b, default=0.0):
    return a / b if b else default


def sigmoid(x: float) -> float:
    if x >= 0:
        return 1 / (1 + math.exp(-x))
    e = math.exp(x)
    return e / (1 + e)


def phi(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def r(x: float, nd: int = 4) -> float:
    return round(float(x), nd)
