"""Item 1A risk-factor extraction and year-over-year diff.

Approach
--------
1. Flatten the 10-K HTML into leaf text blocks, noting how much of each block
   is bold or italic (inline XBRL filings style headings with CSS, older ones
   use <b>/<i>).
2. Find the Item 1A section: the "Item 1A ... Risk Factors" marker followed by
   the longest stretch before "Item 1B" / "Item 2" (this skips the table of
   contents entry).
3. Risk-factor headings are the emphasised, sentence-length blocks inside it.
   Short emphasised blocks ("Credit Risk", "Part I") are category labels.
4. Normalise headings and fuzzy-match them across years with difflib. Unmatched
   current headings are "new"; unmatched prior headings are "removed".

If any step looks wrong (no section, too few headings) we return None and the
caller sets risk_changes.available = false rather than emitting junk.
"""

from __future__ import annotations

import difflib
import re
import sys
from dataclasses import dataclass, field

try:  # beautifulsoup4 is optional; fall back to the stdlib parser.
    from bs4 import BeautifulSoup  # type: ignore
    HAVE_BS4 = True
except ImportError:  # pragma: no cover
    HAVE_BS4 = False

from html.parser import HTMLParser

import sec

MIN_HEADINGS = 8          # fewer than this and we don't trust the extraction
MATCH_THRESHOLD = 0.72    # difflib ratio at which two headings are "the same"
MAX_ITEMS = 6


@dataclass
class Block:
    text: str
    bold: float
    italic: float
    lead: str = ""   # leading emphasised run (inline run-in headings)


@dataclass
class Heading:
    title: str
    body: str = ""
    norm: str = ""
    category: str = ""
    order: int = 0
    words: set = field(default_factory=set)


# ---------------------------------------------------------------------------
# HTML -> blocks
# ---------------------------------------------------------------------------

