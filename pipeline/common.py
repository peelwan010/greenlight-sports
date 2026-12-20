import hashlib
import json
import math
import os
import random
import re
import tempfile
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

# Transient failures worth retrying: rate limits and server-side errors.
RETRY_STATUSES = {408, 425, 429, 500, 502, 503, 504}


def _cache_path(key: str) -> Path:
    safe = re.sub(r"[^a-zA-Z0-9_.-]", "_", key)[:180]
    digest = hashlib.md5(key.encode()).hexdigest()[:8]
    return CACHE / f"{safe}-{digest}"


def _atomic_write(path: Path, text: str) -> None:
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def fetch_text(
    url: str,
    cache_key: str | None = None,
    timeout: int = 40,
    retries: int = 4,
    max_age_hours: float = 24,
    allow_stale: bool = False,
) -> str:
    path = _cache_path(cache_key or url)
    cached = path.read_text(encoding="utf-8", errors="replace") if path.exists() else None
    if cached is not None:
        age = time.time() - path.stat().st_mtime
        if age < max_age_hours * 3600:
            return cached
    last_err = None
    for attempt in range(retries):
        try:
            r = SESSION.get(url, timeout=timeout)
            if r.status_code == 200:
                text = r.content.decode("utf-8-sig", errors="replace")
                _atomic_write(path, text)
                return text
            last_err = f"HTTP {r.status_code}"
            if r.status_code not in RETRY_STATUSES:
                break
            retry_after = r.headers.get("Retry-After")
            if retry_after and retry_after.isdigit():
                time.sleep(min(int(retry_after), 30))
                continue
        except Exception as e:  # noqa: BLE001
            last_err = f"{type(e).__name__}: {e}"
        time.sleep(min(0.8 * (2 ** attempt) + random.random() * 0.4, 10))
    # Only fall back to an expired cache when the caller says stale data is safe.
    if allow_stale and cached is not None:
        print(f"warning: using stale cache for {url} ({last_err})", flush=True)
        return cached
    raise RuntimeError(f"fetch failed {url}: {last_err}")


def fetch_json(url: str, cache_key: str | None = None, **kw):
    return json.loads(fetch_text(url, cache_key=cache_key, **kw))


def write_json(name: str, obj) -> None:
    path = DATA / name
    tmp = path.with_suffix(path.suffix + ".tmp")
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    tmp.write_text(raw, encoding="utf-8")
    os.replace(tmp, path)
    print(f"wrote {name}: {len(raw)/1024:.0f} KB", flush=True)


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
