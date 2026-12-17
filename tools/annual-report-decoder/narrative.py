"""Deterministic words built from the numbers: formatting, flags, jargon and
the template briefs. Nothing here invents a figure; every number printed is a
metric/ratio value, its prior-year value, a change already computed, or a
fiscal year.
"""

from __future__ import annotations

import re

# ---------------------------------------------------------------------------
# Formatting
# ---------------------------------------------------------------------------


def money(v: float | None, signed: bool = False) -> str:
    if v is None:
        return "n/a"
    sign = "-" if v < 0 else ("+" if signed and v > 0 else "")
    a = abs(v)
    if a >= 1e12:
        s = f"${a / 1e12:.2f}T"
    elif a >= 1e9:
        s = f"${a / 1e9:.1f}B"
    elif a >= 1e6:
        s = f"${a / 1e6:.1f}M"
    else:
        s = f"${a:,.0f}"
    return sign + s


def per_share(v: float | None) -> str:
    return "n/a" if v is None else f"${v:,.2f}"


def pct(v: float | None, signed: bool = False) -> str:
    if v is None:
        return "n/a"
    return f"{v:+.1f}%" if signed else f"{v:.1f}%"


def fmt_metric(m: dict, which: str = "value") -> str:
    v = m.get(which)
    if m["unit"] == "USD":
        return money(v)
    if m["unit"] == "USD/share":
        return per_share(v)
    if m["unit"] == "pct":
        return pct(v)
    return f"{v:,.0f}" if v is not None else "n/a"


def updown(change: float | None, up="up", down="down") -> str:
    if change is None:
        return ""
    if change == 0:
        return "flat"
    return f"{up} {abs(change):.1f}%" if change > 0 else f"{down} {abs(change):.1f}%"


def pts(delta: float) -> str:
    return f"{abs(delta):.1f} points"


# ---------------------------------------------------------------------------
# Company context (qualitative only; no figures)
# ---------------------------------------------------------------------------

SECTORS = {"JPM": "Bank", "BAC": "Bank", "WFC": "Bank", "GS": "Investment bank", "MS": "Investment bank",
           "C": "Bank", "V": "Payments", "MA": "Payments", "AXP": "Card issuer", "COF": "Card issuer",
           "DFS": "Card issuer", "SYF": "Card issuer", "PYPL": "Payments", "USB": "Bank", "PNC": "Bank"}

DISPLAY_NAMES = {"JPM": "JPMorgan Chase & Co.", "BAC": "Bank of America Corporation", "WFC": "Wells Fargo & Company",
                 "GS": "The Goldman Sachs Group, Inc.", "V": "Visa Inc.", "AXP": "American Express Company"}

SHORT_NAMES = {"JPM": "JPMorgan Chase", "BAC": "Bank of America", "WFC": "Wells Fargo", "GS": "Goldman Sachs",
               "V": "Visa", "AXP": "American Express"}

ONE_LINERS = {
    "JPM": "The largest U.S. bank: it earns interest on loans funded by customer deposits, plus fees from investment banking, trading, card and wealth management.",
    "BAC": "A large consumer and corporate bank that earns most of its money from the gap between what it charges on loans and what it pays on deposits, plus wealth-management and trading fees.",
    "WFC": "A mostly U.S. consumer and commercial bank that makes money on loans and deposits, plus fees from mortgages, cards, wealth management and corporate banking.",
    "GS": "A Wall Street investment bank that earns fees advising on deals and raising capital, trades for big clients, and manages money for institutions and wealthy individuals.",
    "V": "Visa runs the payment network behind its cards and charges a small fee each time a purchase goes through it. It doesn't lend money.",
    "AXP": "American Express issues its own cards and runs its own network, earning fees from merchants on every swipe, annual card fees, and interest on balances customers carry.",
}

SECTOR_ONE_LINERS = {
    "Bank": "A bank that earns interest on loans funded by deposits, plus fees from services.",
    "Investment bank": "An investment bank that earns advisory and underwriting fees, trading revenue and asset-management fees.",
    "Payments": "A payment network that earns a small fee on transactions processed across its rails.",
    "Card issuer": "A card company that earns merchant fees, card fees and interest on card balances.",
}


# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------


