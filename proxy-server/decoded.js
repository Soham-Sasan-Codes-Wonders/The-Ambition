'use strict';
/*
 * 10-K, Decoded — live-mode backend.
 *
 * GET /health   -> { ok: true, ai: <LM_STUDIO_BASE_URL configured> }
 * GET /:ticker  -> one company object in the decoded-data.json contract shape.
 *
 * Every figure comes from SEC XBRL (data.sec.gov companyfacts). The local model only
 * writes words; a verifier checks every number in its text against the computed data
 * and a deterministic template brief is used whenever the model is unavailable,
 * returns invalid JSON or quotes a figure that cannot be verified.
 */
require('dotenv').config();
const express = require('express');
const axios = require('axios');

const DEFAULT_SEC_UA = "TheAmbitionPortfolio-10K-Decoded/1.0 (set SEC_USER_AGENT to 'Name email')";
const TICKER_TTL_MS = 24 * 60 * 60 * 1000;
const FACTS_TTL_MS = 6 * 60 * 60 * 1000;
const RESULT_TTL_MS = 60 * 60 * 1000;
const SEC_GAP_MS = 150;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT = 6;
const REQUEST_DEADLINE_MS = 120000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ----------------------------- SEC access ----------------------------- */

let secChain = Promise.resolve();
let lastSecCall = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function secGet(url) {
  // Serialise SEC calls with >=150 ms spacing (SEC fair-access limit is 10 req/s).
  const run = secChain.then(async () => {
    const wait = lastSecCall + SEC_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSecCall = Date.now();
    try {
      const res = await axios.get(url, {
        headers: {
          'User-Agent': process.env.SEC_USER_AGENT || DEFAULT_SEC_UA,
          'Accept-Encoding': 'gzip, deflate',
          Accept: 'application/json'
        },
        timeout: 30000,
        maxRedirects: 2,
        maxContentLength: 80 * 1024 * 1024
      });
      return res.data;
    } catch (error) {
      const status = error.response?.status;
      if (status === 404) throw new HttpError(404, 'SEC has no data for this company.');
      console.error('SEC request failed:', url, status || error.message);
      if (status === 403 && !process.env.SEC_USER_AGENT) {
        console.error('SEC rejects User-Agents without contact details: set SEC_USER_AGENT="AppName contact@email" on the API host.');
      }
      throw new HttpError(502, 'SEC EDGAR is unavailable right now. Please try again later.');
    }
  });
  secChain = run.catch(() => {});
  return run;
}

const memo = new Map(); // key -> { at, ttl, promise }
function cached(key, ttl, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.promise;
  const promise = fn().catch((error) => { memo.delete(key); throw error; });
  memo.set(key, { at: Date.now(), ttl, promise });
  if (memo.size > 400) {
    for (const [k, v] of memo) if (Date.now() - v.at >= v.ttl) memo.delete(k);
  }
  return promise;
}

async function resolveCompany(ticker) {
  const map = await cached('tickers', TICKER_TTL_MS, async () => {
    const data = await secGet('https://www.sec.gov/files/company_tickers.json');
    const out = new Map();
    for (const row of Object.values(data || {})) {
      if (row && row.ticker) out.set(String(row.ticker).toUpperCase(), { cik: Number(row.cik_str), name: row.title });
    }
    return out;
  });
  return map.get(ticker) || map.get(ticker.replace(/\./g, '-')) || null;
}

function loadCompanyData(cikInt) {
  const cik10 = String(cikInt).padStart(10, '0');
  return cached(`cik:${cik10}`, FACTS_TTL_MS, async () => {
    const facts = await secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`);
    const submissions = await secGet(`https://data.sec.gov/submissions/CIK${cik10}.json`);
    return { facts, submissions };
  });
}

/* --------------------------- metric extraction --------------------------- */

const SECTORS = {
  JPM: 'Bank', BAC: 'Bank', WFC: 'Bank', C: 'Bank', USB: 'Bank', PNC: 'Bank', TFC: 'Bank',
  GS: 'Investment bank', MS: 'Investment bank',
  V: 'Payments', MA: 'Payments', PYPL: 'Payments', FI: 'Payments', FIS: 'Payments',
  AXP: 'Card issuer', COF: 'Card issuer', DFS: 'Card issuer', SYF: 'Card issuer'
};
const isBankSector = (s) => s === 'Bank' || s === 'Investment bank';

