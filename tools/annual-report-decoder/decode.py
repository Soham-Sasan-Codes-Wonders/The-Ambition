#!/usr/bin/env python3
"""10-K, Decoded: turn a financial company's annual report into a two-minute read.

Numbers come from SEC XBRL (companyfacts). Risk-factor changes come from the
10-K text. Words come from a template or an AI provider, and every figure in
those words is checked against the data before it ships.

Usage:
  python3 tools/annual-report-decoder/decode.py                      # all default tickers, template briefs
  python3 tools/annual-report-decoder/decode.py --tickers JPM V
  python3 tools/annual-report-decoder/decode.py --provider claude
  python3 tools/annual-report-decoder/decode.py --provider local --model qwen3-32b
  python3 tools/annual-report-decoder/decode.py --provider claude --dry-run   # print the prompt, call nothing
"""

from __future__ import annotations

import argparse
import json
import sys
import warnings
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import facts  # noqa: E402
import narrative  # noqa: E402
import providers  # noqa: E402
import risk  # noqa: E402
import sec  # noqa: E402
import verify  # noqa: E402

warnings.filterwarnings("ignore", message=".*XMLParsedAsHTMLWarning.*")
try:
    from bs4 import XMLParsedAsHTMLWarning  # type: ignore

    warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)
except Exception:  # noqa: BLE001
    pass

DEFAULT_TICKERS = ["JPM", "BAC", "WFC", "GS", "V", "AXP"]
REPO = HERE.parent.parent
DEFAULT_OUT = REPO / "data" / "decoded"


def log(msg: str):
    print(msg, file=sys.stderr, flush=True)


def public_filing(f: dict | None) -> dict | None:
    if not f:
        return None
    return {k: f[k] for k in ("form", "accession", "filed", "url", "index_url")}


def build_company(ticker: str, tmap: dict, skip_risk: bool = False) -> tuple[dict, list[str]]:
    info = tmap.get(ticker)
    if not info:
        raise SystemExit(f"unknown ticker {ticker}")
    cik = info["cik"]
    sector = narrative.SECTORS.get(ticker, "Bank")
    filings = sec.annual_filings(cik, want=3)
    if not filings:
        raise RuntimeError(f"{ticker}: no 10-K filings found")
    cur_f = filings[0]
    prior_f = filings[1] if len(filings) > 1 else None

    cur_end = date.fromisoformat(cur_f["report_date"])
    prior_end = date.fromisoformat(prior_f["report_date"]) if prior_f and prior_f.get("report_date") else cur_end - timedelta(days=365)
    fy = cur_end.year if cur_end.month >= 6 else cur_end.year - 1  # FY named for the calendar year it mostly covers
    pfy = fy - 1

    cf = sec.companyfacts(cik)
    book = facts.FactBook(cf, {f["accession"]: f for f in filings},
                          lambda accn: f"{sec.archive_base(cik, accn)}/{accn}-index.htm")
    metrics, missing, extras = facts.build_metrics(book, ticker, sector, fy, cur_end, prior_end)
    ratios = facts.build_ratios(metrics, sector, extras)

    if skip_risk:
        rc = {"available": False, "current_count": 0, "prior_count": 0, "new": [], "removed": [], "reason": "skipped"}
    else:
        try:
            rc = risk.diff_filings(cur_f, prior_f)
        except Exception as exc:  # noqa: BLE001 - never let text parsing sink the numbers
            rc = {"available": False, "current_count": 0, "prior_count": 0, "new": [], "removed": [],
                  "reason": f"error: {exc}"}

    company = {
        "ticker": ticker,
        "name": narrative.DISPLAY_NAMES.get(ticker, cf.get("entityName") or info["title"]),
        "cik": cik,
        "sector": sector,
        "fiscal_year": fy,
        "prior_fiscal_year": pfy,
        "filing": public_filing(cur_f),
        "prior_filing": public_filing(prior_f),
        "one_liner": narrative.ONE_LINERS.get(ticker, narrative.SECTOR_ONE_LINERS[sector]),
        "metrics": metrics,
        "ratios": ratios,
        "brief": None,
        "flags": narrative.build_flags(metrics, ratios, sector),
        "jargon": narrative.build_jargon(narrative.SHORT_NAMES.get(ticker, ticker), fy, metrics, ratios, sector),
        "risk_changes": rc,
        "note": None,
        "verification": None,
        "period_end": cur_f["report_date"],
    }
    return company, missing