def _by(items):
    return {x["key"]: x for x in items}


def build_flags(metrics: list[dict], ratios: list[dict], sector: str) -> list[dict]:
    M, R = _by(metrics), _by(ratios)
    flags: list[tuple[int, dict]] = []  # (priority, flag)

    def add(prio, tone, title, detail, keys):
        flags.append((prio, {"tone": tone, "title": title, "detail": detail, "metric_keys": keys}))

    rev = M.get("revenue")
    if rev and rev["change_pct"] is not None:
        c = rev["change_pct"]
        if c >= 5:
            add(9, "good", "Revenue grew", f"Revenue rose {c:.1f}% to {money(rev['value'])}, from {money(rev['prior'])}.", ["revenue"])
        elif c <= -3:
            add(9, "watch", "Revenue fell", f"Revenue dropped {abs(c):.1f}% to {money(rev['value'])}, from {money(rev['prior'])}.", ["revenue"])

    ni = M.get("net_income")
    if ni and ni["change_pct"] is not None:
        c = ni["change_pct"]
        if c < 0:
            add(8, "watch", "Profit slipped", f"Net income fell {abs(c):.1f}% to {money(ni['value'])}, from {money(ni['prior'])}.", ["net_income"])
        elif c >= 10:
            add(7, "good", "Profit jumped", f"Net income rose {c:.1f}% to {money(ni['value'])}.", ["net_income"])

    nm = R.get("net_margin")
    if nm and nm["prior"] is not None:
        d = round(nm["value"] - nm["prior"], 1)
        if d >= 1:
            add(6, "good", "Margins widened", f"Net margin rose from {pct(nm['prior'])} to {pct(nm['value'])}.", ["net_income", "revenue"])
        elif d <= -1:
            add(6, "watch", "Margins narrowed", f"Net margin fell from {pct(nm['prior'])} to {pct(nm['value'])}.", ["net_income", "revenue"])

    dep = M.get("total_deposits")
    if dep and dep["change_pct"] is not None:
        if dep["change_pct"] < 0:
            add(8, "watch", "Deposits shrank", f"Deposits fell {abs(dep['change_pct']):.1f}% to {money(dep['value'])}, from {money(dep['prior'])}.", ["total_deposits"])
        elif dep["change_pct"] >= 5:
            add(4, "good", "Deposits grew", f"Deposits rose {dep['change_pct']:.1f}% to {money(dep['value'])}.", ["total_deposits"])

    prov, loans = M.get("provision_credit_losses"), M.get("total_loans")
    if prov and prov["prior"] is not None:
        if prov["value"] < 0:
            add(7, "watch", "Reserves were released",
                f"The provision for credit losses was {money(prov['value'])}, versus {money(prov['prior'])} a year earlier. Releasing reserves lifted profit, and that may not repeat.",
                ["provision_credit_losses"])
        elif prov["change_pct"] is not None and prov["change_pct"] > 0:
            lc = loans["change_pct"] if loans and loans["change_pct"] is not None else None
            if lc is None or prov["change_pct"] > lc + 10:
                tail = f", faster than loans grew ({lc:.1f}%)" if lc is not None else ""
                if prov["change_pct"] >= 10:
                    add(8, "watch", "Setting aside more for bad loans",
                        f"The provision for credit losses rose {prov['change_pct']:.1f}% to {money(prov['value'])}{tail}.",
                        ["provision_credit_losses"] + (["total_loans"] if lc is not None else []))
        elif prov["change_pct"] is not None and prov["change_pct"] <= -10:
            add(4, "good", "Fewer expected loan losses",
                f"The provision for credit losses fell {abs(prov['change_pct']):.1f}% to {money(prov['value'])}.", ["provision_credit_losses"])

    eff = R.get("efficiency_ratio")
    if eff and eff["prior"] is not None:
        d = round(eff["value"] - eff["prior"], 1)
        if d >= 1:
            add(6, "watch", "Costs grew faster than revenue",
                f"The efficiency ratio worsened from {pct(eff['prior'])} to {pct(eff['value'])} (lower is better).",
                ["noninterest_expense", "revenue"])
        elif d <= -1:
            add(5, "good", "Got more efficient",
                f"The efficiency ratio improved from {pct(eff['prior'])} to {pct(eff['value'])} (lower is better).",
                ["noninterest_expense", "revenue"])

    bb = M.get("buybacks")
    if bb and ni and ni["value"] and ni["value"] > 0:
        if bb["value"] > ni["value"]:
            add(6, "watch", "Buybacks exceeded profit",
                f"It spent {money(bb['value'])} buying back stock, more than its net income of {money(ni['value'])}.",
                ["buybacks", "net_income"])
        elif bb["value"] >= 0.4 * ni["value"]:
            add(3, "good", "Large share buybacks",
                f"It spent {money(bb['value'])} buying back its own shares, against net income of {money(ni['value'])}.",
                ["buybacks", "net_income"])

    fcf = R.get("fcf_margin")
    if fcf and fcf["value"] is not None:
        if fcf["value"] >= 30:
            add(5, "good", "Generates a lot of cash",
                f"Free cash flow was {pct(fcf['value'])} of revenue ({money(M['free_cash_flow']['value'])}).",
                ["free_cash_flow", "revenue"])
        if fcf["prior"] is not None and fcf["value"] - fcf["prior"] <= -5:
            add(6, "watch", "Cash conversion weakened",
                f"Free cash flow margin fell from {pct(fcf['prior'])} to {pct(fcf['value'])}.", ["free_cash_flow", "revenue"])

    roe = R.get("roe")
    if roe and roe["value"] is not None:
        if roe["value"] >= 15:
            add(4, "good", "High return on equity", f"Return on equity was {pct(roe['value'])}.", ["net_income", "shareholders_equity"])
        elif roe["value"] < 8:
            add(5, "watch", "Low return on equity", f"Return on equity was {pct(roe['value'])}.", ["net_income", "shareholders_equity"])

    ltd = R.get("loan_to_deposit")
    if ltd and ltd["value"] is not None and ltd["value"] > 90:
        add(5, "watch", "Lending close to deposits", f"Loans were {pct(ltd['value'])} of deposits.", ["total_loans", "total_deposits"])

    flags.sort(key=lambda x: -x[0])
    return [f for _, f in flags[:6]]


