"""Pick annual figures out of SEC companyfacts (XBRL) data.

Rules
-----
* Only facts from 10-K filings (10-K/A accepted as a last resort).
* Period must end on the fiscal year-end (+/- 10 days for 52/53-week years).
* Flow items (income statement, cash flow) must cover ~12 months
  (350-380 days); balance-sheet items are instants.
* The same fiscal-year fact appears in several filings (comparatives,
  restatements). We take the value reported in the LATEST 10-K that contains
  it, so the current and prior year come from the same document whenever
  possible and reflect any restatement.
* Each metric has an ordered list of concepts. Banks, card issuers and
  payment networks tag the same idea differently, so we walk the list and
  record the concept actually used. If nothing matches we omit the metric
  rather than guess.
"""

from __future__ import annotations

from datetime import date, timedelta

# key, label, unit, period ("flow" | "instant"), concept fallbacks
METRIC_SPECS: list[dict] = [
    {"key": "revenue", "label": "Total revenue", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:RevenuesNetOfInterestExpense", "us-gaap:Revenues",
                  "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax"]},
    {"key": "net_income", "label": "Net income", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:NetIncomeLoss", "us-gaap:ProfitLoss"]},
    {"key": "eps_diluted", "label": "Diluted EPS", "unit": "USD/share", "period": "flow",
     "concepts": ["us-gaap:EarningsPerShareDiluted"]},
    {"key": "net_interest_income", "label": "Net interest income", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:InterestIncomeExpenseNet"]},
    {"key": "noninterest_income", "label": "Noninterest income", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:NoninterestIncome"]},
    {"key": "provision_credit_losses", "label": "Provision for credit losses", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:ProvisionForLoanLeaseAndOtherLosses", "us-gaap:ProvisionForLoanLossesExpensed",
                  "us-gaap:ProvisionForCreditLosses"],
     # BAC tags the provision only in pieces: loans + off-balance-sheet commitments.
     "derived_sum": ["us-gaap:FinancingReceivableExcludingAccruedInterestCreditLossExpenseReversal",
                     "us-gaap:OffBalanceSheetCreditLossLiabilityCreditLossExpenseReversal"]},
    {"key": "noninterest_expense", "label": "Noninterest expense", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:NoninterestExpense", "us-gaap:OperatingExpenses", "us-gaap:CostsAndExpenses"]},
    {"key": "total_assets", "label": "Total assets", "unit": "USD", "period": "instant",
     "concepts": ["us-gaap:Assets"]},
    {"key": "total_deposits", "label": "Total deposits", "unit": "USD", "period": "instant",
     "concepts": ["us-gaap:Deposits"]},
    {"key": "total_loans", "label": "Total loans", "unit": "USD", "period": "instant",
     "concepts": ["us-gaap:FinancingReceivableExcludingAccruedInterestBeforeAllowanceForCreditLoss",
                  "us-gaap:LoansAndLeasesReceivableNetOfDeferredIncome",
                  "us-gaap:LoansAndLeasesReceivableGrossCarryingAmount"]},
    {"key": "shareholders_equity", "label": "Shareholders' equity", "unit": "USD", "period": "instant",
     "concepts": ["us-gaap:StockholdersEquity",
                  "us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"]},
    {"key": "operating_cash_flow", "label": "Operating cash flow", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:NetCashProvidedByUsedInOperatingActivities",
                  "us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]},
    {"key": "capex", "label": "Capital expenditures", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:PaymentsToAcquirePropertyPlantAndEquipment",
                  "us-gaap:PaymentsToAcquireProductiveAssets"]},
    {"key": "dividends_per_share", "label": "Dividends per share", "unit": "USD/share", "period": "flow",
     "concepts": ["us-gaap:CommonStockDividendsPerShareDeclared",
                  "us-gaap:CommonStockDividendsPerShareCashPaid"]},
    {"key": "buybacks", "label": "Share buybacks", "unit": "USD", "period": "flow",
     "concepts": ["us-gaap:PaymentsForRepurchaseOfCommonStock"]},
]

# Per-company adjustments found by inspecting the real data.
COMPANY_OVERRIDES: dict[str, dict] = {
    # GS's balance-sheet "Loans" line is tagged NotesReceivableGross/Net
    # (gross - net equals the disclosed allowance for loan losses).
    "GS": {"total_loans": {"concepts": ["us-gaap:NotesReceivableGross"]}},
    # Visa reports "Operating expenses" as CostsAndExpenses.
    "V": {"noninterest_expense": {"label": "Operating expenses"}},
    "AXP": {"noninterest_expense": {"label": "Expenses"}},
}
# Some filers tag a per-quarter rate with a full-year context. Visa's FY2026
# 10-K reports CommonStockDividendsPerShareDeclared = 0.67 for Oct 2025-Sep
# 2026, which is the quarterly rate (the year's total is not tagged). Showing
# it as "dividends per share" would understate the year by ~4x and break
# comparisons, so we omit it rather than guess the annual sum.
COMPANY_SKIP: dict[str, set] = {"V": {"dividends_per_share"}}

# Cash-flow metrics are meaningful for payment networks and card issuers.
# For balance-sheet-driven banks, operating cash flow swings with trading and
# loan-sale balances (JPM: -$148B in 2025) and says little about profitability,
# so we leave those out instead of inviting a misleading read.
CASH_FLOW_KEYS = {"operating_cash_flow", "capex", "free_cash_flow"}
CASH_FLOW_SECTORS = {"Payments", "Card issuer"}
BANK_ONLY_KEYS = {"total_loans"}


def _d(s: str) -> date:
    return date.fromisoformat(s)


def _units_for(spec_unit: str) -> list[str]:
    return {"USD": ["USD"], "USD/share": ["USD/shares", "USD-per-share"], "shares": ["shares"], "pct": ["pure"]}[spec_unit]


class FactBook:
    def __init__(self, companyfacts: dict, filings_by_accn: dict[str, dict], archive_url):
        self.facts = companyfacts.get("facts", {})
        self.filings_by_accn = filings_by_accn
        self.archive_url = archive_url  # fn(accn) -> url

    def _series(self, concept: str, unit: str) -> list[dict]:
        ns, name = concept.split(":", 1)
        node = self.facts.get(ns, {}).get(name)
        if not node:
            return []
        out = []
        for u in _units_for(unit):
            out.extend(node.get("units", {}).get(u, []))
        return out

    def value(self, concept: str, unit: str, period: str, end: date) -> dict | None:
        """Best fact for a fiscal period ending near `end`."""
        cands = []
        for f in self._series(concept, unit):
            form = f.get("form", "")
            if form not in ("10-K", "10-K/A", "10-KT"):
                continue
            try:
                fend = _d(f["end"])
            except (KeyError, ValueError):
                continue
            if abs((fend - end).days) > 10:
                continue
            if period == "flow":
                if "start" not in f:
                    continue
                dur = (fend - _d(f["start"])).days
                if not 350 <= dur <= 380:
                    continue
            elif "start" in f:
                continue
            cands.append(f)
        if not cands:
            return None
        # Latest original 10-K first; amendments only if nothing else.
        cands.sort(key=lambda f: (f.get("form") == "10-K", f.get("filed", "")), reverse=True)
        best = cands[0]
        return {"val": best["val"], "accn": best["accn"], "filed": best.get("filed"), "fy": best.get("fy"),
                "end": best["end"], "concept": concept}

    def source_url(self, accn: str) -> str:
        f = self.filings_by_accn.get(accn)
        return f["url"] if f else self.archive_url(accn)


def _pct_change(cur, prior):
    if cur is None or prior in (None, 0):
        return None
    if (cur < 0) != (prior < 0):
        return None  # sign flip (e.g. reserve build -> release): a % change is meaningless
    return round((cur - prior) / abs(prior) * 100, 1)


def specs_for(ticker: str, sector: str) -> list[dict]:
    out = []
    for spec in METRIC_SPECS:
        if spec["key"] in COMPANY_SKIP.get(ticker, set()):
            continue
        s = dict(spec)
        s.update(COMPANY_OVERRIDES.get(ticker, {}).get(spec["key"], {}))
        if s["key"] in CASH_FLOW_KEYS and sector not in CASH_FLOW_SECTORS:
            continue
        if s["key"] in BANK_ONLY_KEYS and sector not in ("Bank", "Investment bank"):
            continue
        out.append(s)
    return out


def build_metrics(book: FactBook, ticker: str, sector: str, fy: int, cur_end: date, prior_end: date) -> tuple[list[dict], list[str], dict]:
    """Returns (metrics, missing_keys, extras). extras holds side values (e.g. equity two years back)."""
    metrics: list[dict] = []
    missing: list[str] = []
    extras: dict = {}
    for spec in specs_for(ticker, sector):
        chosen = None
        for concept in spec["concepts"]:
            cur = book.value(concept, spec["unit"], spec["period"], cur_end)
            if cur is not None:
                pri = book.value(concept, spec["unit"], spec["period"], prior_end)
                chosen = (concept, cur, pri)
                break
        detail = None
        if chosen is None and spec.get("derived_sum"):
            parts_cur = [book.value(c, spec["unit"], spec["period"], cur_end) for c in spec["derived_sum"]]
            if all(parts_cur):
                parts_pri = [book.value(c, spec["unit"], spec["period"], prior_end) for c in spec["derived_sum"]]
                cur = {"val": sum(p["val"] for p in parts_cur), "accn": parts_cur[0]["accn"]}
                pri = {"val": sum(p["val"] for p in parts_pri)} if all(parts_pri) else None
                chosen = ("derived", cur, pri)
                detail = " + ".join(spec["derived_sum"])
        if chosen is None:
            missing.append(spec["key"])
            continue
        concept, cur, pri = chosen
        m = {
            "key": spec["key"],
            "label": spec["label"],
            "value": cur["val"],
            "prior": pri["val"] if pri else None,
            "unit": spec["unit"],
            "change_pct": _pct_change(cur["val"], pri["val"] if pri else None),
            "concept": concept,
            "fy": fy,
            "source_url": book.source_url(cur["accn"]),
        }
        if detail:
            m["concept_detail"] = detail
        metrics.append(m)
        # Side values used for averages / growth history.
        if spec["key"] in ("shareholders_equity", "revenue") and concept != "derived":
            two_back = cur_end - timedelta(days=730)
            v2 = book.value(concept, spec["unit"], spec["period"], two_back)
            if v2:
                extras[f"{spec['key']}_two_years_back"] = v2["val"]

    by = {m["key"]: m for m in metrics}
    if "operating_cash_flow" in by and "capex" in by:
        ocf, cap = by["operating_cash_flow"], by["capex"]
        val = ocf["value"] - cap["value"]
        prior = (ocf["prior"] - cap["prior"]) if ocf["prior"] is not None and cap["prior"] is not None else None
        metrics.append({
            "key": "free_cash_flow", "label": "Free cash flow", "value": val, "prior": prior, "unit": "USD",
            "change_pct": _pct_change(val, prior), "concept": "derived",
            "concept_detail": "operating_cash_flow - capex", "fy": fy, "source_url": ocf["source_url"],
        })
    elif sector in CASH_FLOW_SECTORS:
        missing.append("free_cash_flow")
    return metrics, missing, extras


def _r(x):
    return None if x is None else round(x, 1)


def build_ratios(metrics: list[dict], sector: str, extras: dict) -> list[dict]:
    by = {m["key"]: m for m in metrics}

    def v(k, which="value"):
        m = by.get(k)
        return None if m is None else m.get(which)

    def div(a, b):
        return None if a is None or b in (None, 0) else a / b * 100

    ratios: list[dict] = []
    if "net_income" in by and "revenue" in by:
        ratios.append({"key": "net_margin", "label": "Net margin",
                       "value": _r(div(v("net_income"), v("revenue"))),
                       "prior": _r(div(v("net_income", "prior"), v("revenue", "prior"))),
                       "unit": "pct", "formula_plain": "Net income ÷ total revenue",
                       "inputs": ["net_income", "revenue"]})
    if "net_income" in by and "shareholders_equity" in by:
        eq, eq_p = v("shareholders_equity"), v("shareholders_equity", "prior")
        eq_pp = extras.get("shareholders_equity_two_years_back")
        if eq_p is not None and eq_pp is not None:
            cur = div(v("net_income"), (eq + eq_p) / 2)
            pri = div(v("net_income", "prior"), (eq_p + eq_pp) / 2)
            formula = "Net income ÷ average shareholders' equity (start and end of year)"
        else:
            cur = div(v("net_income"), eq)
            pri = div(v("net_income", "prior"), eq_p)
            formula = "Net income ÷ year-end shareholders' equity"
        ratios.append({"key": "roe", "label": "Return on equity", "value": _r(cur), "prior": _r(pri),
                       "unit": "pct", "formula_plain": formula, "inputs": ["net_income", "shareholders_equity"]})
    if sector in ("Bank", "Investment bank") and "noninterest_expense" in by and "revenue" in by:
        ratios.append({"key": "efficiency_ratio", "label": "Efficiency ratio",
                       "value": _r(div(v("noninterest_expense"), v("revenue"))),
                       "prior": _r(div(v("noninterest_expense", "prior"), v("revenue", "prior"))),
                       "unit": "pct", "formula_plain": "Noninterest expense ÷ total revenue (lower is better)",
                       "inputs": ["noninterest_expense", "revenue"]})
    if sector in ("Bank", "Investment bank") and "total_loans" in by and "total_deposits" in by:
        ratios.append({"key": "loan_to_deposit", "label": "Loan-to-deposit ratio",
                       "value": _r(div(v("total_loans"), v("total_deposits"))),
                       "prior": _r(div(v("total_loans", "prior"), v("total_deposits", "prior"))),
                       "unit": "pct", "formula_plain": "Total loans ÷ total deposits",
                       "inputs": ["total_loans", "total_deposits"]})
    if sector in ("Payments", "Card issuer") and "free_cash_flow" in by and "revenue" in by:
        ratios.append({"key": "fcf_margin", "label": "Free cash flow margin",
                       "value": _r(div(v("free_cash_flow"), v("revenue"))),
                       "prior": _r(div(v("free_cash_flow", "prior"), v("revenue", "prior"))),
                       "unit": "pct", "formula_plain": "(Operating cash flow − capital expenditures) ÷ total revenue",
                       "inputs": ["free_cash_flow", "revenue"]})
    if "revenue" in by:
        rev2 = extras.get("revenue_two_years_back")
        ratios.append({"key": "revenue_growth", "label": "Revenue growth", "value": by["revenue"]["change_pct"],
                       "prior": _pct_change(v("revenue", "prior"), rev2) if rev2 else None,
                       "unit": "pct", "formula_plain": "(This year's revenue − last year's) ÷ last year's",
                       "inputs": ["revenue"]})
    return ratios