const METRICS = [
  { key: 'revenue', label: 'Total revenue', unit: 'USD', kind: 'duration',
    concepts: ['RevenuesNetOfInterestExpense', 'Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax'] },
  { key: 'net_income', label: 'Net income', unit: 'USD', kind: 'duration', concepts: ['NetIncomeLoss', 'ProfitLoss'] },
  { key: 'eps_diluted', label: 'Diluted EPS', unit: 'USD/share', kind: 'duration', concepts: ['EarningsPerShareDiluted'] },
  { key: 'net_interest_income', label: 'Net interest income', unit: 'USD', kind: 'duration',
    concepts: ['InterestIncomeExpenseNet', 'InterestIncomeExpenseOperatingNet'] },
  { key: 'noninterest_income', label: 'Noninterest income', unit: 'USD', kind: 'duration', concepts: ['NoninterestIncome'] },
  { key: 'provision_credit_losses', label: 'Provision for credit losses', unit: 'USD', kind: 'duration',
    concepts: ['ProvisionForLoanLeaseAndOtherLosses', 'ProvisionForLoanLossesExpensed', 'ProvisionForCreditLosses',
      'ProvisionForLoanAndLeaseLosses'],
    // Some banks (BAC) tag the provision only in pieces: loans + off-balance-sheet commitments.
    derivedSum: ['FinancingReceivableExcludingAccruedInterestCreditLossExpenseReversal',
      'OffBalanceSheetCreditLossLiabilityCreditLossExpenseReversal'] },
  { key: 'noninterest_expense', label: 'Noninterest expense', unit: 'USD', kind: 'duration',
    concepts: ['NoninterestExpense', 'OperatingExpenses', 'CostsAndExpenses'] },
  { key: 'total_assets', label: 'Total assets', unit: 'USD', kind: 'instant', concepts: ['Assets'] },
  { key: 'total_deposits', label: 'Total deposits', unit: 'USD', kind: 'instant', concepts: ['Deposits'] },
  { key: 'total_loans', label: 'Total loans', unit: 'USD', kind: 'instant', banksOnly: true,
    concepts: ['FinancingReceivableExcludingAccruedInterestBeforeAllowanceForCreditLoss',
      'LoansAndLeasesReceivableNetOfDeferredIncome', 'LoansAndLeasesReceivableGrossCarryingAmount'] },
  { key: 'shareholders_equity', label: "Shareholders' equity", unit: 'USD', kind: 'instant',
    concepts: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'] },
  { key: 'operating_cash_flow', label: 'Operating cash flow', unit: 'USD', kind: 'duration', cashFlow: true,
    concepts: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'] },
  { key: 'capex', label: 'Capital expenditures', unit: 'USD', kind: 'duration', cashFlow: true,
    concepts: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'] },
  { key: 'dividends_per_share', label: 'Dividends per share', unit: 'USD/share', kind: 'duration',
    concepts: ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'] },
  { key: 'buybacks', label: 'Share buybacks', unit: 'USD', kind: 'duration', concepts: ['PaymentsForRepurchaseOfCommonStock'] }
];

// Per-company adjustments, kept in step with tools/annual-report-decoder/facts.py.
const COMPANY_OVERRIDES = {
  GS: { total_loans: { concepts: ['NotesReceivableGross'] } }, // GS tags its "Loans" line this way
  V: { noninterest_expense: { label: 'Operating expenses' } },
  AXP: { noninterest_expense: { label: 'Expenses' } }
};
// Visa tags the quarterly dividend rate (0.67) with a full-year context; the annual total
// is not tagged, so omit it rather than understate the year ~4x.
const COMPANY_SKIP = { V: ['dividends_per_share'] };

const DAY = 86400000;
const days = (a, b) => Math.abs(Date.parse(b) - Date.parse(a)) / DAY;
const isAnnual = (e) => e.start && days(e.start, e.end) >= 340 && days(e.start, e.end) <= 380;

function factEntries(facts, concept, unit) {
  const units = facts?.facts?.['us-gaap']?.[concept]?.units || {};
  const key = unit === 'USD/share' ? 'USD/shares' : unit === 'shares' ? 'shares' : 'USD';
  return Array.isArray(units[key]) ? units[key] : [];
}

function pickConcept(facts, concept, def, curr, priorEnd) {
  const entries = factEntries(facts, concept, def.unit).filter((e) =>
    typeof e.val === 'number' && /^10-K/.test(e.form || '') && (def.kind === 'instant' ? !e.start : isAnnual(e)));
  const current = entries.find((e) => e.accn === curr.accn && days(e.end, curr.end) <= 5);
  if (!current) return null;
  // Latest 10-K per fiscal year: prefer the comparative restated in the current filing.
  const priorCandidates = entries.filter((e) => days(e.end, priorEnd) <= 15)
    .sort((a, b) => (b.accn === curr.accn) - (a.accn === curr.accn) || String(b.filed).localeCompare(String(a.filed)));
  return { value: current.val, prior: priorCandidates[0] ? priorCandidates[0].val : null, concept: `us-gaap:${concept}`, fy: current.fy };
}

function pickMetric(facts, def, curr, priorEnd) {
  for (const concept of def.concepts) {
    const hit = pickConcept(facts, concept, def, curr, priorEnd);
    if (hit) return hit;
  }
  if (def.derivedSum) {
    const parts = def.derivedSum.map((c) => pickConcept(facts, c, def, curr, priorEnd));
    if (parts.every(Boolean)) {
      const prior = parts.every((p) => typeof p.prior === 'number') ? parts.reduce((s, p) => s + p.prior, 0) : null;
      return { value: parts.reduce((s, p) => s + p.value, 0), prior, concept: 'derived', fy: parts[0].fy,
        concept_detail: def.derivedSum.map((c) => `us-gaap:${c}`).join(' + ') };
    }
  }
  return null;
}

function listTenKs(submissions) {
  const r = submissions?.filings?.recent || {};
  const out = [];
  (r.form || []).forEach((form, i) => {
    if (form !== '10-K') return;
    out.push({ accn: r.accessionNumber[i], filed: r.filingDate[i], reportDate: r.reportDate[i], primary: r.primaryDocument[i] });
  });
  return out.sort((a, b) => String(b.filed).localeCompare(String(a.filed)));
}

function filingLinks(cikInt, f) {
  if (!f) return null;
  const base = `https://www.sec.gov/Archives/edgar/data/${cikInt}/${f.accn.replace(/-/g, '')}`;
  return { form: '10-K', accession: f.accn, filed: f.filed, url: f.primary ? `${base}/${f.primary}` : `${base}/${f.accn}-index.htm`,
    index_url: `${base}/${f.accn}-index.htm` };
}

// Percent change is only meaningful when both years are positive (no sign flips such as negative cash flow).
const pctChange = (v, p) => (typeof v === 'number' && typeof p === 'number' && p > 0 && v >= 0 ? round1(((v - p) / p) * 100) : null);
const round1 = (n) => Math.round(n * 10) / 10;
const ratio = (a, b) => (typeof a === 'number' && typeof b === 'number' && b !== 0 ? round1((a / b) * 100) : null);

function buildCompany(ticker, cikInt, secName, { facts, submissions }) {
  const tenKs = listTenKs(submissions);
  const hasFacts = (f) => ['NetIncomeLoss', 'Assets', 'ProfitLoss'].some((c) =>
    factEntries(facts, c, 'USD').some((e) => e.accn === f.accn));
  const idx = tenKs.findIndex(hasFacts);
  if (idx < 0) throw new HttpError(422, `No 10-K XBRL financial data found for ${ticker}.`);
  const curFiling = tenKs[idx];
  const priorFiling = tenKs[idx + 1] || null;
  const curEnd = curFiling.reportDate;
  const priorEnd = priorFiling?.reportDate && days(priorFiling.reportDate, curEnd) > 300
    ? priorFiling.reportDate : new Date(Date.parse(curEnd) - 365 * DAY).toISOString().slice(0, 10);

  const filing = filingLinks(cikInt, curFiling);
  const prior_filing = filingLinks(cikInt, priorFiling);
  const hasDeposits = factEntries(facts, 'Deposits', 'USD').some((e) => e.accn === curFiling.accn);
  const sector = SECTORS[ticker] || (hasDeposits ? 'Bank' : 'Payments');

  const metrics = [];
  let fy = null;
  for (const baseDef of METRICS) {
    const def = Object.assign({}, baseDef, (COMPANY_OVERRIDES[ticker] || {})[baseDef.key]);
    if ((COMPANY_SKIP[ticker] || []).includes(def.key)) continue;
    if (def.banksOnly && !isBankSector(sector)) continue;
    // A bank's operating cash flow swings with trading balances (JPM: -$148B in FY2025) and
    // says little about profitability, so cash-flow metrics are shown for payments/card only.
    if (def.cashFlow && isBankSector(sector)) continue;
    const m = pickMetric(facts, def, { accn: curFiling.accn, end: curEnd }, priorEnd);
    if (!m) continue;
    if (fy === null && typeof m.fy === 'number') fy = m.fy;
    const metric = { key: def.key, label: def.label, value: m.value, prior: m.prior, unit: def.unit,
      change_pct: pctChange(m.value, m.prior), concept: m.concept, fy: null, source_url: filing.url };
    if (m.concept_detail) metric.concept_detail = m.concept_detail;
    metrics.push(metric);
  }
  if (!metrics.some((m) => m.key === 'net_income' || m.key === 'revenue')) {
    throw new HttpError(422, `No 10-K XBRL income data found for ${ticker}.`);
  }
  fy = fy || Number(String(curEnd).slice(0, 4));
  metrics.forEach((m) => { m.fy = fy; });
  const get = (k) => metrics.find((m) => m.key === k);
  const ocf = get('operating_cash_flow');
  const capex = get('capex');
  if (ocf && capex) {
    const v = ocf.value - capex.value;
    const p = ocf.prior != null && capex.prior != null ? ocf.prior - capex.prior : null;
    metrics.push({ key: 'free_cash_flow', label: 'Free cash flow', value: v, prior: p, unit: 'USD', change_pct: pctChange(v, p),
      concept: 'derived', fy, source_url: filing.url });
  }

  const val = (k, which = 'value') => (get(k) ? get(k)[which] : null);
  const ratios = [];
  const addRatio = (key, label, value, prior, formula_plain, inputs) => {
    if (value === null || value === undefined) return;
    ratios.push({ key, label, value, prior: prior ?? null, unit: 'pct', formula_plain, inputs });
  };
  addRatio('net_margin', 'Net margin', ratio(val('net_income'), val('revenue')), ratio(val('net_income', 'prior'), val('revenue', 'prior')),
    'Net income ÷ total revenue', ['net_income', 'revenue']);
  addRatio('roe', 'Return on equity', ratio(val('net_income'), val('shareholders_equity')),
    ratio(val('net_income', 'prior'), val('shareholders_equity', 'prior')),
    "Net income ÷ ending shareholders' equity (year-end, not averaged)", ['net_income', 'shareholders_equity']);
  if (isBankSector(sector)) {
    addRatio('efficiency_ratio', 'Efficiency ratio', ratio(val('noninterest_expense'), val('revenue')),
      ratio(val('noninterest_expense', 'prior'), val('revenue', 'prior')),
      'Noninterest expense ÷ total revenue (lower is better)', ['noninterest_expense', 'revenue']);
    addRatio('loan_to_deposit', 'Loan-to-deposit ratio', ratio(val('total_loans'), val('total_deposits')),
      ratio(val('total_loans', 'prior'), val('total_deposits', 'prior')), 'Total loans ÷ total deposits', ['total_loans', 'total_deposits']);
  } else {
    addRatio('fcf_margin', 'Free cash flow margin', ratio(val('free_cash_flow'), val('revenue')),
      ratio(val('free_cash_flow', 'prior'), val('revenue', 'prior')), 'Free cash flow ÷ total revenue', ['free_cash_flow', 'revenue']);
  }
  addRatio('revenue_growth', 'Revenue growth', get('revenue')?.change_pct ?? null, null,
    'This year’s revenue ÷ last year’s revenue − 1', ['revenue']);

  const company = {
    ticker, name: cleanName(ticker, secName), cik: String(cikInt).padStart(10, '0'), sector,
    fiscal_year: fy, prior_fiscal_year: fy - 1, filing, prior_filing,
    one_liner: ONE_LINERS[sector], metrics, ratios, brief: null,
    flags: [], jargon: [], risk_changes: { available: false, current_count: 0, prior_count: 0, new: [], removed: [],
      reason: 'live mode skips the risk-factor comparison; it runs for the six pre-built companies' },
    note: null, verification: { numbers_checked: 0, unverified: [] }
  };
  company.flags = buildFlags(company);
  company.jargon = buildJargon(company);
  return company;
}

const KNOWN_NAMES = {
  JPM: 'JPMorgan Chase & Co.', BAC: 'Bank of America Corporation', WFC: 'Wells Fargo & Company',
  GS: 'The Goldman Sachs Group, Inc.', V: 'Visa Inc.', AXP: 'American Express Company'
};
function cleanName(ticker, name) {
  if (KNOWN_NAMES[ticker]) return KNOWN_NAMES[ticker];
  let n = String(name || ticker).replace(/\s*\/[A-Z]{2,3}\/?\s*$/i, '').trim(); // drop SEC state suffixes like "/DE/"
  if (n === n.toUpperCase()) n = n.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
  return n;
}

const ONE_LINERS = {
  Bank: 'It takes in deposits, lends and invests that money, and earns fees from services like cards, payments, advice and trading.',
  'Investment bank': 'It earns fees for advising on deals and raising capital, makes money trading markets for clients, and manages money for investors.',
  Payments: 'It runs a payment network and takes a small fee each time a card or account on its network is used; it does not lend the money itself.',
  'Card issuer': 'It earns fees when its cards are used and interest on the balances customers carry, plus annual card fees.'
};

/* ------------------------------ formatting ------------------------------ */

function fmtMoney(v) {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1e12) return `${sign}$${(a / 1e12).toFixed(2)} trillion`;
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)} billion`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)} million`;
  return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
}
function fmt(m) {
  if (m.unit === 'USD/share') return `$${m.value.toFixed(2)}`;
  if (m.unit === 'pct') return `${m.value.toFixed(1)}%`;
  if (m.unit === 'shares') return `${(m.value / 1e6).toFixed(1)} million shares`;
  return fmtMoney(m.value);
}
const fmtPrior = (m) => fmt({ ...m, value: m.prior });
const dir = (c) => (c > 0 ? 'up' : c < 0 ? 'down' : 'flat');
const chg = (c) => (c === null || c === undefined ? '' : c === 0 ? 'flat' : `${dir(c)} ${Math.abs(c).toFixed(1)}%`);
const pp = (r) => (r.prior === null || r.prior === undefined ? null : round1(r.value - r.prior));

/* --------------------------- flags and jargon --------------------------- */

function buildFlags(c) {
  const get = (k) => c.metrics.find((m) => m.key === k);
  const r = (k) => c.ratios.find((x) => x.key === k);
  const flags = [];
  const rev = get('revenue');
  if (rev && rev.change_pct !== null) {
    if (rev.change_pct >= 5) flags.push({ tone: 'good', title: 'Revenue grew', detail: `Revenue was ${fmt(rev)}, ${chg(rev.change_pct)} from ${fmtPrior(rev)}.`, metric_keys: ['revenue'] });
    else if (rev.change_pct < 0) flags.push({ tone: 'watch', title: 'Revenue fell', detail: `Revenue was ${fmt(rev)}, ${chg(rev.change_pct)} from ${fmtPrior(rev)}.`, metric_keys: ['revenue'] });
  }
  const ni = get('net_income');
  if (ni && ni.change_pct !== null && Math.abs(ni.change_pct) >= 5) {
    flags.push({ tone: ni.change_pct > 0 ? 'good' : 'watch', title: ni.change_pct > 0 ? 'Profit rose' : 'Profit fell',
      detail: `Net income was ${fmt(ni)}, ${chg(ni.change_pct)} from ${fmtPrior(ni)}.`, metric_keys: ['net_income'] });
  }
  const dep = get('total_deposits');
  if (dep && dep.change_pct !== null && dep.change_pct < 0) {
    flags.push({ tone: 'watch', title: 'Deposits shrank', detail: `Deposits were ${fmt(dep)}, ${chg(dep.change_pct)} from ${fmtPrior(dep)}.`, metric_keys: ['total_deposits'] });
  }
  const prov = get('provision_credit_losses');
  if (prov && prov.change_pct !== null && prov.change_pct >= 15) {
    flags.push({ tone: 'watch', title: 'Setting aside more for bad loans',
      detail: `The provision for credit losses was ${fmt(prov)}, ${chg(prov.change_pct)} from ${fmtPrior(prov)}.`, metric_keys: ['provision_credit_losses'] });
  }
  const eff = r('efficiency_ratio');
  if (eff && pp(eff) !== null && Math.abs(pp(eff)) >= 2) {
    flags.push({ tone: pp(eff) < 0 ? 'good' : 'watch', title: pp(eff) < 0 ? 'Costs improved vs revenue' : 'Costs rose vs revenue',
      detail: `The efficiency ratio moved from ${eff.prior.toFixed(1)}% to ${eff.value.toFixed(1)}%.`, metric_keys: ['noninterest_expense', 'revenue'] });
  }
  const bb = get('buybacks');
  if (bb && bb.value > 0 && flags.length < 4) {
    flags.push({ tone: 'good', title: 'Returned cash through buybacks', detail: `It spent ${fmt(bb)} repurchasing its own shares.`, metric_keys: ['buybacks'] });
  }
  return flags.slice(0, 5);
}

const JARGON = [
  { term: 'Net interest income', key: 'net_interest_income', def: 'Interest earned on loans and investments minus interest paid to depositors and lenders.' },
  { term: 'Noninterest income', key: 'noninterest_income', def: 'Money earned from fees, trading, advice and services rather than from lending.' },
  { term: 'Provision for credit losses', key: 'provision_credit_losses', def: 'Money set aside this year for loans the company expects some borrowers will not repay.' },
  { term: 'Diluted EPS', key: 'eps_diluted', def: 'Profit per share, counting shares that could be created from options and convertible securities.' },
  { term: 'Free cash flow', key: 'free_cash_flow', def: 'Cash from operations left after spending on equipment, buildings and technology.' },
  { term: 'Share buybacks', key: 'buybacks', def: 'When a company buys its own shares, leaving each remaining share with a bigger slice.' }
];
const RATIO_JARGON = [
  { term: 'Efficiency ratio', key: 'efficiency_ratio', def: 'How much a bank spends to earn each dollar of revenue; lower is better.' },
  { term: 'Return on equity (ROE)', key: 'roe', def: 'Profit earned for each dollar shareholders have invested in the company.' },
  { term: 'Loan-to-deposit ratio', key: 'loan_to_deposit', def: 'How much of its deposit base a bank has lent out.' }
];

function buildJargon(c) {
  const out = [];
  for (const j of JARGON) {
    const m = c.metrics.find((x) => x.key === j.key);
    if (!m) continue;
    const tail = m.prior !== null && m.change_pct !== null ? `, ${chg(m.change_pct)} from ${fmtPrior(m)} the year before` : '';
    out.push({ term: j.term, definition: j.def, in_context: `For ${c.ticker} in FY${c.fiscal_year} this was ${fmt(m)}${tail}.`, metric_key: j.key });
  }
  for (const j of RATIO_JARGON) {
    const r = c.ratios.find((x) => x.key === j.key);
    if (!r) continue;
    const tail = r.prior !== null ? ` (${r.prior.toFixed(1)}% the year before)` : '';
    out.push({ term: j.term, definition: j.def, in_context: `For ${c.ticker} in FY${c.fiscal_year} this was ${r.value.toFixed(1)}%${tail}.`, metric_key: null });
  }
  return out;
}

/* ------------------------------ template brief ------------------------------ */

function templateBrief(c) {
  const get = (k) => c.metrics.find((m) => m.key === k);
  const r = (k) => c.ratios.find((x) => x.key === k);
  const rev = get('revenue'); const ni = get('net_income'); const eps = get('eps_diluted');
  const nii = get('net_interest_income'); const dep = get('total_deposits'); const prov = get('provision_credit_losses');
  const fcf = get('free_cash_flow'); const bb = get('buybacks'); const assets = get('total_assets');
  const margin = r('net_margin'); const roe = r('roe'); const eff = r('efficiency_ratio'); const ltd = r('loan_to_deposit');
  const fy = `FY${c.fiscal_year}`;
  const line = (m, label) => (m ? `${label} ${fmt(m)}${m.change_pct !== null ? ` (${chg(m.change_pct)})` : ''}` : null);
  const compact = (a) => a.filter(Boolean);

  const plainHeadline = ni
    ? `${c.name} earned ${fmt(ni)} in ${fy}${ni.change_pct !== null ? `, ${chg(ni.change_pct)} from the year before` : ''}.`
    : `${c.name}'s ${fy} annual report in two minutes.`;
  const plain = {
    headline: plainHeadline,
    summary: compact([
      rev && `It brought in ${fmt(rev)} of revenue${rev.change_pct !== null ? `, ${chg(rev.change_pct)}` : ''}.`,
      ni && margin && `It kept ${fmt(ni)} as profit — about ${margin.value.toFixed(1)}% of revenue.`,
      nii && `${fmt(nii)} came from the gap between interest it earns on loans and pays on deposits.`,
      fcf && !nii && `After investing in the business it had ${fmt(fcf)} of free cash left over.`,
      bb && `It spent ${fmt(bb)} buying back its own shares.`
    ]).slice(0, 5),
    what_changed: compact([
      rev && rev.prior !== null && `Revenue went from ${fmtPrior(rev)} to ${fmt(rev)}.`,
      ni && ni.prior !== null && `Profit went from ${fmtPrior(ni)} to ${fmt(ni)}.`,
      dep && dep.prior !== null && `Customer deposits went from ${fmtPrior(dep)} to ${fmt(dep)}.`
    ]),
    watch: compact([
      prov && prov.value >= 0 && `Money set aside for loans that may go bad: ${fmt(prov)}${prov.change_pct !== null ? ` (${chg(prov.change_pct)})` : ''}.`,
      prov && prov.value < 0 && `It released ${fmtMoney(-prov.value)} of money it had set aside for bad loans, because it now expects fewer losses.`,
      dep && dep.change_pct !== null && dep.change_pct < 0 && `Deposits shrank ${Math.abs(dep.change_pct).toFixed(1)}%, which can raise funding costs.`,
      c.sector === 'Payments' && 'Whether costs keep growing more slowly than revenue.'
    ])
  };
  if (!plain.watch.length) plain.watch.push('How the next annual report compares on the same scorecard.');

  const analyst = {
    headline: compact([line(rev, 'Revenue'), line(ni, 'net income'), eps && `diluted EPS ${fmt(eps)}`]).join('; ') + ` (${fy}).`,
    summary: compact([
      margin && `Net margin ${margin.value.toFixed(1)}%${margin.prior !== null ? ` vs ${margin.prior.toFixed(1)}%` : ''}.`,
      roe && `ROE (ending equity) ${roe.value.toFixed(1)}%${roe.prior !== null ? ` vs ${roe.prior.toFixed(1)}%` : ''}.`,
      eff && `Efficiency ratio ${eff.value.toFixed(1)}%${eff.prior !== null ? ` vs ${eff.prior.toFixed(1)}%` : ''}.`,
      line(nii, 'NII') && `${line(nii, 'NII')}.`,
      fcf && `FCF ${fmt(fcf)}${r('fcf_margin') ? `, ${r('fcf_margin').value.toFixed(1)}% of revenue` : ''}.`,
      assets && `Total assets ${fmt(assets)}.`
    ]).slice(0, 5),
    what_changed: compact([
      line(get('noninterest_income'), 'Noninterest income'),
      line(get('noninterest_expense'), (get('noninterest_expense') || {}).label || 'Noninterest expense'),
      line(dep, 'Deposits'),
      line(get('operating_cash_flow'), 'Operating cash flow')
    ]).map((s) => `${s}.`),
    watch: compact([
      line(prov, 'Provision for credit losses') && `${line(prov, 'Provision for credit losses')}.`,
      ltd && `Loan-to-deposit ${ltd.value.toFixed(1)}%${ltd.prior !== null ? ` vs ${ltd.prior.toFixed(1)}%` : ''}.`,
      bb && `Buybacks ${fmt(bb)}${bb.change_pct !== null ? ` (${chg(bb.change_pct)})` : ''}.`
    ])
  };
  if (!analyst.watch.length) analyst.watch.push('Track revenue growth against expense growth next year.');
  return { plain, analyst };
}

/* ------------------------------ verifier ------------------------------ */

const SCALE = { trillion: 1e12, t: 1e12, tn: 1e12, billion: 1e9, b: 1e9, bn: 1e9, million: 1e6, m: 1e6, mn: 1e6, thousand: 1e3, k: 1e3 };
const NUM_RE = /(-?\$?)\s?(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million|thousand|tn|bn|mn|[tbmk](?![a-z]))?\s*(%|percent|percentage points?|pp|bps|basis points)?/gi;

function candidates(c) {
  const usd = []; const pct = []; const raw = [];
  for (const m of c.metrics) {
    const vals = [m.value, m.prior].filter((v) => typeof v === 'number');
    if (vals.length === 2) vals.push(m.value - m.prior);
    (m.unit === 'USD' || m.unit === 'USD/share' ? usd : raw).push(...vals.map(Math.abs));
    if (m.change_pct !== null) pct.push(Math.abs(m.change_pct));
  }
  for (const r of c.ratios) {
    [r.value, r.prior].forEach((v) => typeof v === 'number' && pct.push(Math.abs(v)));
    if (pp(r) !== null) pct.push(Math.abs(pp(r)));
  }
  return { usd, pct, raw };
}

function verifyText(texts, c) {
  const cand = candidates(c);
  const years = new Set([c.fiscal_year, c.prior_fiscal_year]);
  let checked = 0; const unverified = [];
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const match of text.matchAll(NUM_RE)) {
      const [token, prefix, digits, scaleWord, pctWord] = match;
      const before = text.slice(Math.max(0, match.index - 3), match.index);
      const num = Number(digits.replace(/,/g, ''));
      if (!Number.isFinite(num)) continue;
      const decimals = (digits.split('.')[1] || '').length;
      const isUsd = prefix.includes('$');
      const scale = scaleWord ? SCALE[scaleWord.toLowerCase()] : 1;
      if (!isUsd && !scaleWord && !pctWord) {
        if (/FY\s?$/i.test(before) || years.has(num) || (Number.isInteger(num) && num >= 1990 && num <= 2100)) continue;
        if (Number.isInteger(num) && num <= 10) continue; // counts like "3 reasons" or "Item 1A"
      }
      checked += 1;
      let pool; let value = num; let tol;
      if (pctWord) {
        pool = cand.pct; if (/bps|basis/i.test(pctWord)) value = num / 100;
        tol = Math.max(0.051, 0.5 * 10 ** -decimals);
        if (/bps|basis/i.test(pctWord)) tol = 0.051;
        if (!pool.some((p) => Math.abs(p - value) <= tol)) unverified.push(token.trim());
        continue;
      }
      value = num * scale;
      pool = isUsd ? cand.usd : [...cand.usd, ...cand.raw, ...cand.pct];
      tol = 0.5 * 10 ** -decimals * scale;
      const ok = pool.some((p) => Math.abs(p - value) <= tol + 1e-9 && (p === 0 || Math.abs(p - value) / Math.abs(p) <= 0.05));
      if (!ok) unverified.push(token.trim());
    }
  }
  return { numbers_checked: checked, unverified };
}