# ---------------------------------------------------------------------------
# Jargon
# ---------------------------------------------------------------------------

def build_jargon(name: str, fy: int, metrics: list[dict], ratios: list[dict], sector: str) -> list[dict]:
    M, R = _by(metrics), _by(ratios)
    out: list[dict] = []

    def add(term, definition, in_context, key):
        out.append({"term": term, "definition": definition, "in_context": in_context, "metric_key": key})

    def chg(m):
        return f", {updown(m['change_pct'])} from FY{fy - 1}" if m.get("change_pct") is not None else ""

    if "net_interest_income" in M:
        m = M["net_interest_income"]
        share = f" That is {m['value'] / M['revenue']['value'] * 100:.0f}% of total revenue." if "revenue" in M else ""
        add("Net interest income",
            "Interest earned on loans and investments minus interest paid to depositors and lenders. This 'spread' is a bank's core business.",
            f"For {name} in FY{fy} this was {money(m['value'])}{chg(m)}.{share}", "net_interest_income")
    if "noninterest_income" in M:
        m = M["noninterest_income"]
        add("Noninterest income",
            "Money made from fees and trading rather than lending: advisory and card fees, asset management, trading gains.",
            f"For {name} in FY{fy} this was {money(m['value'])}{chg(m)}.", "noninterest_income")
    if "provision_credit_losses" in M:
        m = M["provision_credit_losses"]
        tail = (" A negative number means it released reserves it no longer thinks it needs."
                if m["value"] < 0 else "")
        add("Provision for credit losses",
            "Money set aside this year for loans the company expects will not be paid back. It is charged as an expense before any loss actually happens.",
            f"For {name} in FY{fy} this was {money(m['value'])}, versus {money(m['prior'])} the year before.{tail}",
            "provision_credit_losses")
    if "efficiency_ratio" in R:
        r = R["efficiency_ratio"]
        add("Efficiency ratio",
            "Operating costs as a share of revenue. Lower is better: it shows how many cents the bank spends to earn a dollar.",
            f"{name} spent about {r['value']:.0f} cents for every dollar of revenue in FY{fy} ({pct(r['value'])}, versus {pct(r['prior'])} a year earlier).",
            "noninterest_expense")
    if "loan_to_deposit" in R:
        r = R["loan_to_deposit"]
        add("Loan-to-deposit ratio",
            "Loans divided by deposits. Under 100% means the bank lends out less than customers have deposited, leaving a cushion.",
            f"At the end of FY{fy}, {name} had lent out {pct(r['value'])} of its deposits (FY{fy - 1}: {pct(r['prior'])}).",
            "total_loans")
    if "roe" in R:
        r = R["roe"]
        basis = "average" if "average" in r["formula_plain"] else "year-end"
        add("Return on equity (ROE)",
            "Profit as a share of the money shareholders have invested in the business. It's a common way to judge how well a company uses its owners' money.",
            f"For {name} in FY{fy}, ROE was {pct(r['value'])} (net income over {basis} equity), versus {pct(r['prior'])} the year before.",
            "shareholders_equity")
    if "free_cash_flow" in M and "fcf_margin" in R:
        m, r = M["free_cash_flow"], R["fcf_margin"]
        add("Free cash flow",
            "Cash generated by the business after paying for equipment and software: money available for dividends, buybacks or acquisitions.",
            f"{name} generated {money(m['value'])} of free cash flow in FY{fy}, or {pct(r['value'])} of revenue.",
            "free_cash_flow")
    if "buybacks" in M:
        m = M["buybacks"]
        add("Share buybacks",
            "The company buying its own stock. Fewer shares outstanding means each remaining share owns a bigger slice of profits.",
            f"{name} spent {money(m['value'])} on buybacks in FY{fy}, versus {money(m['prior'])} the year before.",
            "buybacks")
    if "net_margin" in R:
        r = R["net_margin"]
        add("Net margin",
            "Net income divided by revenue: how much of each dollar of sales is left as profit after every cost and tax.",
            f"{name} kept {pct(r['value'])} of revenue as profit in FY{fy}, versus {pct(r['prior'])} the year before.",
            "net_income")
    if "dividends_per_share" in M:
        m = M["dividends_per_share"]
        add("Dividends per share",
            "Cash paid to shareholders for each share they own, usually quarterly.",
            f"{name} declared {per_share(m['value'])} per share in FY{fy}, versus {per_share(m['prior'])} the year before.",
            "dividends_per_share")
    if "eps_diluted" in M:
        m = M["eps_diluted"]
        add("Diluted EPS",
            "Profit per share, counting stock options and other securities that could turn into shares.",
            f"{name}'s diluted EPS was {per_share(m['value'])} in FY{fy}, versus {per_share(m['prior'])} the year before.",
            "eps_diluted")

    priority = {
        "Bank": ["Net interest income", "Provision for credit losses", "Efficiency ratio", "Loan-to-deposit ratio", "Return on equity (ROE)", "Noninterest income"],
        "Investment bank": ["Noninterest income", "Net interest income", "Efficiency ratio", "Return on equity (ROE)", "Provision for credit losses", "Diluted EPS"],
        "Payments": ["Free cash flow", "Net margin", "Share buybacks", "Return on equity (ROE)", "Diluted EPS", "Dividends per share"],
        "Card issuer": ["Net interest income", "Provision for credit losses", "Noninterest income", "Return on equity (ROE)", "Free cash flow", "Share buybacks"],
    }.get(sector, [])
    out.sort(key=lambda j: priority.index(j["term"]) if j["term"] in priority else 99)
    return out[:6]


