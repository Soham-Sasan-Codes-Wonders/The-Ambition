"""Check that every figure in a brief comes from the computed data.

We pull each number out of the brief text ($177.6B, 12.3%, $5.80, 1.5 points,
FY2025, 3 ...) and look for a matching source value, allowing only for the
rounding implied by the digits shown. A figure "matches" if it equals:

* a metric value or prior-year value (dollars scaled by T/B/M),
* a metric's change_pct, or a ratio value / prior value,
* a change between this year and last year (metric dollars or ratio points),
* a fiscal year in play, or a count reported in risk_changes.

Anything else is reported as unverified.
"""

from __future__ import annotations

import re

SCALE = {"t": 1e12, "trillion": 1e12, "b": 1e9, "bn": 1e9, "billion": 1e9, "m": 1e6, "mn": 1e6, "million": 1e6,
         "k": 1e3, "thousand": 1e3}

NUM_RE = re.compile(
    r"(?<![A-Za-z0-9.])(?P<fy>FY)?(?P<sign>[-+−])?(?P<dollar>\$)?\s?(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"(?:\s?(?P<scale>trillion|billion|million|thousand|bn|mn|[TBMK])(?![A-Za-z]))?"
    r"(?P<pct>\s?%|\s?percent(?:age points?)?|\s?(?:points?|pts?|pp|bps)(?![A-Za-z]))?"
    r"(?P<tail>[A-Za-z]|-[A-Za-z])?"
)


def extract_numbers(text: str) -> list[dict]:
    out = []
    for m in NUM_RE.finditer(text):
        if m.group("tail") and not m.group("scale") and not m.group("pct"):
            continue  # e.g. "1A", "10K", "3rd"
        raw = m.group(0).strip()
        num_s = m.group("num")
        val = float(num_s.replace(",", ""))
        decimals = len(num_s.split(".")[1]) if "." in num_s else 0
        scale = m.group("scale")
        kind = "plain"
        if m.group("pct"):
            kind = "bps" if "bps" in m.group("pct") else "pct"
        elif scale:
            kind = "money"
            val *= SCALE[scale.lower()]
        elif m.group("dollar"):
            kind = "dollar"  # unscaled dollars: per-share or raw amounts
        if m.group("fy"):
            kind = "year"
        sign = m.group("sign")
        if sign in ("-", "−"):
            val = -val
        out.append({"raw": raw, "value": val, "decimals": decimals, "kind": kind,
                    "unit_scale": SCALE[scale.lower()] if scale else 1.0})
    return out


def allowed_values(company: dict) -> dict[str, list[float]]:
    money, pct, per_share, counts = [], [], [], []
    for m in company.get("metrics", []):
        vals = [m.get("value"), m.get("prior")]
        if m.get("value") is not None and m.get("prior") is not None:
            vals.append(m["value"] - m["prior"])
        target = per_share if m["unit"] == "USD/share" else (pct if m["unit"] == "pct" else money)
        target.extend(v for v in vals if v is not None)
        if m.get("change_pct") is not None:
            pct.append(m["change_pct"])
    for r in company.get("ratios", []):
        for v in (r.get("value"), r.get("prior")):
            if v is not None:
                pct.append(v)
        if r.get("value") is not None and r.get("prior") is not None:
            pct.append(round(r["value"] - r["prior"], 1))
    rc = company.get("risk_changes") or {}
    for k in ("current_count", "prior_count", "new_total", "removed_total", "reworded_total"):
        if isinstance(rc.get(k), int):
            counts.append(rc[k])
    counts.extend([len(rc.get("new", [])), len(rc.get("removed", []))])
    years = [company.get("fiscal_year"), company.get("prior_fiscal_year")]
    return {"money": money, "pct": pct, "per_share": per_share, "counts": counts, "years": [y for y in years if y]}


def _close(x: float, y: float, tol: float) -> bool:
    return abs(abs(x) - abs(y)) <= tol + 1e-9


def check_number(n: dict, A: dict) -> bool:
    v, d = n["value"], n["decimals"]
    step = 10 ** (-d)
    tol = 0.5 * step * n["unit_scale"]
    if n["kind"] == "year":
        return int(v) in A["years"]
    if n["kind"] == "pct":
        return any(_close(v, p, 0.5 * step + 0.051) for p in A["pct"])
    if n["kind"] == "bps":
        return any(_close(v / 100, p, 0.5 * step / 100 + 0.051) for p in A["pct"])
    if n["kind"] == "money":
        return any(_close(v, x, tol) for x in A["money"])
    if n["kind"] == "dollar":
        return (any(_close(v, x, 0.5 * step + 0.005) for x in A["per_share"])
                or any(_close(v, x, 0.5 * step) for x in A["money"]))
    # plain number: a year, a count, a percent/cents written without the %, or per-share
    if d == 0 and 1900 <= v <= 2100:
        return int(v) in A["years"]
    if d == 0 and v in A["counts"]:
        return True
    return (any(_close(v, p, 0.5 * step + 0.051) for p in A["pct"])
            or any(_close(v, x, 0.5 * step + 0.005) for x in A["per_share"]))


def brief_strings(brief: dict) -> list[str]:
    out = []
    for level in ("plain", "analyst"):
        b = brief.get(level) or {}
        if isinstance(b.get("headline"), str):
            out.append(b["headline"])
        for k in ("summary", "what_changed", "watch"):
            for s in b.get(k) or []:
                if isinstance(s, str):
                    out.append(s)
    return out


def verify_brief(brief: dict, company: dict) -> dict:
    A = allowed_values(company)
    checked, bad = 0, []
    for s in brief_strings(brief):
        for n in extract_numbers(s):
            checked += 1
            if not check_number(n, A):
                bad.append(n["raw"])
    # de-dup while keeping order
    seen, uniq = set(), []
    for b in bad:
        if b not in seen:
            seen.add(b)
            uniq.append(b)
    return {"numbers_checked": checked, "unverified": uniq}


def valid_brief_shape(brief) -> bool:
    if not isinstance(brief, dict):
        return False
    for level in ("plain", "analyst"):
        b = brief.get(level)
        if not isinstance(b, dict) or not isinstance(b.get("headline"), str) or not b["headline"].strip():
            return False
        for k in ("summary", "what_changed", "watch"):
            if not isinstance(b.get(k), list) or not all(isinstance(x, str) for x in b[k]):
                return False
        if not 1 <= len(b["summary"]) <= 6:
            return False
    return True