def write_brief(company: dict, provider, provider_name: str) -> None:
    """Fill company['brief'] and company['verification']; fall back to template."""
    template = narrative.template_brief(company)
    if provider is None:
        company["brief"] = template
        company["verification"] = verify.verify_brief(template, company)
        company["brief_provider"] = "template"
        return

    feedback = None
    for attempt in (1, 2):
        try:
            brief = provider.write(company, feedback)
        except providers.Refusal as exc:
            log(f"  ! {company['ticker']}: {provider.label} refused ({exc}); using template")
            break
        except Exception as exc:  # noqa: BLE001
            log(f"  ! {company['ticker']}: {provider.label} failed on attempt {attempt}: {exc}")
            feedback = None
            continue
        if not verify.valid_brief_shape(brief):
            log(f"  ! {company['ticker']}: brief had the wrong shape (attempt {attempt})")
            continue
        ver = verify.verify_brief(brief, company)
        if not ver["unverified"]:
            company["brief"] = {"plain": brief["plain"], "analyst": brief["analyst"]}
            company["verification"] = ver
            company["brief_provider"] = provider.label
            return
        log(f"  ! {company['ticker']}: unverified figures {ver['unverified']} (attempt {attempt})")
        feedback = ver["unverified"]
    company["brief"] = template
    company["verification"] = verify.verify_brief(template, company)
    company["brief_provider"] = "template"