# ---------------------------------------------------------------------------
# Template briefs
# ---------------------------------------------------------------------------

def _risk_theme_words(title: str) -> str:
    low = title.lower()
    themes = [("artificial intelligence|\\bai\\b|advanced technolog", "AI and new technology"), ("tariff|trade", "trade policy"),
              ("stablecoin|crypto|digital asset", "digital assets"), ("cyber", "cybersecurity"), ("climate", "climate"),
              ("fraud", "fraud"), ("workforce|employee|talent|immigration", "its workforce"), ("interconnected|third part|vendor|external part", "reliance on outside parties"),
              ("capital", "capital rules"), ("liquidity|funding|deposit", "funding"), ("compet", "competition"),
              ("regulat|supervis", "regulation"), ("litigation|investigation", "legal exposure"), ("mortgage", "mortgage banking"),
              ("credit", "credit")]
    for pat, word in themes:
        if re.search(pat, low):
            return word
    return ""


def _safe_title(t: str, limit: int = 110) -> str | None:
    if re.search(r"\d", t):
        return None  # keep stray numbers out of briefs; verifier would reject them
    t = t.strip().rstrip(".")
    return t if len(t) <= limit else t[:limit].rsplit(" ", 1)[0] + "…"


# Everyday names for metrics, used only in the Plain English brief.
PLAIN_LABELS = {
    "net_interest_income": "Earnings from lending (interest earned minus interest paid)",
    "noninterest_income": "Income from fees and trading",
    "noninterest_expense": "Operating costs",
    "total_assets": "Total assets (everything it owns)",
    "total_loans": "Loans (money lent out)",
    "shareholders_equity": "Shareholders' equity (the owners' stake)",
    "operating_cash_flow": "Cash from day-to-day business",
    "capex": "Spending on equipment and software",
}