const briefTexts = (brief) => ['plain', 'analyst'].flatMap((lvl) => {
  const b = brief[lvl] || {};
  return [b.headline, ...(b.summary || []), ...(b.what_changed || []), ...(b.watch || [])];
});

/* ------------------------------ local model ------------------------------ */

function getModelHost() {
  const baseUrl = process.env.LM_STUDIO_BASE_URL;
  if (!baseUrl) return null;
  const u = new URL(baseUrl);
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !(local && u.protocol === 'http:')) || u.username || u.password || u.search || u.hash) {
    throw new Error('LM_STUDIO_BASE_URL must be an HTTPS URL without embedded credentials or query parameters.');
  }
  const headers = {};
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
    headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), headers };
}

async function pickModel(host) {
  if (process.env.DECODED_MODEL) return process.env.DECODED_MODEL;
  return cached('decoded-model', 10 * 60 * 1000, async () => {
    const res = await axios.get(`${host.baseUrl}/models`, { headers: host.headers, timeout: 15000, maxRedirects: 0 });
    const id = res.data?.data?.[0]?.id;
    if (!id) throw new Error('No models available');
    return id;
  });
}

function factSheet(c) {
  const lines = c.metrics.map((m) => `- ${m.label}: FY${c.fiscal_year} ${fmt(m)}` +
    (m.prior !== null ? `; FY${c.prior_fiscal_year} ${fmtPrior(m)}` : '') + (m.change_pct !== null ? `; change ${chg(m.change_pct)}` : ''));
  c.ratios.forEach((r) => lines.push(`- ${r.label} (${r.formula_plain}): ${r.value.toFixed(1)}%` +
    (r.prior !== null ? ` vs ${r.prior.toFixed(1)}% prior (${pp(r) >= 0 ? '+' : ''}${pp(r).toFixed(1)} percentage points)` : '')));
  return lines.join('\n');
}

