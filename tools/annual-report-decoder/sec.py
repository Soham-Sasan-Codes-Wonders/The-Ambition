"""SEC EDGAR access: polite, cached HTTP plus filing/submission helpers.

Every raw response is cached under .cache/ so re-runs hit the network only
for things they have not seen. SEC asks automated clients to identify
themselves (User-Agent with a contact) and to stay under 10 requests/second.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

import requests

HERE = Path(__file__).resolve().parent
CACHE_DIR = HERE / ".cache"

DEFAULT_UA = "TheAmbitionPortfolio-10K-Decoded/1.0 (set SEC_USER_AGENT to 'Name email')"
MIN_INTERVAL = 0.15  # seconds between live requests (< 10 req/s)

_session: requests.Session | None = None
_last_call = 0.0
OFFLINE = False  # set by --offline: never touch the network, cache only


class SecBlocked(RuntimeError):
    pass


def user_agent() -> str:
    return os.environ.get("SEC_USER_AGENT", "").strip() or DEFAULT_UA


def _get_session() -> requests.Session:
    global _session
    if _session is None:
        _session = requests.Session()
        _session.headers.update({
            "User-Agent": user_agent(),
            "Accept-Encoding": "gzip, deflate",
        })
    return _session


def _cache_path(url: str) -> Path:
    # Human-readable name + short hash so different URLs never collide.
    tail = re.sub(r"[^A-Za-z0-9._-]+", "_", url.split("://", 1)[-1])[-120:]
    digest = hashlib.sha1(url.encode()).hexdigest()[:10]
    return CACHE_DIR / f"{digest}_{tail}"


def fetch(url: str, *, binary: bool = False, max_age_days: float | None = None):
    """GET a URL with disk caching. Returns text (or bytes if binary)."""
    global _last_call
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = _cache_path(url)
    if path.exists():
        fresh = max_age_days is None or (time.time() - path.stat().st_mtime) < max_age_days * 86400
        if fresh or OFFLINE:
            data = path.read_bytes()
            return data if binary else data.decode("utf-8", errors="replace")
    if OFFLINE:
        raise FileNotFoundError(f"offline mode and not cached: {url}")

    wait = MIN_INTERVAL - (time.time() - _last_call)
    if wait > 0:
        time.sleep(wait)
    sess = _get_session()
    for attempt in range(4):
        _last_call = time.time()
        resp = sess.get(url, timeout=60)
        if resp.status_code == 200:
            break
        if resp.status_code == 403 and "Request Rate Threshold" in resp.text:
            raise SecBlocked(
                "SEC refused the request (403). It wants a User-Agent with a contact, e.g.\n"
                "  export SEC_USER_AGENT='Your Name your.email@example.com'\n"
                f"Current User-Agent: {user_agent()!r}"
            )
        if resp.status_code in (429, 500, 502, 503, 504):
            time.sleep(1.5 * (attempt + 1))
            continue
        resp.raise_for_status()
    else:
        resp.raise_for_status()
    path.write_bytes(resp.content)
    return resp.content if binary else resp.text


def fetch_json(url: str, max_age_days: float | None = 1.0):
    return json.loads(fetch(url, max_age_days=max_age_days))


# ---------------------------------------------------------------------------
# EDGAR endpoints
# ---------------------------------------------------------------------------

def cik10(cik) -> str:
    return f"{int(cik):010d}"


def ticker_map() -> dict[str, dict]:
    data = fetch_json("https://www.sec.gov/files/company_tickers.json", max_age_days=7)
    return {v["ticker"].upper(): {"cik": cik10(v["cik_str"]), "title": v["title"]} for v in data.values()}


def submissions(cik: str) -> dict:
    return fetch_json(f"https://data.sec.gov/submissions/CIK{cik}.json")


def companyfacts(cik: str) -> dict:
    return fetch_json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json")


def archive_base(cik: str, accession: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{accession.replace('-', '')}"


def filing_record(cik: str, accession: str, filed: str, primary_doc: str, form: str, report_date: str) -> dict:
    base = archive_base(cik, accession)
    return {
        "form": form,
        "accession": accession,
        "filed": filed,
        "report_date": report_date,
        "url": f"{base}/{primary_doc}",
        "index_url": f"{base}/{accession}-index.htm",
        "primary_document": primary_doc,
    }


def annual_filings(cik: str, want: int = 3) -> list[dict]:
    """Most recent original 10-K filings (newest first), across paged submissions."""
    sub = submissions(cik)
    out: list[dict] = []

    def scan(block: dict):
        n = len(block.get("form", []))
        for i in range(n):
            if block["form"][i] != "10-K":
                continue
            out.append(filing_record(
                cik, block["accessionNumber"][i], block["filingDate"][i],
                block["primaryDocument"][i], "10-K", block.get("reportDate", [""] * n)[i],
            ))

    scan(sub["filings"]["recent"])
    files = sub["filings"].get("files", [])
    for f in files:
        if len(out) >= want:
            break
        page = fetch_json(f"https://data.sec.gov/submissions/{f['name']}", max_age_days=30)
        scan(page)
    out.sort(key=lambda r: r["filed"], reverse=True)
    # de-dup accession
    seen, uniq = set(), []
    for r in out:
        if r["accession"] not in seen:
            seen.add(r["accession"])
            uniq.append(r)
    return uniq[:want]


def filing_index(cik: str, accession: str) -> list[dict]:
    """Documents in a filing (name, type, description) via the JSON index."""
    url = f"{archive_base(cik, accession)}/index.json"
    try:
        data = fetch_json(url, max_age_days=None)
    except Exception as exc:  # noqa: BLE001
        print(f"  ! could not read filing index {url}: {exc}", file=sys.stderr)
        return []
    return data.get("directory", {}).get("item", [])