def _plain_flag(f: dict, M: dict, R: dict) -> str | None:
    """A flag rewritten for the Plain English brief, or None to leave it out
    (because the summary already says it, or it is not a change)."""
    t = f["title"]
    if t in ("High return on equity", "Low return on equity", "Large share buybacks", "Generates a lot of cash",
             "Margins widened"):
        return None
    if t == "Profit slipped":
        n = M["net_income"]
        return f"Profit fell {abs(n['change_pct']):.1f}% to {money(n['value'])}, from {money(n['prior'])}."
    if t == "Margins narrowed":
        r = R["net_margin"]
        return f"Profit per dollar of revenue slipped from {r['prior']:.1f} cents to {r['value']:.1f} cents."
    if t in ("Got more efficient", "Costs grew faster than revenue"):
        r = R["efficiency_ratio"]
        way = "down" if r["value"] < r["prior"] else "up"
        return (f"It spent {r['value']:.1f} cents to earn each dollar of revenue, {way} from {r['prior']:.1f} cents"
                + (" (spending less per dollar is better)." if way == "down" else ": costs grew faster than revenue."))
    if t == "Reserves were released":
        p = M["provision_credit_losses"]
        return (f"It released {money(abs(p['value']))} it had set aside for loans that might go bad (a year earlier it set aside "
                f"{money(p['prior'])}). That boosted profit, and it may not happen again.")
    if t == "Setting aside more for bad loans":
        p, loans = M["provision_credit_losses"], M.get("total_loans")
        tail = (f", while its loans grew only {loans['change_pct']:.1f}%"
                if loans and loans.get("change_pct") is not None and "total_loans" in f["metric_keys"] else "")
        return (f"It set aside {money(p['value'])} for loans that may not be paid back, "
                f"{p['change_pct']:.1f}% more than a year earlier{tail}.")
    if t == "Fewer expected loan losses":
        p = M["provision_credit_losses"]
        return (f"It set aside {money(p['value'])} for loans that may not be paid back, "
                f"{abs(p['change_pct']):.1f}% less than a year earlier.")
    if t == "Cash conversion weakened":
        r = R["fcf_margin"]
        return (f"Spare cash fell to {r['value']:.1f} cents per dollar of revenue, "
                f"from {r['prior']:.1f} cents the year before.")
    if t == "Lending close to deposits":
        r = R["loan_to_deposit"]
        return f"It has lent out {pct(r['value'])} of what customers deposited, leaving a thinner cushion."
    return f["detail"]