LEAF_TAGS = {"p", "div", "td", "li", "h1", "h2", "h3", "h4", "h5", "h6"}
BLOCK_CHILDREN = {"p", "div", "table", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6"}


def _style_flags(style: str) -> tuple[bool, bool]:
    s = (style or "").replace(" ", "").lower()
    bold = bool(re.search(r"font-weight:(bold|bolder|[6-9]00)", s))
    italic = "font-style:italic" in s or "font-style:oblique" in s
    return bold, italic


def _norm_ws(t: str) -> str:
    return " ".join(t.replace("\xa0", " ").split())


def _smart_join(parts) -> str:
    """Join text nodes; add a space only where two words would otherwise fuse.

    Inline XBRL often splits words/punctuation across <span>s with no
    whitespace between them, so neither "" nor " " joins are right."""
    out = ""
    for p in parts:
        p = str(p)
        if out and p and out[-1].isalnum() and p[0].isalnum():
            out += " "
        out += p
    return out


def _blocks_bs4(html: str) -> list[Block]:
    try:
        soup = BeautifulSoup(html, "lxml")
    except Exception:  # noqa: BLE001 - lxml missing
        soup = BeautifulSoup(html, "html.parser")
    for t in soup(["script", "style", "head"]):
        t.decompose()
    for t in soup.find_all(style=re.compile(r"display:\s*none", re.I)):
        t.decompose()
    for t in soup.find_all(re.compile(r"^ix:header$", re.I)):
        t.decompose()

    blocks: list[Block] = []
    for el in soup.find_all(LEAF_TAGS):
        if el.find(BLOCK_CHILDREN):
            continue
        text = _norm_ws(_smart_join(el.find_all(string=True)))
        if not text:
            continue
        b_chars = i_chars = tot = 0
        lead_parts: list[str] = []
        lead_open = True
        for node in el.find_all(string=True):
            s = node.strip()
            if not s:
                continue
            n = len(s)
            tot += n
            bold = italic = False
            for anc in node.parents:
                if anc is el.parent:
                    break
                name = (anc.name or "").lower()
                if name in ("b", "strong"):
                    bold = True
                if name in ("i", "em"):
                    italic = True
                fb, fi = _style_flags(anc.get("style", "") if hasattr(anc, "get") else "")
                bold |= fb
                italic |= fi
            if bold:
                b_chars += n
            if italic:
                i_chars += n
            if lead_open:
                if bold or italic:
                    lead_parts.append(str(node))
                else:
                    lead_open = False
        tot = tot or 1
        blocks.append(Block(text, b_chars / tot, i_chars / tot, _norm_ws(_smart_join(lead_parts))))
    return blocks


class _StdlibBlocks(HTMLParser):
    """Minimal fallback: track bold/italic via tags and inline styles."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, bool, bool]] = []
        self.blocks: list[Block] = []
        self.cur: list[tuple[str, bool, bool]] = []
        self.skip = 0

    def _flush(self):
        text = _norm_ws("".join(t for t, _, _ in self.cur))
        if text:
            tot = sum(len(t.strip()) for t, _, _ in self.cur) or 1
            b = sum(len(t.strip()) for t, bb, _ in self.cur if bb) / tot
            i = sum(len(t.strip()) for t, _, ii in self.cur if ii) / tot
            self.blocks.append(Block(text, b, i))
        self.cur = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("script", "style") or re.search(r"display:\s*none", a.get("style", "") or "", re.I):
            self.skip += 1
        if tag in LEAF_TAGS or tag in ("br", "tr"):
            self._flush()
        fb, fi = _style_flags(a.get("style", ""))
        pb = any(x[1] for x in self.stack)
        pi = any(x[2] for x in self.stack)
        self.stack.append((tag, pb or fb or tag in ("b", "strong"), pi or fi or tag in ("i", "em")))

    def handle_endtag(self, tag):
        if tag in LEAF_TAGS:
            self._flush()
        for k in range(len(self.stack) - 1, -1, -1):
            if self.stack[k][0] == tag:
                if tag in ("script", "style") and self.skip:
                    self.skip -= 1
                del self.stack[k:]
                break

    def handle_data(self, data):
        if self.skip:
            return
        b = any(x[1] for x in self.stack)
        i = any(x[2] for x in self.stack)
        self.cur.append((data, b, i))


def html_blocks(html: str) -> list[Block]:
    if HAVE_BS4:
        return _blocks_bs4(html)
    p = _StdlibBlocks()
    p.feed(html)
    p._flush()
    return p.blocks


# ---------------------------------------------------------------------------
# Section + headings
# ---------------------------------------------------------------------------

START_RE = re.compile(r"^(part\s+i\W+)?item\s*1a\b\W*(risk\s+factors)?", re.I)
START_ALT_RE = re.compile(r"^risk\s+factors\.?$", re.I)
END_RE = re.compile(r"^(part\s+i\W+)?item\s*(1b|1c|2)\b", re.I)
END_ALT_RE = re.compile(r"^(unresolved\s+staff\s+comments|cybersecurity|properties)\.?$", re.I)
NOISE_RE = re.compile(r"^(part\s+[iv]+|table of contents|summary|risk factors?( summary)?|\d+|page \d+|"
                      r"item\s*1a.*|.*\|\s*\d+)$", re.I)
INCORP_RE = re.compile(r"(incorporated\s+(herein\s+)?by\s+reference|is\s+set\s+forth\s+(in|under)|"
                       r"see\s+(the\s+)?.{0,40}risk factors|refer to)", re.I)


def find_section(blocks: list[Block]) -> tuple[int, int] | None:
    starts = [i for i, b in enumerate(blocks)
              if len(b.text) < 120 and (START_RE.match(b.text) or START_ALT_RE.match(b.text))]
    best = None
    for s in starts:
        e = None
        for j in range(s + 1, min(len(blocks), s + 6000)):
            t = blocks[j].text
            if len(t) < 120 and (END_RE.match(t) or (END_ALT_RE.match(t) and blocks[j].bold > 0.5)):
                e = j
                break
        if e is None:
            continue
        span = sum(len(blocks[k].text) for k in range(s, e))
        if best is None or span > best[2]:
            best = (s, e, span)
    if not best or best[2] < 5000:
        return None
    return best[0], best[1]


def _is_emph(b: Block) -> bool:
    return b.bold >= 0.6 or b.italic >= 0.6


def normalise(t: str) -> str:
    t = t.lower().replace("’", "'").replace("‘", "'")
    t = re.sub(r"^[\W\d]+", "", t)
    t = re.sub(r"[^a-z0-9' ]+", " ", t)
    return " ".join(t.split())


BOILER_RE = re.compile(r"(summary is subject|set forth below|following discussion|should not consider|"
                       r"risk factors \(continued\)|the following (terms|is a summary)|"
                       r"are not the only risks|could also impair)", re.I)


def _looks_like_label(t: str) -> bool:
    """Category labels: no sentence punctuation and Title/UPPER case."""
    t = t.strip()
    if t.endswith((".", "?", "!")):
        return False
    if t.isupper():
        return True
    words = [w for w in re.findall(r"[A-Za-z][A-Za-z'’-]*", t)]
    if not words:
        return True
    small = {"and", "or", "of", "the", "to", "in", "for", "on", "a", "an", "with", "by", "&"}
    caps = sum(1 for w in words if w[0].isupper() or w.lower() in small)
    return caps / len(words) >= 0.85


def extract_headings(blocks: list[Block], start: int, end: int) -> list[Heading]:
    heads: list[Heading] = []
    category = ""
    cur: Heading | None = None
    for k in range(start + 1, end):
        b = blocks[k]
        t = b.text
        if NOISE_RE.match(t) or BOILER_RE.search(t[:200]):
            continue
        title, rest = None, ""
        if _is_emph(b) and not t.startswith("•"):
            if len(t) < 40 or _looks_like_label(t):
                if len(t) <= 120:
                    category = t.rstrip(".:")
                continue
            if len(t) <= 600:
                title = t
        elif len(b.lead) >= 40 and b.lead.rstrip().endswith((".", "?", "!")) and not t.startswith("•"):
            title, rest = b.lead, t[len(b.lead):].strip()
        if title:
            # Some filings split a heading across two emphasised blocks; join them.
            if cur is not None and not cur.body and not cur.title.rstrip().endswith((".", "?", "!", ":")):
                cur.title = f"{cur.title} {title}"
                cur.body = rest
                continue
            cur = Heading(title=title, body=rest, category=category, order=len(heads))
            heads.append(cur)
        elif cur is not None and len(cur.body) < 1200:
            cur.body = (cur.body + " " + t).strip()
    for h in heads:
        h.norm = normalise(h.title)
        h.words = set(h.norm.split())
    return [h for h in heads if len(h.title) <= 500]


def headings_from_html(html: str) -> tuple[list[Heading], str]:
    blocks = html_blocks(html)
    sec_range = find_section(blocks)
    if not sec_range:
        return [], "no Item 1A section found"
    s, e = sec_range
    heads = extract_headings(blocks, s, e)
    if len(heads) < MIN_HEADINGS:
        body = " ".join(b.text for b in blocks[s:e])[:3000]
        if INCORP_RE.search(body):
            return [], "Item 1A incorporates risk factors by reference"
        return [], f"only {len(heads)} headings found in Item 1A"
    return heads, "ok"


# ---------------------------------------------------------------------------
# Exhibit 13 fallback (annual report incorporated by reference)
# ---------------------------------------------------------------------------

def exhibit13_urls(filing: dict) -> list[str]:
    """Parse the filing index page for EX-13 documents."""
    try:
        idx = sec.fetch(filing["index_url"], max_age_days=None)
    except Exception as exc:  # noqa: BLE001
        print(f"  ! index fetch failed: {exc}", file=sys.stderr)
        return []
    urls = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", idx, flags=re.S | re.I):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, flags=re.S | re.I)
        if len(cells) < 4:
            continue
        doc_type = re.sub(r"<[^>]+>", "", cells[3]).strip().upper()
        m = re.search(r'href="([^"]+\.htm[l]?)"', row, flags=re.I)
        if m and doc_type.startswith("EX-13"):
            href = m.group(1)
            if href.startswith("/ix?doc="):
                href = href[len("/ix?doc="):]
            urls.append("https://www.sec.gov" + href if href.startswith("/") else href)
    return urls


def headings_for_filing(filing: dict) -> tuple[list[Heading], str, str]:
    """Returns (headings, status, source_url)."""
    html = sec.fetch(filing["url"], max_age_days=None)
    heads, status = headings_from_html(html)
    if heads:
        return heads, status, filing["url"]
    tried = [status]
    for url in exhibit13_urls(filing):
        try:
            ex = sec.fetch(url, max_age_days=None)
        except Exception as exc:  # noqa: BLE001
            tried.append(f"EX-13 fetch failed: {exc}")
            continue
        h2, st2 = headings_from_html(ex)
        if not h2:
            # Annual reports often have a "Risk Factors" section without "Item 1A".
            h2, st2 = _headings_loose(ex)
        if h2:
            return h2, f"ok (from exhibit 13; main doc: {status})", url
        tried.append(f"EX-13: {st2}")
    return [], "; ".join(tried), filing["url"]


def _headings_loose(html: str) -> tuple[list[Heading], str]:
    blocks = html_blocks(html)
    starts = [i for i, b in enumerate(blocks) if START_ALT_RE.match(b.text) and _is_emph(b)]
    best: list[Heading] = []
    for s in starts:
        e = s + 1
        while e < len(blocks) and e < s + 4000:
            b = blocks[e]
            # stop at the next big all-caps/emphasised section title
            if (e > s + 20 and _is_emph(b) and len(b.text) < 80 and _looks_like_label(b.text)
                    and "risk" not in b.text.lower()):
                break
            e += 1
        hs = extract_headings(blocks, s, e)
        if len(hs) > len(best):
            best = hs
    if len(best) < MIN_HEADINGS:
        return [], "no usable Risk Factors section in exhibit"
    return best, "ok"


# ---------------------------------------------------------------------------
# Diff
# ---------------------------------------------------------------------------

def _similarity(a: Heading, b: Heading) -> float:
    r = difflib.SequenceMatcher(None, a.norm, b.norm, autojunk=False).ratio()
    if a.words and b.words:
        j = len(a.words & b.words) / len(a.words | b.words)
        r = max(r, j * 1.05)
    return r


STOPWORDS = set("the a an and or of to in its it could be by for with on as from that this may can our we is "
                "are any such which have has been if not more other their including".split())


def _content_words(h: Heading) -> set:
    return {w for w in h.words if w not in STOPWORDS and len(w) > 2}


def match(current: list[Heading], prior: list[Heading]) -> tuple[list[Heading], list[Heading]]:
    """Greedy best-first matching; returns (new, removed)."""
    pairs = []
    for i, c in enumerate(current):
        for j, p in enumerate(prior):
            # cheap prefilter
            if c.words and p.words and not (c.words & p.words):
                continue
            s = _similarity(c, p)
            if s >= MATCH_THRESHOLD * 0.85:
                pairs.append((s, i, j))
    pairs.sort(reverse=True)
    used_c, used_p = set(), set()
    for s, i, j in pairs:
        if s < MATCH_THRESHOLD or i in used_c or j in used_p:
            continue
        used_c.add(i)
        used_p.add(j)
    # Second pass: a heading that was merely re-worded usually keeps much of
    # its opening paragraph. Pair leftovers whose bodies are very similar.
    body_pairs = []
    for i, c in enumerate(current):
        if i in used_c or not c.body:
            continue
        cb = normalise(c.body)[:600]
        for j, p in enumerate(prior):
            if j in used_p or not p.body:
                continue
            pb = normalise(p.body)[:600]
            sm = difflib.SequenceMatcher(None, cb, pb, autojunk=False)
            if sm.real_quick_ratio() < 0.5 or sm.quick_ratio() < 0.5:
                continue
            r = sm.ratio()
            if r >= 0.55:
                body_pairs.append((r, i, j))
    body_pairs.sort(reverse=True)
    reworded = 0
    for r, i, j in body_pairs:
        if i in used_c or j in used_p:
            continue
        used_c.add(i)
        used_p.add(j)
        reworded += 1
    # Third pass: combined evidence (heading similarity + opening-paragraph
    # similarity + shared content words). Calibrated on JPM/V re-wordings.
    combo = []
    for i, c in enumerate(current):
        if i in used_c:
            continue
        cb = normalise(c.body)[:600]
        cw = _content_words(c)
        for j, p in enumerate(prior):
            if j in used_p:
                continue
            pw = _content_words(p)
            jac = len(cw & pw) / max(1, len(cw | pw))
            bs = difflib.SequenceMatcher(None, cb, normalise(p.body)[:600], autojunk=False).ratio() if cb and p.body else 0.0
            score = _similarity(c, p) + bs + jac
            if score >= 1.1:
                combo.append((score, i, j))
    combo.sort(reverse=True)
    for _, i, j in combo:
        if i in used_c or j in used_p:
            continue
        used_c.add(i)
        used_p.add(j)
        reworded += 1
    new = [c for i, c in enumerate(current) if i not in used_c]
    removed = [p for j, p in enumerate(prior) if j not in used_p]
    match.reworded = reworded  # type: ignore[attr-defined]
    return new, removed


SUBSTANCE_WORDS = {
    "tariff", "tariffs", "artificial", "intelligence", "ai", "cyber", "cybersecurity", "climate", "geopolitical",
    "war", "conflict", "stablecoin", "stablecoins", "digital", "crypto", "regulation", "regulatory", "capital",
    "liquidity", "credit", "interest", "rates", "deposit", "deposits", "litigation", "fraud", "sanctions",
    "government", "shutdown", "inflation", "recession", "consumer", "privacy", "data", "competition", "fintech",
    "concentration", "commercial", "real", "estate", "pandemic", "tax", "election", "debt", "ceiling",
}


def _substance(h: Heading) -> float:
    score = len(h.words & SUBSTANCE_WORDS) * 2 + min(len(h.title), 250) / 50
    return score


PLAIN_THEMES = [
    (r"artificial intelligence|\bai\b|machine learning", "Artificial intelligence is now named as a risk: relying on AI, or rivals using it better, could hurt results."),
    (r"tariff|trade polic|trade war", "Trade policy and tariffs are now called out, which can slow the economy and the spending that flows through the company."),
    (r"stablecoin|digital asset|crypto|blockchain|tokeni", "New forms of money (stablecoins, crypto, tokenized assets) are flagged as a competitive or regulatory threat."),
    (r"cyber|hack|ransomware|information security", "Cyberattacks are highlighted, which could disrupt service, leak customer data and bring fines."),
    (r"climate|environmental|esg|sustainab|weather", "Climate and extreme weather are highlighted, through physical damage, new rules or pressure on clients."),
    (r"geopolit|\bwar\b|hostilit|conflict|sanction", "Geopolitical tension and conflict are flagged, which can shake markets and disrupt operations in some countries."),
    (r"fraud|financial crime|money launder", "Fraud is flagged as both a direct cost and a source of regulatory trouble."),
    (r"conduct|misconduct", "Employee misconduct is flagged: one bad actor can lead to lawsuits, fines and lost trust."),
    (r"\bdata\b", "Data quality is flagged: bad or incomplete data can lead to poor decisions and compliance failures."),
    (r"credit rating|downgrade", "A credit-rating downgrade is flagged, which would make borrowing more expensive."),
    (r"resolution plan|living will", "Rules on the company's 'living will' (its plan for failing safely) are flagged as a possible extra cost."),
    (r"interest rate|monetary polic|federal reserve", "Interest-rate moves are flagged, which change what the company earns on loans and pays on deposits."),
    (r"liquidity|funding|deposit", "Access to cash and funding is flagged: if depositors or lenders pull back, the company could be squeezed."),
    (r"capital", "Capital rules are flagged, which can limit how much the company lends or returns to shareholders."),
    (r"mortgage", "Mortgage-related risk is called out, tied to interest rates and the housing market."),
    (r"credit|borrower|default|loan", "Credit risk is called out: if borrowers fall behind, losses on loans could rise."),
    (r"litigation|legal proceed|investigation|enforcement", "Lawsuits and investigations are flagged, which can lead to fines, settlements and reputational harm."),
    (r"compet|fintech|disintermed", "Competition is flagged, including from newer technology firms that may face lighter rules."),
    (r"employee|talent|personnel|people|workforce|key executive|immigration", "Keeping skilled people is flagged as a risk to running the business well."),
    (r"third part|vendor|outsourc|supplier|partner|external part|interconnect", "Reliance on outside partners is flagged: a failure at a partner could become the company's problem."),
    (r"reput", "Reputation is flagged: losing public trust could cost the company customers and business."),
    (r"econom|recession|inflation|market condition", "A weaker economy or market turmoil is flagged as a direct hit to results."),
    (r"\btax", "Tax changes are flagged as something that could raise costs or change how products are priced."),
    (r"operational|system|technolog|outage|disruption", "Breakdowns in operations or technology are flagged as a risk to day-to-day service."),
    (r"regulat|supervis|\blaw|legislat|government|fees|polic", "Changing laws and regulators' demands are called out, which can raise costs or limit what the company may do."),
]


def plain_sentence(title: str) -> str:
    low = title.lower()
    for pat, sentence in PLAIN_THEMES:
        if re.search(pat, low):
            return sentence
    return "This is a newly worded risk the company chose to call out this year; read the excerpt for specifics."


def _excerpt(text: str, limit: int = 300) -> str:
    text = _norm_ws(re.sub(r"\s*•\s*", " • ", text))
    if len(text) <= limit:
        return text
    cut = text[:limit - 1]
    sp = cut.rfind(" ")
    return (cut[:sp] if sp > 200 else cut).rstrip(",;: ") + "…"


def diff_filings(current_filing: dict, prior_filing: dict | None) -> dict:
    unavailable = {"available": False, "current_count": 0, "prior_count": 0, "new": [], "removed": []}
    if not prior_filing:
        unavailable["reason"] = "no prior 10-K"
        return unavailable
    cur, st_c, src_c = headings_for_filing(current_filing)
    pri, st_p, src_p = headings_for_filing(prior_filing)
    if not cur or not pri:
        unavailable["reason"] = f"current: {st_c} | prior: {st_p}"
        unavailable["current_count"] = len(cur)
        unavailable["prior_count"] = len(pri)
        return unavailable

    new, removed = match(cur, pri)
    # A diff where most headings "changed" means the extraction or the filing's
    # structure shifted, not the risks; don't publish it.
    if len(new) > 0.6 * len(cur) or len(removed) > 0.6 * len(pri):
        unavailable.update(current_count=len(cur), prior_count=len(pri),
                           reason=f"headings changed wholesale ({len(new)} new / {len(removed)} removed); structure likely changed")
        return unavailable

    new_sorted = sorted(new, key=_substance, reverse=True)[:MAX_ITEMS]
    removed_sorted = sorted(removed, key=_substance, reverse=True)[:MAX_ITEMS]
    return {
        "available": True,
        "current_count": len(cur),
        "prior_count": len(pri),
        "new_total": len(new),
        "removed_total": len(removed),
        "reworded_total": getattr(match, "reworded", 0),
        "source_url": src_c,
        "prior_source_url": src_p,
        "new": [{"title": h.title, "excerpt": _excerpt(h.body or h.title), "plain": plain_sentence(h.title),
                 "category": h.category or None} for h in new_sorted],
        "removed": [{"title": h.title} for h in removed_sorted],
    }
