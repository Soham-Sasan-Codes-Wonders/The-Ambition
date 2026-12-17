/* 10-K, Decoded — front end.
   Numbers come from data/decoded/decoded-data.js (SEC XBRL, see the data contract);
   this file only formats and renders them. Pure render helpers are exported for
   Node so they can be tested without a browser. */
(function (root) {
    "use strict";

    // Same proxy host the portfolio assistant uses (js/portfolio-assistant.js).
    const API_BASE = (root && root.DECODED_API_BASE) || "https://ambition-proxy-server.onrender.com";
    const HEALTH_TIMEOUT_MS = 4000;
    const LIVE_TIMEOUT_MS = 120000;

    // Metrics where a rise is usually a cost or a risk rather than good news.
    const LOWER_IS_BETTER = new Set(["provision_credit_losses", "noninterest_expense", "efficiency_ratio", "loan_to_deposit"]);
    // Metrics where direction carries no good/bad meaning on its own.
    const NEUTRAL = new Set(["capex", "total_assets", "total_loans", "buybacks", "dividends_per_share"]);

    // Plain-English labels (Analyst level uses the label from the data file).
    const PLAIN_LABELS = {
        revenue: "Money coming in",
        net_income: "Profit",
        eps_diluted: "Profit per share",
        net_interest_income: "Interest earned minus interest paid",
        noninterest_income: "Fees and other income",
        provision_credit_losses: "Set aside for bad loans",
        noninterest_expense: "Operating costs",
        total_assets: "Everything it owns",
        total_deposits: "Customer deposits",
        total_loans: "Loans made",
        shareholders_equity: "Owners' stake (equity)",
        operating_cash_flow: "Cash from the business",
        capex: "Spent on equipment & tech",
        free_cash_flow: "Cash left over",
        dividends_per_share: "Dividend per share",
        buybacks: "Shares bought back",
        net_margin: "Profit per $1 of revenue",
        roe: "Profit on owners' money",
        efficiency_ratio: "Cost per $1 of revenue",
        loan_to_deposit: "Loans vs. deposits",
        fcf_margin: "Cash left per $1 of revenue",
        revenue_growth: "Revenue growth"
    };

    const SECTION_TITLES = {
        plain: { summary: "The short version", what_changed: "What changed", watch: "What to watch" },
        analyst: { summary: "Summary", what_changed: "What changed", watch: "What to watch" }
    };

    /* ---------- pure helpers ---------- */

    function escapeHtml(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    // Only allow absolute https links (data from the live proxy is treated as untrusted).
    function safeUrl(url) {
        return typeof url === "string" && /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : "";
    }

    function isNum(v) {
        return typeof v === "number" && Number.isFinite(v);
    }

    function formatMoney(value) {
        const abs = Math.abs(value);
        const sign = value < 0 ? "−" : "";
        if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
        if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
        if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
        if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
        return `${sign}$${abs.toFixed(0)}`;
    }

    function formatCount(value) {
        const abs = Math.abs(value);
        const sign = value < 0 ? "−" : "";
        if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
        if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
        return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
    }

    function formatValue(value, unit) {
        if (!isNum(value)) return "—";
        switch (unit) {
            case "USD": return formatMoney(value);
            case "USD/share": return `${value < 0 ? "−" : ""}$${Math.abs(value).toFixed(2)}`;
            case "shares": return `${formatCount(value)} shares`;
            case "pct": return `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
            default: return formatCount(value);
        }
    }

    // Returns { pct, points } describing the year-over-year move, or null.
    function computeChange(item) {
        if (!item || !isNum(item.value) || !isNum(item.prior)) return null;
        if (item.unit === "pct") {
            return { kind: "points", amount: item.value - item.prior };
        }
        if (isNum(item.change_pct)) return { kind: "pct", amount: item.change_pct };
        // Sign flip (e.g. a reserve build turning into a release): a % change is meaningless.
        if ((item.value < 0) !== (item.prior < 0)) return { kind: "flip", amount: item.value - item.prior };
        if (item.prior === 0) return null;
        return { kind: "pct", amount: ((item.value - item.prior) / Math.abs(item.prior)) * 100 };
    }

    // tone: "good" | "watch" | "neutral"; text is screen-reader friendly and visible.
    function describeChange(item) {
        const change = computeChange(item);
        if (!change) return { arrow: "", text: "No prior-year figure", tone: "neutral", short: "n/a" };
        const amount = change.amount;
        if (change.kind === "flip") {
            const upFlip = amount > 0;
            let flipTone = "neutral";
            if (!NEUTRAL.has(item.key)) flipTone = (LOWER_IS_BETTER.has(item.key) ? !upFlip : upFlip) ? "good" : "watch";
            return {
                arrow: upFlip ? "▲" : "▼",
                text: `Swung from ${formatValue(item.prior, item.unit)} to ${formatValue(item.value, item.unit)}; a percentage change isn't meaningful`,
                tone: flipTone,
                short: "sign flip"
            };
        }
        const rounded = Math.abs(amount) < 0.05 ? 0 : amount;
        const unitText = change.kind === "points" ? " pts" : "%";
        if (rounded === 0) return { arrow: "■", text: "Flat vs. prior year", tone: "neutral", short: `0.0${unitText}` };
        const up = rounded > 0;
        const short = `${up ? "+" : "−"}${Math.abs(rounded).toFixed(1)}${unitText}`;
        let tone = "neutral";
        if (!NEUTRAL.has(item.key)) {
            const good = LOWER_IS_BETTER.has(item.key) ? !up : up;
            tone = good ? "good" : "watch";
        }
        return {
            arrow: up ? "▲" : "▼",
            text: `${up ? "Up" : "Down"} ${Math.abs(rounded).toFixed(1)}${change.kind === "points" ? " percentage points" : "%"} vs. prior year`,
            tone,
            short
        };
    }

    function labelFor(item, level) {
        if (level === "plain" && PLAIN_LABELS[item.key]) return PLAIN_LABELS[item.key];
        return item.label || item.key;
    }

    // Who wrote this company's brief: per-company fields (pipeline: brief_provider,
    // live proxy: provider) win over the file-level provider.
    function companyProvider(company, fallback) {
        return (company && (company.brief_provider || company.provider)) || fallback || "";
    }

    function providerLabel(provider) {
        const p = String(provider || "");
        if (!p || p === "template") return "a rule-based template (no AI brief yet)";
        if (p.startsWith("local:")) return `a local AI model (${p.slice(6)}) running on my own hardware`;
        if (p.startsWith("claude:")) return `Claude (${p.slice(7)})`;
        return p;
    }

    function formatDate(iso) {
        if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ? String(iso) : "";
        const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        return `${months[m - 1]} ${d}, ${y}`;
    }

    function escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    /* Wraps jargon terms in text with <button class="dx-term">. `seen` is a Set shared
       across one rendered brief so each term is only wrapped once (less visual noise).
       Returns escaped HTML. */
    function wrapJargon(text, jargon, ticker, seen) {
        const raw = String(text == null ? "" : text);
        const terms = [];
        (jargon || []).forEach((j, idx) => {
            const full = String(j && j.term || "").trim();
            if (full.length < 2) return;
            terms.push({ term: full, idx });
            // "Return on equity (ROE)" should also match "Return on equity" and "ROE".
            const m = /^(.*\S)\s*\(([^)]+)\)$/.exec(full);
            if (m) {
                terms.push({ term: m[1], idx });
                if (m[2].length > 1) terms.push({ term: m[2], idx, exactCase: true });
            }
        });
        terms.sort((a, b) => b.term.length - a.term.length);
        if (!terms.length) return escapeHtml(raw);
        // No lookbehind (unsupported in older Safari): capture the boundary character instead.
        const pattern = new RegExp(`(^|[^A-Za-z0-9])(${terms.map((t) => escapeRegExp(t.term)).join("|")})(?![A-Za-z0-9])`, "gi");
        let out = "";
        let last = 0;
        let match;
        while ((match = pattern.exec(raw)) !== null) {
            const word = match[2];
            const start = match.index + match[1].length;
            const found = terms.find((t) => (t.exactCase ? t.term === word : t.term.toLowerCase() === word.toLowerCase()));
            out += escapeHtml(raw.slice(last, start));
            if (found && !(seen && seen.has(found.idx))) {
                if (seen) seen.add(found.idx);
                out += termButton(word, ticker, found.idx);
            } else {
                out += escapeHtml(word);
            }
            last = start + word.length;
        }
        out += escapeHtml(raw.slice(last));
        return out;
    }

    function termButton(label, ticker, idx) {
        return `<button type="button" class="dx-term" data-ticker="${escapeHtml(ticker)}" data-term="${idx}" aria-expanded="false" aria-haspopup="dialog">${escapeHtml(label)}</button>`;
    }

    function barsSvg(item) {
        if (!isNum(item.value) || !isNum(item.prior)) return "";
        const max = Math.max(Math.abs(item.value), Math.abs(item.prior)) || 1;
        const w = (v) => Math.max(2, (Math.abs(v) / max) * 100).toFixed(1);
        return `<svg class="dx-bars" viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true" focusable="false">` +
            `<rect class="dx-bar-prior" x="0" y="1" width="${w(item.prior)}" height="5"></rect>` +
            `<rect class="dx-bar-current" x="0" y="8" width="${w(item.value)}" height="5"></rect></svg>`;
    }

    function renderList(items, jargon, ticker, seen) {
        const list = (items || []).filter((t) => t != null && String(t).trim());
        if (!list.length) return "";
        return `<ul class="dx-list">${list.map((t) => `<li>${wrapJargon(t, jargon, ticker, seen)}</li>`).join("")}</ul>`;
    }

    function renderBrief(company, level) {
        const brief = (company.brief && (company.brief[level] || company.brief.plain || company.brief.analyst)) || null;
        if (!brief) return `<p class="dx-muted">No brief has been written for this filing yet.</p>`;
        const seen = new Set();
        const titles = SECTION_TITLES[level] || SECTION_TITLES.plain;
        const block = (key, cls) => {
            const body = renderList(brief[key], company.jargon, company.ticker, seen);
            return body ? `<div class="dx-brief-block ${cls}"><h4>${titles[key]}</h4>${body}</div>` : "";
        };
        return `<h3 class="dx-headline">${wrapJargon(brief.headline || "", company.jargon, company.ticker, seen)}</h3>` +
            `<div class="dx-brief-grid">${block("summary", "dx-brief-summary")}${block("what_changed", "dx-brief-changed")}${block("watch", "dx-brief-watch")}</div>`;
    }

    function metricCard(item, level, kind, filingUrl) {
        const change = describeChange(item);
        const label = labelFor(item, level);
        const prevFy = isNum(item.fy) ? item.fy - 1 : null;
        const priorLabel = prevFy ? `FY${prevFy}` : "Prior year";
        const source = safeUrl(item.source_url) || safeUrl(filingUrl);
        const concept = item.concept ? `XBRL concept: ${item.concept}${item.concept === "derived" ? " (calculated from other reported figures)" : ""}` : "";
        let extra = "";
        if (kind === "ratio" && item.formula_plain) {
            extra = `<details class="dx-formula"><summary>How it's calculated</summary><p>${escapeHtml(item.formula_plain)}</p></details>`;
        } else if (source) {
            extra = `<a class="dx-source" href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(concept)}" aria-label="Source filing for ${escapeHtml(label)} (opens sec.gov)">source</a>`;
        }
        const titleAttr = kind === "ratio" ? (item.formula_plain || "") : concept;
        return `<li class="dx-metric" data-key="${escapeHtml(item.key)}">` +
            `<span class="dx-metric-label" title="${escapeHtml(titleAttr)}">${escapeHtml(label)}</span>` +
            `<span class="dx-metric-value">${escapeHtml(formatValue(item.value, item.unit))}</span>` +
            `<span class="dx-change dx-tone-${change.tone}"><span aria-hidden="true">${change.arrow}</span> ${escapeHtml(change.short)}<span class="dx-sr"> (${escapeHtml(change.text)})</span></span>` +
            barsSvg(item) +
            `<span class="dx-metric-prior">${escapeHtml(priorLabel)}: ${escapeHtml(formatValue(item.prior, item.unit))}</span>` +
            extra +
            `</li>`;
    }

    function renderScorecard(company, level) {
        const metrics = (company.metrics || []).filter((m) => m && m.key);
        const ratios = (company.ratios || []).filter((r) => r && r.key)
            .map((r) => Object.assign({ fy: company.fiscal_year }, r));
        const url = company.filing && company.filing.url;
        const m = metrics.length
            ? `<ul class="dx-scorecard" aria-label="Reported figures">${metrics.map((x) => metricCard(x, level, "metric", url)).join("")}</ul>`
            : `<p class="dx-muted">No figures were found in the XBRL data for this filing.</p>`;
        const r = ratios.length
            ? `<h4 class="dx-subhead">Ratios <span>calculated from the figures above</span></h4><ul class="dx-scorecard dx-ratios" aria-label="Ratios">${ratios.map((x) => metricCard(x, level, "ratio", url)).join("")}</ul>`
            : "";
        return m + r;
    }

    function renderFlags(company) {
        const flags = (company.flags || []).filter(Boolean);
        if (!flags.length) return `<p class="dx-muted">Nothing stood out enough to flag.</p>`;
        const seen = new Set();
        return `<ul class="dx-flags">${flags.map((f) => {
            const tone = f.tone === "good" ? "good" : "watch";
            const tag = tone === "good" ? "Good sign" : "Worth watching";
            return `<li class="dx-flag dx-flag-${tone}"><span class="dx-flag-tag"><span aria-hidden="true">${tone === "good" ? "▲" : "!"}</span> ${tag}</span>` +
                `<strong>${escapeHtml(f.title)}</strong><p>${wrapJargon(f.detail || "", company.jargon, company.ticker, seen)}</p></li>`;
        }).join("")}</ul>`;
    }

    function renderRisks(company) {
        const rc = company.risk_changes;
        if (!rc || !rc.available) {
            const why = rc && typeof rc.reason === "string" && rc.reason.trim() ? ` (${escapeHtml(rc.reason.trim())})` : "";
            return `<p class="dx-muted">Not available for this filing${why}. The risk-factor sections couldn't be compared, so this section is left empty instead of guessing.</p>`;
        }
        const fresh = (rc.new || []).filter(Boolean);
        const removed = (rc.removed || []).filter(Boolean);
        const counts = (isNum(rc.current_count) && isNum(rc.prior_count) && rc.current_count > 0)
            ? `<p class="dx-risk-counts">${rc.current_count} risk factors this year vs. ${rc.prior_count} last year · ${fresh.length} new · ${removed.length} removed</p>`
            : "";
        const newHtml = fresh.length
            ? `<ol class="dx-risk-list">${fresh.map((r) => `<li><strong>${escapeHtml(r.title)}</strong>` +
                (r.plain ? `<p>${escapeHtml(r.plain)}</p>` : "") +
                (r.excerpt ? `<blockquote>“${escapeHtml(r.excerpt)}”</blockquote>` : "") + `</li>`).join("")}</ol>`
            : `<p class="dx-muted">No new risk-factor headings this year.</p>`;
        const removedHtml = removed.length
            ? `<details class="dx-removed"><summary>Removed since last year (${removed.length})</summary><ul>${removed.map((r) => `<li>${escapeHtml(r.title)}</li>`).join("")}</ul></details>`
            : "";
        return counts + newHtml + removedHtml;
    }

    function renderTermChips(company) {
        const jargon = (company.jargon || []).filter((j) => j && j.term);
        if (!jargon.length) return "";
        return `<div class="dx-terms"><span class="dx-terms-label">Jargon, explained with ${escapeHtml(company.ticker)}'s numbers:</span>` +
            jargon.map((j, idx) => termButton(j.term, company.ticker, idx)).join("") + `</div>`;
    }

    function renderVerification(company) {
        const v = company.verification;
        if (!v || !isNum(v.numbers_checked)) return "";
        const bad = (v.unverified || []).filter(Boolean);
        if (!bad.length) {
            return `<p class="dx-verify dx-verify-ok"><span aria-hidden="true">✓</span> All ${v.numbers_checked} figures in this brief (both reading levels) were checked against the SEC data.</p>`;
        }
        return `<p class="dx-verify dx-verify-warn"><span aria-hidden="true">!</span> ${v.numbers_checked} figures checked; ${bad.length} couldn't be matched to the SEC data, so treat them with caution: ${bad.map(escapeHtml).join(", ")}.</p>`;
    }

    function renderCompanyHead(company) {
        const f = company.filing || {};
        const url = safeUrl(f.url) || safeUrl(f.index_url);
        const meta = [
            company.sector,
            isNum(company.fiscal_year) ? `Fiscal year ${company.fiscal_year}` : "",
            f.filed ? `${f.form || "10-K"} filed ${formatDate(f.filed)}` : ""
        ].filter(Boolean);
        return `<div class="dx-company-head"><div>` +
            `<p class="dx-ticker">${escapeHtml(company.ticker)}</p>` +
            `<h2 id="dx-company-name">${escapeHtml(company.name || company.ticker)}</h2>` +
            `<p class="dx-meta">${meta.map((m) => `<span>${escapeHtml(m)}</span>`).join("")}</p>` +
            `</div>` +
            (url ? `<a class="rx-btn dx-filing-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Read the 10-K on sec.gov</a>` : "") +
            `</div>` +
            (company.one_liner ? `<p class="dx-one-liner">${wrapJargon(company.one_liner, company.jargon, company.ticker, new Set())}</p>` : "");
    }

    // Links in takes.js are site-relative ("blog/x.html") or https. Anything with
    // another scheme (javascript:, data:) is dropped.
    function safeTakeUrl(url) {
        if (typeof url !== "string") return "";
        const u = url.trim();
        return /^https:\/\/[^\s"'<>]+$/i.test(u) || /^[A-Za-z0-9._~\-\/#]+$/.test(u) ? u : "";
    }

    function findTake(takes, ticker) {
        if (!takes || typeof takes !== "object" || typeof ticker !== "string") return null;
        const t = takes[ticker.toUpperCase()] || takes[ticker];
        return t && typeof t === "object" && safeTakeUrl(t.url) && typeof t.title === "string" && t.title.trim() ? t : null;
    }

    function renderTake(company, take) {
        if (!take) return "";
        const url = safeTakeUrl(take.url);
        if (!url) return "";
        const name = company.name || company.ticker;
        const date = typeof take.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(take.date)
            ? `<time class="dx-take-date" datetime="${escapeHtml(take.date)}">${escapeHtml(formatDate(take.date))}</time>` : "";
        return `<aside class="dx-take" aria-labelledby="dx-take-title">` +
            `<p class="dx-take-label" id="dx-take-title">My take on ${escapeHtml(name)}\u2019s 10-K</p>` +
            `<p class="dx-take-post">${escapeHtml(take.title.trim())}${date}</p>` +
            `<a class="rx-link" href="${escapeHtml(url)}">Read it on my blog</a>` +
            `</aside>`;
    }

    function renderCompany(company, level, opts) {
        const o = opts || {};
        return renderCompanyHead(company) +
            `<div class="dx-layout">` +
            `<section class="dx-brief" aria-labelledby="dx-brief-title"><p class="rx-eyebrow" id="dx-brief-title">The two-minute read · ${level === "analyst" ? "Analyst" : "Plain English"}</p>` +
            renderBrief(company, level) + renderTermChips(company) + renderVerification(company) +
            `<p class="dx-brief-writer">Words by ${escapeHtml(providerLabel(companyProvider(company, o.provider)))}.</p></section>` +
            `<section class="dx-flags-card" aria-labelledby="dx-flags-title"><h3 id="dx-flags-title">Flags</h3>${renderFlags(company)}</section>` +
            `</div>` +
            renderTake(company, o.take) +
            `<section class="dx-block" aria-labelledby="dx-score-title"><div class="dx-block-head"><h3 id="dx-score-title">Scorecard</h3><p>FY${escapeHtml(company.fiscal_year)} vs. FY${escapeHtml(company.prior_fiscal_year)} · the same layout for every company. <span class="dx-legend"><span class="dx-key dx-key-prior"></span>prior year <span class="dx-key dx-key-current"></span>this year</span></p></div>` +
            renderScorecard(company, level) + `</section>` +
            `<section class="dx-block dx-risks" aria-labelledby="dx-risk-title"><h3 id="dx-risk-title">New risk factors this year</h3><p class="dx-block-lede">Headings in Item 1A of this 10-K that weren't in last year's.</p>${renderRisks(company)}</section>`;
    }

    function sharedKeys(a, b, field) {
        const bKeys = new Set((b[field] || []).map((x) => x && x.key));
        return (a[field] || []).filter((x) => x && bKeys.has(x.key)).map((x) => x.key);
    }

    function renderCompare(a, b, level) {
        const metricKeys = sharedKeys(a, b, "metrics");
        const ratioKeys = sharedKeys(a, b, "ratios");
        if (!metricKeys.length && !ratioKeys.length) {
            return `<p class="dx-muted">These two companies don't report any of the same scorecard figures.</p>`;
        }
        const column = (c) => {
            const pick = (field, keys) => keys.map((k) => (c[field] || []).find((x) => x && x.key === k))
                .map((x) => (field === "ratios" ? Object.assign({ fy: c.fiscal_year }, x) : x));
            const items = pick("metrics", metricKeys).map((x) => metricCard(x, level, "metric", c.filing && c.filing.url))
                .concat(pick("ratios", ratioKeys).map((x) => metricCard(x, level, "ratio", c.filing && c.filing.url)));
            return `<div class="dx-compare-col"><h4>${escapeHtml(c.ticker)} <span>${escapeHtml(c.name || "")} · FY${escapeHtml(c.fiscal_year)}</span></h4><ul class="dx-scorecard dx-scorecard-compact">${items.join("")}</ul></div>`;
        };
        return `<div class="dx-compare-grid">${column(a)}${column(b)}</div>`;
    }

    function totalChecked(companies) {
        return (companies || []).reduce((sum, c) => sum + ((c && c.verification && isNum(c.verification.numbers_checked)) ? c.verification.numbers_checked : 0), 0);
    }

    function isValidCompany(c) {
        return !!(c && typeof c === "object" && typeof c.ticker === "string" && Array.isArray(c.metrics));
    }

    const api = {
        escapeHtml, safeUrl, formatValue, computeChange, describeChange, labelFor, providerLabel, companyProvider, formatDate,
        wrapJargon, barsSvg, renderBrief, renderScorecard, renderFlags, renderRisks, renderVerification,
        renderCompany, renderCompare, renderTake, findTake, safeTakeUrl, sharedKeys, totalChecked, isValidCompany
    };

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    if (typeof document === "undefined") return;

    /* ---------- browser wiring ---------- */

    const state = {
        data: null,
        companies: [],      // bundled companies
        live: new Map(),    // ticker -> company fetched from the proxy
        current: null,
        compare: "",
        level: "plain",
        liveOnline: false,
        popoverTrigger: null
    };

    let els = {};

    function findCompany(ticker) {
        const t = String(ticker || "").toUpperCase();
        return state.companies.find((c) => c.ticker.toUpperCase() === t) || state.live.get(t) || null;
    }

    function allCompanies() {
        return state.companies.concat(Array.from(state.live.values()));
    }

    function readLevel() {
        try { return localStorage.getItem("decodedLevel") === "analyst" ? "analyst" : "plain"; } catch (e) { return "plain"; }
    }

    function renderPicker() {
        els.picker.innerHTML = allCompanies().map((c) => {
            const pressed = state.current && c.ticker === state.current.ticker;
            const liveTag = state.live.has(c.ticker.toUpperCase()) && !state.companies.includes(c) ? ` <span class="dx-chip-live">live</span>` : "";
            return `<button type="button" class="dx-chip" data-ticker="${escapeHtml(c.ticker)}" aria-pressed="${pressed ? "true" : "false"}">` +
                `<strong>${escapeHtml(c.ticker)}</strong><span>${escapeHtml(c.sector || "")}</span>${liveTag}</button>`;
        }).join("");
    }

    function renderCompareSelect() {
        const options = allCompanies().filter((c) => !state.current || c.ticker !== state.current.ticker);
        if (state.compare && !options.some((c) => c.ticker === state.compare)) state.compare = "";
        els.compareSelect.innerHTML = `<option value="">None</option>` +
            options.map((c) => `<option value="${escapeHtml(c.ticker)}"${c.ticker === state.compare ? " selected" : ""}>${escapeHtml(c.ticker)} · ${escapeHtml(c.name || "")}</option>`).join("");
    }

    function renderLevelToggle() {
        els.levelButtons.forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.level === state.level)));
    }

    function renderView() {
        closePopover(false);
        renderPicker();
        renderLevelToggle();
        renderCompareSelect();
        if (!state.current) {
            els.view.innerHTML = `<p class="dx-muted">Pick a company above.</p>`;
            els.compare.hidden = true;
            return;
        }
        els.view.innerHTML = renderCompany(state.current, state.level, {
            provider: state.data && state.data.provider,
            take: findTake(root && root.DECODED_TAKES, state.current.ticker)
        });
        const other = state.compare ? findCompany(state.compare) : null;
        if (other) {
            els.compare.hidden = false;
            els.compareTitle.textContent = `${state.current.ticker} vs. ${other.ticker}`;
            els.compareBody.innerHTML = `<p class="dx-block-lede">Only figures both companies report are shown, in the same order.</p>` + renderCompare(state.current, other, state.level);
        } else {
            els.compare.hidden = true;
            els.compareBody.innerHTML = "";
        }
    }

    function renderProvenance() {
        const companies = allCompanies();
        const provider = state.data && state.data.provider;
        const n = totalChecked(companies);
        const generated = state.data && state.data.generated_at ? ` · Data built ${escapeHtml(formatDate(String(state.data.generated_at).slice(0, 10)))}` : "";
        els.provenance.innerHTML =
            `<p><strong>Numbers:</strong> SEC XBRL filings · <strong>Words:</strong> ${escapeHtml(providerLabel(provider))} · ` +
            `Every figure in the briefs checked against the source data (${n} checked)${generated}</p>` +
            `<p class="dx-disclaimer">For learning and illustration only. Not investment advice.</p>`;
    }

    function selectCompany(ticker, opts) {
        const c = findCompany(ticker);
        if (!c) return false;
        state.current = c;
        if (state.compare === c.ticker) state.compare = "";
        renderView();
        if (els.announce) els.announce.textContent = `Showing ${c.name || c.ticker}, fiscal year ${c.fiscal_year}.`;
        if (!(opts && opts.fromHash)) {
            const hash = `#${encodeURIComponent(c.ticker)}`;
            if (location.hash !== hash) history.replaceState(null, "", hash);
        }
        return true;
    }

    function tickerFromHash() {
        const h = decodeURIComponent(location.hash.replace(/^#/, "")).trim().toUpperCase();
        return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(h) ? h : "";
    }

    /* ----- jargon popover ----- */

    function openPopover(trigger) {
        const company = findCompany(trigger.dataset.ticker);
        const entry = company && company.jargon && company.jargon[Number(trigger.dataset.term)];
        if (!entry) return;
        if (state.popoverTrigger === trigger) { closePopover(true); return; }
        closePopover(false);
        const pop = els.popover;
        pop.innerHTML =
            `<div class="dx-pop-head"><h4 id="dx-pop-title">${escapeHtml(entry.term)}</h4>` +
            `<button type="button" class="dx-pop-close" aria-label="Close definition">×</button></div>` +
            `<p>${escapeHtml(entry.definition || "")}</p>` +
            (entry.in_context ? `<p class="dx-pop-context"><span>In ${escapeHtml(company.ticker)}'s numbers</span>${escapeHtml(entry.in_context)}</p>` : "");
        pop.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        trigger.setAttribute("aria-controls", "dx-popover");
        state.popoverTrigger = trigger;
        positionPopover(trigger);
        pop.focus({ preventScroll: true });
    }

    function positionPopover(trigger) {
        const pop = els.popover;
        if (window.matchMedia("(max-width: 560px)").matches) {
            pop.classList.add("dx-popover-sheet");
            pop.style.left = "";
            pop.style.top = "";
            return;
        }
        pop.classList.remove("dx-popover-sheet");
        const r = trigger.getBoundingClientRect();
        const width = pop.offsetWidth;
        const left = Math.min(Math.max(8, r.left), document.documentElement.clientWidth - width - 8);
        let top = r.bottom + 8;
        if (top + pop.offsetHeight > window.innerHeight - 8 && r.top - pop.offsetHeight - 8 > 8) top = r.top - pop.offsetHeight - 8;
        pop.style.left = `${left + window.scrollX}px`;
        pop.style.top = `${top + window.scrollY}px`;
    }

    function closePopover(returnFocus) {
        if (!els.popover || els.popover.hidden) return;
        const trigger = state.popoverTrigger;
        els.popover.hidden = true;
        state.popoverTrigger = null;
        if (trigger) {
            trigger.setAttribute("aria-expanded", "false");
            if (returnFocus && document.body.contains(trigger)) trigger.focus();
        }
    }

    /* ----- live mode ----- */

    async function fetchWithTimeout(url, ms) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ms);
        try {
            return await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
        } finally {
            clearTimeout(timer);
        }
    }

    function setLiveStatus(message, kind) {
        els.liveStatus.textContent = message;
        els.liveStatus.dataset.state = kind || "";
    }

    async function checkLive() {
        try {
            const res = await fetchWithTimeout(`${API_BASE}/api/decoded/health`, HEALTH_TIMEOUT_MS);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            state.liveOnline = true;
        } catch (e) {
            state.liveOnline = false;
        }
        els.liveInput.disabled = !state.liveOnline;
        els.liveButton.disabled = !state.liveOnline;
        if (state.liveOnline) {
            setLiveStatus("Live mode is on. Enter a U.S.-listed ticker. Reading a new 10-K can take a minute.", "online");
        } else {
            const n = state.companies.length;
            const words = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
            const which = n === 1 ? "The company above always works." : n > 1 ? `The ${words[n] || n} companies above always work.` : "";
            setLiveStatus(`Live mode is off right now. It needs an AI model running on my own computer, which isn't always on. ${which}`.trim(), "offline");
        }
        return state.liveOnline;
    }

    async function runLive(ticker) {
        const t = String(ticker || "").trim().toUpperCase();
        if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) {
            setLiveStatus("That doesn't look like a ticker. Try something like MS, C or COF.", "error");
            return;
        }
        if (findCompany(t)) { selectCompany(t); setLiveStatus(`Showing ${t}.`, "online"); return; }
        els.liveButton.disabled = true;
        els.liveInput.disabled = true;
        els.liveForm.setAttribute("aria-busy", "true");
        setLiveStatus(`Pulling ${t}'s 10-K from the SEC and writing the brief…`, "busy");
        try {
            const res = await fetchWithTimeout(`${API_BASE}/api/decoded/${encodeURIComponent(t)}`, LIVE_TIMEOUT_MS);
            let body = null;
            try { body = await res.json(); } catch (e) { body = null; }
            if (!res.ok) throw new Error((body && body.error) || (res.status === 404 ? `No 10-K data found for ${t}.` : `The server answered ${res.status}.`));
            const company = body && (body.company || body);
            if (!isValidCompany(company)) throw new Error("The server's answer wasn't in the expected format.");
            state.live.set(company.ticker.toUpperCase(), company);
            selectCompany(company.ticker);
            renderProvenance();
            setLiveStatus(`Showing ${company.ticker}, built live just now.`, "online");
            els.view.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        } catch (e) {
            const msg = e && e.name === "AbortError" ? "That took too long. The model may be busy, so try again in a minute." : (e && e.message) || "Something went wrong.";
            setLiveStatus(msg, "error");
        } finally {
            els.liveForm.removeAttribute("aria-busy");
            els.liveButton.disabled = !state.liveOnline;
            els.liveInput.disabled = !state.liveOnline;
        }
    }

    /* ----- boot ----- */

    async function loadData() {
        if (root.DECODED_DATA) return root.DECODED_DATA;
        try {
            const res = await fetch("../data/decoded/decoded-data.json", { headers: { Accept: "application/json" } });
            if (res.ok) return await res.json();
        } catch (e) { /* fall through */ }
        return null;
    }

    function bindEvents() {
        els.picker.addEventListener("click", (event) => {
            const chip = event.target.closest(".dx-chip");
            if (chip) selectCompany(chip.dataset.ticker);
        });
        // Arrow keys move between chips (they stay individually tabbable too).
        els.picker.addEventListener("keydown", (event) => {
            if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
            const chips = Array.from(els.picker.querySelectorAll(".dx-chip"));
            const i = chips.indexOf(document.activeElement);
            if (i < 0) return;
            event.preventDefault();
            const next = chips[(i + (event.key === "ArrowRight" ? 1 : -1) + chips.length) % chips.length];
            next.focus();
        });
        els.levelButtons.forEach((btn) => btn.addEventListener("click", () => {
            state.level = btn.dataset.level === "analyst" ? "analyst" : "plain";
            try { localStorage.setItem("decodedLevel", state.level); } catch (e) { /* ignore */ }
            renderView();
        }));
        els.compareSelect.addEventListener("change", () => {
            state.compare = els.compareSelect.value;
            renderView();
            if (state.compare) els.compare.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        });
        window.addEventListener("hashchange", () => {
            const t = tickerFromHash();
            if (t && (!state.current || state.current.ticker.toUpperCase() !== t)) {
                if (!selectCompany(t, { fromHash: true }) && state.liveOnline) runLive(t);
            }
        });
        document.addEventListener("click", (event) => {
            const term = event.target.closest(".dx-term");
            if (term) { openPopover(term); return; }
            if (event.target.closest(".dx-pop-close")) { closePopover(true); return; }
            if (!els.popover.hidden && !event.target.closest("#dx-popover")) closePopover(false);
        });
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && !els.popover.hidden) {
                event.stopPropagation();
                closePopover(true);
            }
        });
        els.popover.addEventListener("focusout", (event) => {
            const next = event.relatedTarget;
            if (next && !els.popover.contains(next) && next !== state.popoverTrigger) closePopover(false);
        });
        window.addEventListener("resize", () => { if (state.popoverTrigger) positionPopover(state.popoverTrigger); });
        els.liveForm.addEventListener("submit", (event) => {
            event.preventDefault();
            if (state.liveOnline) runLive(els.liveInput.value);
        });
    }

    async function init() {
        els = {
            picker: document.getElementById("dx-picker"),
            levelButtons: Array.from(document.querySelectorAll(".dx-level button")),
            compareSelect: document.getElementById("dx-compare-select"),
            view: document.getElementById("dx-view"),
            compare: document.getElementById("dx-compare"),
            compareTitle: document.getElementById("dx-compare-title"),
            compareBody: document.getElementById("dx-compare-body"),
            provenance: document.getElementById("dx-provenance"),
            popover: document.getElementById("dx-popover"),
            liveForm: document.getElementById("dx-live-form"),
            liveInput: document.getElementById("dx-live-input"),
            liveButton: document.getElementById("dx-live-button"),
            liveStatus: document.getElementById("dx-live-status"),
            announce: document.getElementById("dx-announce")
        };
        if (!els.picker || !els.view) return;
        state.level = readLevel();
        bindEvents();

        const data = await loadData();
        state.data = data;
        state.companies = (data && Array.isArray(data.companies) ? data.companies : []).filter(isValidCompany);
        const livePromise = checkLive(); // after the data, so the offline message can count companies
        renderProvenance();

        if (!state.companies.length) {
            els.view.innerHTML = `<p class="dx-muted">The company data couldn't be loaded. If you're running this locally, build it first (data/decoded/decoded-data.js).</p>`;
            renderPicker();
            return;
        }
        const wanted = tickerFromHash();
        if (!(wanted && selectCompany(wanted, { fromHash: true }))) {
            selectCompany(state.companies[0].ticker, { fromHash: !wanted });
            if (wanted && await livePromise) runLive(wanted);
        }
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})(typeof window !== "undefined" ? window : globalThis);