def template_brief(c: dict) -> dict:
    tk, fy, pfy = c["ticker"], c["fiscal_year"], c["prior_fiscal_year"]
    short = SHORT_NAMES.get(tk, c["name"])
    M, R = _by(c["metrics"]), _by(c["ratios"])
    rc = c["risk_changes"]
    sector = c["sector"]

    rev, ni = M.get("revenue"), M.get("net_income")
    nm, roe, eff = R.get("net_margin"), R.get("roe"), R.get("efficiency_ratio")

    # ---------------- plain ----------------
    if ni and ni["change_pct"] is not None:
        if ni["value"] >= 0:
            headline = f"{short} made {money(ni['value'])} in profit in fiscal {fy}, {updown(ni['change_pct'])} from the year before"
        else:
            headline = f"{short} lost {money(abs(ni['value']))} in fiscal {fy}, {updown(ni['change_pct'])} from the year before"
    elif rev:
        headline = f"{short} brought in {money(rev['value'])} of revenue in fiscal {fy}"
    else:
        headline = f"{short}'s annual report for fiscal {fy}"

    ps: list[str] = []
    if rev:
        ps.append(f"Revenue, the total money it brought in, was {money(rev['value'])}, {updown(rev['change_pct'], 'up', 'down')} from fiscal {pfy}.")
    if nm:
        ps.append(f"For every dollar of revenue, {nm['value']:.1f} cents was left as profit, compared with {nm['prior']:.1f} cents the year before.")
    if "total_deposits" in M:
        d = M["total_deposits"]
        ps.append(f"Customers kept {money(d['value'])} on deposit with it, {updown(d['change_pct'], 'up', 'down')} over the year.")
    elif "free_cash_flow" in M:
        f = M["free_cash_flow"]
        ps.append(f"After paying for equipment and software, the business generated {money(f['value'])} in spare cash.")
    returns = []
    if "dividends_per_share" in M:
        returns.append(f"paid {per_share(M['dividends_per_share']['value'])} a share in dividends")
    if "buybacks" in M:
        returns.append(f"spent {money(M['buybacks']['value'])} buying back its own shares")
    if returns:
        ps.append("It " + " and ".join(returns) + ".")

    good = [f for f in c["flags"] if f["tone"] == "good"]
    watch = [f for f in c["flags"] if f["tone"] == "watch"]

    pw: list[str] = []  # what changed: the good news first, the worries go under "watch"
    used: set = {"revenue", "net_income", "total_deposits", "buybacks", "dividends_per_share", "free_cash_flow"}
    covered = set(used)  # already said in the headline or summary
    for f in good:
        if len(pw) >= 2:
            break
        if set(f["metric_keys"]) <= covered:
            continue
        line = _plain_flag(f, M, R)
        if line:
            pw.append(line)
            used.update(f["metric_keys"])
    for f in watch:  # don't repeat what the "watch" list will say
        used.update(f["metric_keys"])
    if len(pw) < 2:
        movers = [m for m in c["metrics"] if m["change_pct"] is not None and m["unit"] == "USD"
                  and m["key"] not in used and m["key"] in PLAIN_LABELS]
        movers.sort(key=lambda m: -abs(m["change_pct"]))
        for m in movers[: 2 - len(pw)]:
            verb = "grew" if m["change_pct"] > 0 else "fell"
            pw.append(f"{PLAIN_LABELS[m['key']]} {verb} {abs(m['change_pct']):.1f}% to {fmt_metric(m)}.")
    if rc.get("available"):
        n_new, n_rem = rc.get("new_total", len(rc["new"])), rc.get("removed_total", len(rc["removed"]))
        themes = [t for t in dict.fromkeys(_risk_theme_words(x["title"]) for x in rc["new"]) if t]
        if n_new or n_rem:
            def items(n):
                return f"{n} {'item' if n == 1 else 'items'}"
            lead = "Its list of risk factors (the risks it warns investors about)"
            if n_new and n_rem:
                s = f"{lead} added {items(n_new)} and dropped {n_rem}."
            elif n_new:
                s = f"{lead} added {items(n_new)} and dropped none."
            else:
                s = f"{lead} dropped {items(n_rem)} and added none."
            if themes:
                s += (f" The new one touches on {themes[0]}." if n_new == 1
                      else f" New ones touch on {', and '.join(themes[:2])}.")
            pw.append(s)
        else:
            pw.append("Its list of risk factors has the same headings as last year's report.")

    pwatch: list[str] = [x for x in (_plain_flag(f, M, R) for f in watch) if x][:2]
    if rc.get("available") and rc["new"]:
        pwatch.append(rc["new"][0]["plain"])
    if not pwatch:
        pwatch.append("The headline numbers didn't trip any of this page's warning checks this year. "
                      "Those checks are only a rough screen. The risk factors in the report show what management itself is worried about.")

    plain = {"headline": headline, "summary": ps[:5], "what_changed": pw[:4], "watch": pwatch[:3]}

    # ---------------- analyst ----------------
    bits = []
    if rev:
        bits.append(f"revenue {money(rev['value'])} ({pct(rev['change_pct'], True)})")
    if ni:
        bits.append(f"net income {money(ni['value'])} ({pct(ni['change_pct'], True)})")
    if roe:
        bits.append(f"ROE {pct(roe['value'])}")
    a_head = f"FY{fy}: " + ", ".join(bits) if bits else f"FY{fy} 10-K summary"

    asum: list[str] = []
    if "net_interest_income" in M and "noninterest_income" in M:
        n, x = M["net_interest_income"], M["noninterest_income"]
        asum.append(f"NII {money(n['value'])} ({pct(n['change_pct'], True)}); noninterest income {money(x['value'])} ({pct(x['change_pct'], True)}).")
    if "eps_diluted" in M:
        e = M["eps_diluted"]
        asum.append(f"Diluted EPS {per_share(e['value'])} vs {per_share(e['prior'])} ({pct(e['change_pct'], True)}).")
    if eff:
        asum.append(f"Efficiency ratio {pct(eff['value'])} vs {pct(eff['prior'])}; net margin {pct(nm['value'])} vs {pct(nm['prior'])}." if nm
                    else f"Efficiency ratio {pct(eff['value'])} vs {pct(eff['prior'])}.")
    elif nm:
        asum.append(f"Net margin {pct(nm['value'])} vs {pct(nm['prior'])}.")
    if "provision_credit_losses" in M:
        p = M["provision_credit_losses"]
        asum.append(f"Provision for credit losses {money(p['value'])} vs {money(p['prior'])}.")
    if "fcf_margin" in R:
        r = R["fcf_margin"]
        asum.append(f"FCF {money(M['free_cash_flow']['value'])}, FCF margin {pct(r['value'])} vs {pct(r['prior'])}.")
    if "loan_to_deposit" in R:
        r = R["loan_to_deposit"]
        asum.append(f"Loan-to-deposit {pct(r['value'])} vs {pct(r['prior'])}; deposits {money(M['total_deposits']['value'])}.")
    if roe:
        basis = "avg" if "average" in roe["formula_plain"] else "year-end"
        asum.append(f"ROE ({basis} equity) {pct(roe['value'])} vs {pct(roe['prior'])}.")
    if "buybacks" in M and ni:
        asum.append(f"Buybacks {money(M['buybacks']['value'])} vs net income {money(ni['value'])}.")

    aw: list[str] = []
    big = [m for m in c["metrics"] if m["change_pct"] is not None and m["unit"] == "USD"]
    big.sort(key=lambda m: -abs(m["change_pct"]))
    for m in big[:3]:
        aw.append(f"{m['label']}: {fmt_metric(m)} vs {fmt_metric(m, 'prior')} ({pct(m['change_pct'], True)}).")
    flips = [m for m in c["metrics"] if m["change_pct"] is None and m["prior"] is not None and m["unit"] == "USD"]
    for m in flips[:1]:
        aw.append(f"{m['label']} swung to {fmt_metric(m)} from {fmt_metric(m, 'prior')}.")
    if rc.get("available"):
        n_new, n_rem = rc.get("new_total", len(rc["new"])), rc.get("removed_total", len(rc["removed"]))
        if n_new or n_rem:
            line = f"Item 1A: {n_new} new and {n_rem} removed risk-factor headings vs the FY{pfy} 10-K"
            titles = [t for t in (_safe_title(x["title"]) for x in rc["new"][:1]) if t]
            line += f"; new: “{titles[0]}”." if titles else "."
        else:
            line = f"Item 1A: no new or removed risk-factor headings vs the FY{pfy} 10-K."
        aw.append(line)

    awatch = [f"{f['title']}: {f['detail'][:1].lower()}{f['detail'][1:]}" for f in c["flags"] if f["tone"] == "watch"][:3]
    if not awatch:
        awatch.append("No watch flags triggered by the scorecard rules this year.")

    analyst = {"headline": a_head, "summary": asum[:5], "what_changed": aw[:4], "watch": awatch[:3]}
    return {"plain": plain, "analyst": analyst}