def validate(doc: dict) -> list[str]:
    """Lightweight contract check (no jsonschema dependency)."""
    errs = []
    for k in ("generated_at", "provider", "companies"):
        if k not in doc:
            errs.append(f"missing top-level {k}")
    for c in doc.get("companies", []):
        t = c.get("ticker", "?")
        for k in ("ticker", "name", "cik", "sector", "fiscal_year", "prior_fiscal_year", "filing", "prior_filing",
                  "one_liner", "metrics", "ratios", "brief", "flags", "jargon", "risk_changes", "note", "verification"):
            if k not in c:
                errs.append(f"{t}: missing {k}")
        if c.get("sector") not in ("Bank", "Investment bank", "Payments", "Card issuer"):
            errs.append(f"{t}: bad sector")
        for m in c.get("metrics", []):
            for k in ("key", "label", "value", "prior", "unit", "change_pct", "concept", "fy", "source_url"):
                if k not in m:
                    errs.append(f"{t}.{m.get('key')}: missing {k}")
            if m.get("unit") not in ("USD", "USD/share", "shares", "pct"):
                errs.append(f"{t}.{m.get('key')}: bad unit")
            if not str(m.get("source_url", "")).startswith("https://www.sec.gov/"):
                errs.append(f"{t}.{m.get('key')}: source_url not on sec.gov")
        for r in c.get("ratios", []):
            for k in ("key", "label", "value", "prior", "unit", "formula_plain", "inputs"):
                if k not in r:
                    errs.append(f"{t}.{r.get('key')}: missing {k}")
        if not verify.valid_brief_shape(c.get("brief")):
            errs.append(f"{t}: brief shape invalid")
        for f in c.get("flags", []):
            if f.get("tone") not in ("good", "watch"):
                errs.append(f"{t}: bad flag tone")
        rc = c.get("risk_changes", {})
        for k in ("available", "current_count", "prior_count", "new", "removed"):
            if k not in rc:
                errs.append(f"{t}: risk_changes missing {k}")
        for n in rc.get("new", []):
            if len(n.get("excerpt", "")) > 300:
                errs.append(f"{t}: risk excerpt > 300 chars")
        v = c.get("verification") or {}
        if "numbers_checked" not in v or "unverified" not in v:
            errs.append(f"{t}: verification incomplete")
    return errs


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="10-K, Decoded data pipeline")
    ap.add_argument("--tickers", nargs="+", default=DEFAULT_TICKERS)
    ap.add_argument("--provider", choices=["template", "local", "claude"], default="template")
    ap.add_argument("--model", default=None, help="model id for local/claude providers")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="output directory (default data/decoded)")
    ap.add_argument("--dry-run", action="store_true",
                    help="build data for the first ticker and print the AI request; call no model, write nothing")
    ap.add_argument("--skip-risk", action="store_true", help="skip the risk-factor diff (faster)")
    ap.add_argument("--offline", action="store_true", help="use cached SEC responses only")
    args = ap.parse_args(argv)
    sec.OFFLINE = args.offline
    tickers = [t.upper() for t in args.tickers]

    try:
        tmap = sec.ticker_map()
    except sec.SecBlocked as exc:
        log(str(exc))
        return 2

    if args.dry_run:
        prov = providers.make_provider(args.provider, args.model, dry_run=True)
        company, _ = build_company(tickers[0], tmap, skip_risk=args.skip_risk)
        if prov is None:
            company["brief"] = narrative.template_brief(company)
            company["verification"] = verify.verify_brief(company["brief"], company)
            print(json.dumps({"brief": company["brief"], "verification": company["verification"]}, indent=2, ensure_ascii=False))
            return 0
        req = prov.request(company)
        print(f"# provider: {prov.label}   ticker: {company['ticker']}")
        if isinstance(prov, providers.LocalProvider):
            safe_headers = {k: ("***" if k.lower().startswith("cf-access") else v) for k, v in prov.headers.items()}
            print(f"# POST {req['url']}\n# headers: {json.dumps(safe_headers)}")
            body = req["json"]
        else:
            print("# client.messages.create(**request) with:")
            body = req
        print(json.dumps({k: v for k, v in body.items() if k not in ("messages", "system")}, indent=2))
        msgs = body["messages"]
        system = body.get("system") or next((m["content"] for m in msgs if m["role"] == "system"), "")
        print("\n===== SYSTEM =====\n" + system)
        for m in msgs:
            if m["role"] != "system":
                print(f"\n===== {m['role'].upper()} =====\n" + m["content"])
        return 0

    prov = providers.make_provider(args.provider, args.model)
    provider_label = "template" if prov is None else prov.label

    companies = []
    for t in tickers:
        log(f"- {t}")
        try:
            c, missing = build_company(t, tmap, skip_risk=args.skip_risk)
        except sec.SecBlocked as exc:
            log(str(exc))
            return 2
        write_brief(c, prov, args.provider)
        rc = c["risk_changes"]
        log(f"  FY{c['fiscal_year']} metrics={len(c['metrics'])} missing={missing or '-'} ratios={len(c['ratios'])} "
            f"flags={len(c['flags'])} risk={'ok' if rc['available'] else 'n/a: ' + rc.get('reason', '')} "
            f"brief={c['brief_provider']} unverified={c['verification']['unverified']}")
        c["_missing"] = missing
        companies.append(c)

    for c in companies:
        c.pop("_missing", None)
    doc = {
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "provider": provider_label,
        "companies": companies,
    }
    errs = validate(doc)
    if errs:
        log("contract validation failed:\n  " + "\n  ".join(errs))
        return 1

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(doc, ensure_ascii=False, indent=2)
    (out / "decoded-data.json").write_text(text + "\n", encoding="utf-8")
    (out / "decoded-data.js").write_text(f"window.DECODED_DATA = {text};\n", encoding="utf-8")
    log(f"wrote {out / 'decoded-data.json'} and decoded-data.js ({len(companies)} companies)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