function validBrief(b) {
  const okList = (a, min, max) => Array.isArray(a) && a.length >= min && a.length <= max && a.every((s) => typeof s === 'string' && s.trim() && s.length <= 320);
  return ['plain', 'analyst'].every((lvl) => {
    const x = b?.[lvl];
    return x && typeof x.headline === 'string' && x.headline.trim() && x.headline.length <= 220 &&
      okList(x.summary, 3, 5) && okList(x.what_changed, 1, 5) && okList(x.watch, 1, 5);
  });
}

async function modelBrief(c) {
  const host = getModelHost();
  if (!host) return { brief: null, reason: 'model not configured' };
  try {
    const model = await pickModel(host);
    const system = 'You explain bank and financial-company annual reports (10-K) clearly. You never invent numbers: ' +
      'you may only use figures that appear in the fact sheet, written exactly as they appear there. Do not calculate new figures. ' +
      'Do not give investment advice or opinions about buying or selling. Reply with JSON only, no markdown.';
    const user = `Company: ${c.name} (${c.ticker}), sector: ${c.sector}. Fiscal year ${c.fiscal_year} 10-K vs fiscal year ${c.prior_fiscal_year}.\n` +
      `Fact sheet (from SEC XBRL data):\n${factSheet(c)}\n\n` +
      'Return exactly this JSON shape: {"plain":{"headline":"","summary":["3-5 short bullets"],"what_changed":["1-4"],"watch":["1-3"]},' +
      '"analyst":{"headline":"","summary":["3-5"],"what_changed":["1-4"],"watch":["1-3"]}}. ' +
      '"plain" is for a reader with no finance background: short sentences, explain terms. "analyst" is concise and uses standard terms (NII, ROE, efficiency ratio).';
    const res = await axios.post(`${host.baseUrl}/chat/completions`, {
      model, temperature: 0.2, max_tokens: 1100, stream: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    }, { headers: { ...host.headers, 'Content-Type': 'application/json' }, timeout: 75000, maxRedirects: 0 });
    const text = String(res.data?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    const start = text.indexOf('{'); const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { brief: null, reason: 'model returned no JSON' };
    let brief;
    try { brief = JSON.parse(text.slice(start, end + 1)); } catch { return { brief: null, reason: 'model returned invalid JSON' }; }
    if (!validBrief(brief)) return { brief: null, reason: 'model JSON did not match the brief shape' };
    const clean = (x) => ({ headline: x.headline.trim(), summary: x.summary.map((s) => s.trim()),
      what_changed: x.what_changed.map((s) => s.trim()), watch: x.watch.map((s) => s.trim()) });
    brief = { plain: clean(brief.plain), analyst: clean(brief.analyst) };
    const verification = verifyText(briefTexts(brief), c);
    if (verification.unverified.length) return { brief: null, reason: `unverified figures: ${verification.unverified.slice(0, 5).join(', ')}` };
    return { brief, verification, provider: `local:${model}` };
  } catch (error) {
    console.error('Decoded model brief failed:', error.response?.status || error.message);
    return { brief: null, reason: 'model unreachable' };
  }
}

/* ------------------------------ router ------------------------------ */

function decodedOriginGuard(req, res, next) {
  const origins = new Set((process.env.PORTFOLIO_ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean));
  if (origins.size === 0) return res.status(503).json({ error: '10-K, Decoded live mode is not configured.' });
  const origin = req.get('Origin');
  if (!origin || !origins.has(origin)) return res.status(403).json({ error: 'This origin is not allowed to use 10-K, Decoded.' });
  res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Max-Age', '600');
  res.set('Vary', 'Origin');
  res.set('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}

function createRateLimiter(limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS) {
  const hits = new Map();
  return function decodedRateLimit(req, res, next) {
    const now = Date.now();
    const recent = (hits.get(req.ip) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      res.set('Retry-After', String(Math.ceil((windowMs - (now - recent[0])) / 1000)));
      return res.status(429).json({ error: '10-K, Decoded request limit reached. Please try again in a few minutes.' });
    }
    recent.push(now);
    hits.set(req.ip, recent);
    if (hits.size > 5000) for (const [ip, ts] of hits) if (ts.every((t) => now - t >= windowMs)) hits.delete(ip);
    next();
  };
}

async function decodeTicker(ticker) {
  return cached(`result:${ticker}`, RESULT_TTL_MS, async () => {
    const entry = await resolveCompany(ticker);
    if (!entry) throw new HttpError(404, `Unknown ticker: ${ticker}.`);
    const data = await loadCompanyData(entry.cik);
    const company = buildCompany(ticker, entry.cik, entry.name, data);
    const ai = await modelBrief(company);
    if (ai.brief) {
      company.brief = ai.brief; company.verification = ai.verification; company.provider = ai.provider;
    } else {
      company.brief = templateBrief(company);
      company.verification = verifyText(briefTexts(company.brief), company);
      company.provider = 'template';
      company.ai_fallback_reason = ai.reason;
    }
    company.generated_at = new Date().toISOString();
    return company;
  });
}

/**
 * @param {object} [opts]
 * @param {Function} [opts.originGuard] origin/CORS middleware. Defaults to a guard that mirrors
 *   server.js assistantAccess (PORTFOLIO_ALLOWED_ORIGINS) without consuming the chat rate-limit quota.
 * @param {Function} [opts.assistantAccess] accepted as an alias for originGuard.
 */
function createDecodedRouter(opts = {}) {
  const router = express.Router();
  const guard = opts.originGuard || opts.assistantAccess || decodedOriginGuard;
  const limiter = createRateLimiter(opts.limit, opts.windowMs);
  router.use(guard);

  router.get('/health', (req, res) => {
    res.json({ ok: true, ai: Boolean(process.env.LM_STUDIO_BASE_URL) });
  });

  const validateTicker = (req, res, next) => {
    const ticker = String(req.params.ticker || '').toUpperCase();
    if (!/^[A-Z.\-]{1,6}$/.test(ticker)) return res.status(400).json({ error: 'Provide a ticker of 1-6 letters (dots or dashes allowed).' });
    req.decodedTicker = ticker;
    next();
  };

  router.get('/:ticker', validateTicker, limiter, async (req, res) => {
    const ticker = req.decodedTicker;
    let timer;
    try {
      const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new HttpError(504, 'Decoding took too long. Please try again.')), REQUEST_DEADLINE_MS); });
      const company = await Promise.race([decodeTicker(ticker), deadline]);
      res.json(company);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error('Decoded request failed:', error);
      res.status(status).json({ error: status === 500 ? 'Something went wrong while decoding this filing.' : error.message });
    } finally {
      clearTimeout(timer);
    }
  });

  return router;
}

module.exports = { createDecodedRouter, verifyText, templateBrief, buildCompany };
