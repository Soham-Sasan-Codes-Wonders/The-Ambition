# 10-K, Decoded: data pipeline

Pick a bank or financial company and get its annual report (10-K) as a two-minute read.
This folder holds the Python pipeline that writes the data the page reads:

- `data/decoded/decoded-data.json`
- `data/decoded/decoded-data.js` (the same JSON as `window.DECODED_DATA = …;`, so the page also works from `file://`)

## What it does

For each ticker (default: JPM, BAC, WFC, GS, V, AXP):

1. **Finds the filings.** It looks up the CIK in `company_tickers.json`, then reads `data.sec.gov/submissions` for the two most recent 10-Ks and builds their sec.gov Archives URLs.
2. **Pulls the numbers from XBRL.** It reads `data.sec.gov/api/xbrl/companyfacts` and picks annual values (10-K, the fiscal year-end date, a ~12-month duration for income and cash-flow items) for the latest fiscal year and the one before. When a figure shows up in several filings, it uses the value from the latest 10-K. Each metric has a list of fallback concepts, because banks, card issuers and payment networks tag the same idea differently (for example `RevenuesNetOfInterestExpense`, `Revenues`, or `RevenueFromContractWithCustomerExcludingAssessedTax`). It records the concept it actually used, and each number links to the filing it came from. If nothing matches, the metric is left out rather than guessed.
3. **Computes ratios** such as net margin, ROE (on average equity when the earlier balance is available), efficiency ratio, loan-to-deposit ratio, FCF margin and revenue growth, along with a plain-English formula for each.
4. **Diffs the risk factors.** It downloads this year's and last year's 10-K HTML, finds Item 1A, pulls out the risk-factor headings (the bold or italic sentences), and fuzzy-matches them with `difflib` in three passes: the heading text, then the opening paragraph (to catch reworded headings), then the combined evidence. Headings that only appear this year are "new"; headings that only appear last year are "removed". When Item 1A points to the annual report exhibit (Wells Fargo does this), it reads Exhibit 13 instead. If the extraction doesn't look trustworthy, the output says `available: false` instead of publishing junk.
5. **Raises flags** using fixed rules: revenue and profit direction, margin change, shrinking deposits, provisions growing faster than loans, reserve releases, the efficiency ratio getting worse, buybacks compared with net income, FCF margin, and ROE.
6. **Explains jargon** with 4 to 6 terms per company. Each term has a generic definition plus a sentence built from that company's own numbers.
7. **Writes briefs** at two reading levels ("plain" and "analyst"), using a template or an AI provider.
8. **Verifies** every figure in the brief text (dollar amounts, percentages, point changes, per-share amounts, years, counts) against the computed data, allowing only for the rounding the shown digits imply. The result goes into `verification`.

`note` (the owner's own take) is always written as `null`. The pipeline never writes opinions in anyone's name.

## Why it's built this way

- **The numbers come from XBRL, not from a model.** Pasting a PDF into a chatbot gets you numbers that can't be checked. Here every figure comes from the SEC's structured data and links back to its filing.
- **The AI only narrates.** An AI provider sees only the computed JSON (metrics, ratios, flags, risk changes, one-liner) along with pre-formatted display strings. It is told to use only those numbers, as rounded, to add no new figures and to give no advice.
- **The verifier is the backstop.** If an AI brief contains a figure that doesn't trace back to the data, the pipeline retries once and tells the model which figures were wrong. If that also fails, it uses the template brief for that company. A refusal also falls back to the template, and the fallback is logged. `brief_provider` on each company records who actually wrote it.
- **Every company gets the same scorecard,** so any two can be compared side by side. Bank-only items (loans, efficiency ratio) and cash-flow items (payments and card companies only) are scoped by sector.

## Running it

```bash
pip install -r tools/annual-report-decoder/requirements.txt   # requests (+ bs4/lxml recommended)

export SEC_USER_AGENT="Your Name your.email@example.com"       # see note below

# Template briefs (deterministic, no AI, no keys)
python3 tools/annual-report-decoder/decode.py

# Choose tickers / output folder
python3 tools/annual-report-decoder/decode.py --tickers JPM V --out data/decoded

# Local model through any OpenAI-compatible server (LM Studio, etc.)
export LM_STUDIO_BASE_URL="https://your-host/v1"
export CF_ACCESS_CLIENT_ID=...      # optional, for a Cloudflare Access-protected host
export CF_ACCESS_CLIENT_SECRET=...
python3 tools/annual-report-decoder/decode.py --provider local [--model <id>]   # default: first model from GET /models

# Claude (official anthropic SDK, model claude-opus-5-5)
pip install anthropic
ant auth login            # or: export ANTHROPIC_API_KEY=...
python3 tools/annual-report-decoder/decode.py --provider claude

# Print the exact prompt/request for the first ticker without calling anything
python3 tools/annual-report-decoder/decode.py --provider claude --dry-run --tickers JPM
python3 tools/annual-report-decoder/decode.py --provider local  --dry-run --tickers V
```

Other flags: `--offline` uses only cached SEC responses, and `--skip-risk` skips the risk-factor diff to save time.

Template mode needs no AI packages. `anthropic` is imported only when `--provider claude` is used.

### SEC_USER_AGENT

SEC asks automated clients to identify themselves with a User-Agent that includes contact details, and it returns `403` to requests that don't. Set `SEC_USER_AGENT` to `"Name email"` before running. The built-in default, `TheAmbitionPortfolio-10K-Decoded/1.0 (set SEC_USER_AGENT to 'Name email')`, is often refused. The pipeline waits ~0.15 s between live requests (under SEC's 10 requests/second limit) and caches every raw response in `tools/annual-report-decoder/.cache/`, which is gitignored. Delete that folder to force a fresh download. Submissions and companyfacts are re-fetched after a day; filing documents are cached permanently.

## Files

| File | Role |
|---|---|
| `decode.py` | CLI, orchestration, contract validation, output writer |
| `sec.py` | Polite cached HTTP, ticker → CIK, 10-K filing list, filing URLs |
| `facts.py` | Metric specs and per-company concept fallbacks, fact picking, ratios |
| `risk.py` | Item 1A extraction (bs4 or stdlib parser), heading diff, Exhibit 13 fallback |
| `narrative.py` | Number formatting, one-liners, flags, jargon, template briefs |
| `providers.py` | Prompt, local (OpenAI-compatible) and Claude providers |
| `verify.py` | Figure extraction and checking against the data |

## Known limitations

- Some figures are tagged only with dimensions (for example Visa's per-class EPS) or with company-specific concepts (Wells Fargo's and American Express's total loans). The `companyfacts` API doesn't carry those, so those metrics are left out.
- Risk-factor headings are found from formatting. A filing that changes its layout or splits headings oddly can produce false "new"/"removed" items. Wholesale changes (over 60% unmatched) are suppressed as `available: false`.
- Visa's dividends per share are left out: its 10-K tags the quarterly rate ($0.67) with a full-year context and doesn't tag the annual total, so showing it would understate the year about fourfold (`COMPANY_SKIP` in `facts.py`).
- Bank operating cash flow is deliberately left out. It swings with trading and loan-sale balances and says little about profitability.
- This is an educational summary, not investment advice.
