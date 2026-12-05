const commoditySelect = document.querySelector("#commodity-select");
const benchmarkSelect = document.querySelector("#benchmark-select");
const modelSelect = document.querySelector("#model-select");
const replayMonth = document.querySelector("#replay-month");
let snapshot;
let recordChart;
let marketChart;
const MODEL_LABELS = {
  logistic_regression: "Logistic regression",
  hist_gradient_boosting: "Histogram gradient boosting",
};
const BRIEF_SOURCE_LABELS = {
  return_21d: "21-session return",
  volatility_21d_annualized: "21-session volatility",
  drawdown_from_252_session_high: "one-year drawdown",
  probability_negative_return_next_30d: "30-day loss probability",
  probability_logistic_regression: "logistic-regression estimate",
  probability_hist_gradient_boosting: "gradient-boosting estimate",
  selected_model_brier: "walk-forward Brier score",
  prevalence_baseline_brier: "prevalence baseline",
  folds_with_better_brier: "test-window results",
  historical_30d_var_95: "historical 30-day 5th percentile",
  historical_30d_cvar_95: "historical worst-5% average",
};

const percent = (value, digits = 1) =>
  Number.isFinite(Number(value))
    ? `${(Number(value) * 100).toFixed(digits)}%`
    : "—";
const number = (value, digits = 3) =>
  Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
const dateLabel = (value) =>
  new Date(`${value}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

function addOption(select, value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function appendCell(row, value, className = "") {
  const cell = document.createElement("td");
  cell.textContent = value;
  if (className) cell.className = className;
  row.append(cell);
}

function setText(selector, value) {
  document.querySelector(selector).textContent = value;
}

function getComparison() {
  return snapshot.comparisons[`${commoditySelect.value}_vs_${benchmarkSelect.value}`];
}

function getSelectedModel(comparison) {
  return comparison.models[modelSelect.value];
}

function populateControls() {
  const commodities = snapshot.assets.filter((asset) => asset.group === "Commodity");
  const benchmarks = snapshot.assets.filter((asset) => asset.group !== "Commodity");
  for (const asset of commodities) addOption(commoditySelect, asset.id, `${asset.label} (${asset.ticker})`);
  for (const asset of benchmarks) addOption(benchmarkSelect, asset.id, `${asset.label} (${asset.ticker})`);
  for (const [model, label] of Object.entries(MODEL_LABELS)) addOption(modelSelect, model, label);
  commoditySelect.value = "gold";
  benchmarkSelect.value = "us_equity";
  modelSelect.value = "logistic_regression";
}

function renderForecast(comparison) {
  const selectedModel = getSelectedModel(comparison);
  const otherModelName = modelSelect.value === "logistic_regression"
    ? "hist_gradient_boosting"
    : "logistic_regression";
  const otherModel = comparison.models[otherModelName];
  const selectedProbability = comparison[`probability_${modelSelect.value}`];
  const otherProbability = comparison[`probability_${otherModelName}`];
  const delta = selectedModel.metrics.brier_score - comparison.baseline_metrics.brier_score;
  const otherDelta = otherModel.metrics.brier_score - comparison.baseline_metrics.brier_score;
  const lossRisk = snapshot.assets.find((asset) => asset.id === comparison.commodity);
  const benchmarkLossRisk = snapshot.assets.find((asset) => asset.id === comparison.benchmark);
  const lossRiskDelta = lossRisk.loss_model_brier_score - lossRisk.loss_baseline_brier_score;
  const benchmarkLossDelta = benchmarkLossRisk.loss_model_brier_score - benchmarkLossRisk.loss_baseline_brier_score;
  setText("#model-name", MODEL_LABELS[modelSelect.value].toUpperCase());
  setText("#probability", percent(selectedProbability));
  setText("#probability-copy", `probability ${comparison.commodity_label.toLowerCase()} outperforms ${comparison.benchmark_label.toLowerCase()}`);
  setText("#forecast-asof", `AS OF ${dateLabel(comparison.as_of_date).toUpperCase()}`);
  setText("#challenger-probability", percent(otherProbability));
  setText("#challenger-name", `${MODEL_LABELS[otherModelName]} · Brier ${number(otherModel.metrics.brier_score)}`);
  setText("#base-rate-delta", `${delta >= 0 ? "+" : ""}${delta.toFixed(4)}`);
  setText("#forecast-caption", `The training labels end ${dateLabel(comparison.training_labels_through)}. No position sizing or trade instruction is generated.`);
  setText("#selected-brier-label", `${MODEL_LABELS[modelSelect.value].toUpperCase()} BRIER`);
  setText("#brier-score", number(selectedModel.metrics.brier_score));
  setText("#brier-vs-baseline", `${delta >= 0 ? "+" : ""}${delta.toFixed(4)} vs. prevalence baseline`);
  setText("#challenger-brier-label", `${MODEL_LABELS[otherModelName].toUpperCase()} BRIER`);
  setText("#challenger-brier", number(otherModel.metrics.brier_score));
  setText("#challenger-brier-vs-baseline", `${otherDelta >= 0 ? "+" : ""}${otherDelta.toFixed(4)} vs. prevalence baseline`);
  setText("#roc-auc", number(selectedModel.metrics.roc_auc));
  setText("#test-windows", `${comparison.fold_count} × 126`);
  setText("#test-window-dates", `${dateLabel(comparison.first_test_date)} — ${dateLabel(comparison.last_test_date)}`);
  setText("#selected-loss-risk", percent(lossRisk.probability_negative_return_next_30d));
  setText("#selected-loss-risk-caption", `${comparison.commodity_label} · loss-model Brier ${number(lossRisk.loss_model_brier_score)} (${lossRiskDelta >= 0 ? "+" : ""}${lossRiskDelta.toFixed(4)} vs base)`);
  setText(
    "#evidence-copy",
    `Relative outperformance is not a positive-return probability; both assets can lose value. ${MODEL_LABELS[modelSelect.value]} beat the prevalence Brier baseline in ${selectedModel.folds_with_better_brier} of ${comparison.fold_count} windows. The 30-day loss model is ${lossRiskDelta <= 0 ? "better" : "worse"} than baseline for ${comparison.commodity_label} and ${benchmarkLossDelta <= 0 ? "better" : "worse"} for ${comparison.benchmark_label}.`,
  );
  setText("#loss-model-note", `Separate logistic loss models; Brier deltas vs. base: ${comparison.commodity_label} ${lossRiskDelta >= 0 ? "+" : ""}${lossRiskDelta.toFixed(4)}, ${comparison.benchmark_label} ${benchmarkLossDelta >= 0 ? "+" : ""}${benchmarkLossDelta.toFixed(4)}. These probabilities are experimental and not validated as reliable risk forecasts.`);

  const riskBody = document.querySelector("#risk-table-body");
  riskBody.replaceChildren();
  const relevantAssets = new Set([comparison.commodity, comparison.benchmark]);
  const currentAssets = snapshot.assets.filter((asset) => relevantAssets.has(asset.id));
  for (const asset of currentAssets) {
    const row = document.createElement("tr");
    appendCell(row, `${asset.label} (${asset.ticker})`);
    appendCell(row, percent(asset.return_21d));
    appendCell(row, percent(asset.volatility_21d_annualized));
    appendCell(row, percent(asset.drawdown_from_252_session_high));
    appendCell(row, percent(asset.probability_negative_return_next_30d));
    appendCell(row, percent(asset.historical_30d_var_95));
    appendCell(row, percent(asset.historical_30d_cvar_95));
    riskBody.append(row);
  }
  const sampleCount = Math.min(...currentAssets.map((asset) => asset.historical_30d_observations));
  setText("#risk-sample-note", `Historical 30-day tail estimates use up to ${sampleCount.toLocaleString()} overlapping observations per proxy. The 5th percentile is VaR-like; the worst-5% average is CVaR-like. Both are historical, not predictive.`);

  renderRecord(comparison, selectedModel);
  renderMarketTrend(comparison);
  renderAiBrief(comparison);
  renderFolds(selectedModel);
  renderCalibration(selectedModel);
  renderDecisionReplay(selectedModel);
}

function renderDecisionReplay(model) {
  const rows = model.monthly_record;
  if (!rows?.length || !replayMonth) return;

  replayMonth.max = String(rows.length - 1);
  replayMonth.disabled = false;
  const index = Math.min(Number(replayMonth.value) || 0, rows.length - 1);
  replayMonth.value = String(index);
  const row = rows[index];
  const monthDate = new Date(`${row.month}-01T00:00:00`);
  const monthLabel = monthDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const probability = row.model_probability;
  const observed = row.observed_outperformance_rate;
  const forecastError = Math.abs(probability - observed);
  const favoredSide = probability >= 0.5 ? "commodity outperformance" : "benchmark outperformance";
  const observedSide = observed >= 0.5 ? "commodity outperformance" : "benchmark outperformance";

  setText("#replay-month-label", monthLabel);
  setText("#replay-probability", percent(probability));
  setText("#replay-direction", `Model leaned toward ${favoredSide}.`);
  setText("#replay-baseline", percent(row.baseline_probability));
  setText("#replay-observed", percent(observed));
  setText("#replay-error", `${(forecastError * 100).toFixed(1)} points`);

  const reflection = forecastError < 0.1
    ? `The estimate was relatively close to the observed rate. In this month, ${observedSide} occurred in ${percent(observed)} of the overlapping test outcomes.`
    : `${forecastError >= 0.35 ? "A substantial miss" : "A meaningful gap"}: the model leaned toward ${favoredSide}, while ${observedSide} occurred in ${percent(observed)} of the overlapping test outcomes. This is why a probability needs calibration evidence, not just a compelling point estimate.`;
  setText("#replay-reflection", reflection);
  document.querySelector(".replay-result").dataset.direction =
    (probability >= 0.5) === (observed >= 0.5) ? "aligned" : "diverged";
}

function jumpToReplayPreset(preset) {
  const rows = getSelectedModel(getComparison()).monthly_record;
  if (!rows?.length) return;
  const indexByPreset = {
    closest: (row) => Math.abs(row.model_probability - row.observed_outperformance_rate),
    overconfident: (row) => Math.abs(row.model_probability - row.observed_outperformance_rate),
    strong: (row) => Math.abs(row.model_probability - 0.5),
  };
  const score = indexByPreset[preset];
  if (!score) return;
  const selectedIndex = rows.reduce((bestIndex, row, index) => {
    const currentScore = score(row);
    const bestScore = score(rows[bestIndex]);
    if (preset === "closest") return currentScore < bestScore ? index : bestIndex;
    return currentScore > bestScore ? index : bestIndex;
  }, 0);
  replayMonth.value = String(selectedIndex);
  renderDecisionReplay(getSelectedModel(getComparison()));
}

function renderMarketTrend(comparison) {
  const history = snapshot.normalized_history_252_sessions;
  const endDate = new Date(`${snapshot.snapshot_end}T00:00:00Z`).getTime();
  const cutoff = endDate - 30 * 24 * 60 * 60 * 1000;
  const series = history.filter((row) => {
    const timestamp = new Date(`${row.date}T00:00:00Z`).getTime();
    return timestamp >= cutoff && row[comparison.commodity] && row[comparison.benchmark];
  });
  const commodityBase = series[0]?.[comparison.commodity];
  const benchmarkBase = series[0]?.[comparison.benchmark];
  const legend = document.querySelector("#market-chart-legend");
  legend.replaceChildren();
  for (const [label, className] of [
    [`${comparison.commodity_label} (${snapshot.assets.find((asset) => asset.id === comparison.commodity).ticker})`, "legend-commodity"],
    [`${comparison.benchmark_label} (${snapshot.assets.find((asset) => asset.id === comparison.benchmark).ticker})`, "legend-benchmark"],
  ]) {
    const entry = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.className = className;
    entry.append(swatch, document.createTextNode(label.toUpperCase()));
    legend.append(entry);
  }

  if (marketChart) marketChart.destroy();
  const canvas = document.querySelector("#market-chart");
  marketChart = new Chart(canvas, {
    type: "line",
    data: {
      labels: series.map((row) => row.date.slice(5)),
      datasets: [
        {
          label: comparison.commodity_label,
          data: series.map((row) => (row[comparison.commodity] / commodityBase - 1) * 100),
          borderColor: "#e1aa22",
          backgroundColor: "#e1aa22",
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: comparison.benchmark_label,
          data: series.map((row) => (row[comparison.benchmark] / benchmarkBase - 1) * 100),
          borderColor: "#176d7a",
          backgroundColor: "#176d7a",
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (context) => `${context.dataset.label}: ${context.raw >= 0 ? "+" : ""}${context.raw.toFixed(2)}%`,
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: "#6d7d75", maxTicksLimit: 7, maxRotation: 0 } },
        y: {
          title: { display: true, text: "Return from start of window", color: "#6d7d75" },
          ticks: { color: "#6d7d75", callback: (value) => `${value > 0 ? "+" : ""}${value}%` },
          grid: { color: "#e5ebe5" },
        },
      },
    },
  });
  setText(
    "#market-chart-note",
    `${dateLabel(series[0].date)} to ${dateLabel(snapshot.snapshot_end)}. Adjusted returns rebased to zero; this trailing chart is not the next-30-day forecast.`,
  );
}

function renderAiBrief(comparison) {
  const root = document.querySelector("#ai-brief-content");
  root.replaceChildren();
  const briefSnapshot = snapshot.ai_brief;
  const brief = briefSnapshot?.briefs?.[comparison.comparison];
  if (briefSnapshot?.status !== "generated" || !brief) {
    const note = document.createElement("p");
    note.className = "ai-unavailable";
    note.textContent = briefSnapshot?.status === "unavailable"
      ? "AI commentary could not be generated for this snapshot. The model metrics and risk calculations above remain available."
      : "AI commentary is not configured for this snapshot. Add OPENAI_API_KEY and OPENAI_MODEL to the publishing workflow; no key is used in this page.";
    root.append(note);
    setText("#ai-brief-meta", "No generated LLM text is being shown. All forecasts and risk measures above are computed independently.");
    return;
  }

  const overview = document.createElement("p");
  overview.textContent = brief.overview;
  root.append(overview);
  for (const observation of brief.observations) {
    const paragraph = document.createElement("p");
    paragraph.textContent = observation;
    root.append(paragraph);
  }
  const caveat = document.createElement("p");
  caveat.textContent = brief.risk_caveat;
  root.append(caveat);
  const sources = document.createElement("p");
  sources.className = "ai-sources";
  sources.textContent = `GROUNDED IN: ${brief.source_metrics.map((metric) => BRIEF_SOURCE_LABELS[metric]).join(" · ")}`;
  root.append(sources);
  const generatedAt = briefSnapshot.generated_at_utc
    ? new Date(briefSnapshot.generated_at_utc).toLocaleString()
    : "unknown time";
  setText(
    "#ai-brief-meta",
    `Generated by ${briefSnapshot.model || "the configured LLM"} · ${generatedAt}. Qualitative commentary may be inaccurate; use the cited metrics as the source of record.`,
  );
}

function renderRecord(comparison, model) {
  const rows = model.monthly_record;
  if (recordChart) recordChart.destroy();
  const canvas = document.querySelector("#record-chart");
  recordChart = new Chart(canvas, {
    type: "line",
    data: {
      labels: rows.map((row) => row.month),
      datasets: [
        {
          label: "Model probability",
          data: rows.map((row) => row.model_probability),
          borderColor: "#176d7a",
          backgroundColor: "#176d7a",
          borderWidth: 2,
          pointRadius: 1.5,
          tension: 0.18,
        },
        {
          label: "Base rate",
          data: rows.map((row) => row.baseline_probability),
          borderColor: "#e1aa22",
          backgroundColor: "#e1aa22",
          borderWidth: 1.5,
          borderDash: [5, 4],
          pointRadius: 0,
        },
        {
          label: "Observed",
          data: rows.map((row) => row.observed_outperformance_rate),
          borderColor: "#dc523d",
          backgroundColor: "#dc523d",
          borderWidth: 1.5,
          pointRadius: 1.5,
          tension: 0.18,
        },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (context) => `${context.dataset.label}: ${percent(context.raw)}` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: "#6d7d75", maxTicksLimit: 8, maxRotation: 0 } },
        y: { min: 0, max: 1, ticks: { color: "#6d7d75", callback: (value) => percent(value, 0) }, grid: { color: "#e5ebe5" } },
      },
    },
  });
}

function renderFolds(model) {
  const body = document.querySelector("#fold-table-body");
  body.replaceChildren();
  for (const fold of model.fold_metrics) {
    const row = document.createElement("tr");
    appendCell(row, String(fold.fold).padStart(2, "0"));
    appendCell(row, `${fold.test_start} — ${fold.test_end}`);
    appendCell(row, number(fold.model_brier_score));
    appendCell(row, number(fold.baseline_brier_score));
    appendCell(row, number(fold.model_roc_auc));
    body.append(row);
  }
}

function renderCalibration(model) {
  const body = document.querySelector("#calibration-table-body");
  body.replaceChildren();
  for (const bin of model.calibration) {
    const row = document.createElement("tr");
    appendCell(row, `${percent(bin.bin_lower, 0)}–${percent(bin.bin_upper, 0)}`);
    appendCell(row, percent(bin.mean_predicted_probability));
    appendCell(row, percent(bin.observed_outperformance_rate));
    appendCell(row, String(bin.count));
    body.append(row);
  }
}

function renderUniverse() {
  const root = document.querySelector("#universe-grid");
  for (const asset of snapshot.assets) {
    const item = document.createElement("div");
    item.className = "universe-item";
    const name = document.createElement("span");
    name.className = "universe-name";
    name.textContent = asset.label;
    const tag = document.createElement("span");
    tag.className = "universe-tag";
    tag.textContent = asset.group.toUpperCase();
    const symbol = document.createElement("span");
    symbol.className = "universe-symbol";
    symbol.textContent = asset.ticker;
    tag.append(symbol);
    item.append(name, tag);
    root.append(item);
  }
}

function renderMarketMeta() {
  setText("#source-date", `DATA THROUGH ${snapshot.snapshot_end}`);
  setText("#data-range", `SAMPLE ${snapshot.snapshot_start} — ${snapshot.snapshot_end} · ${snapshot.row_count.toLocaleString()} SESSIONS`);
  const latestDate = new Date(`${snapshot.snapshot_end}T00:00:00Z`);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const ageDays = Math.floor((today - latestDate) / 86_400_000);
  const stale = ageDays > 5;
  document.querySelector("#freshness-status").classList.toggle("stale", stale);
  setText("#freshness-label", stale ? `STALE DATA · ${ageDays}D OLD` : "DATA CURRENT");
}

async function start() {
  try {
    snapshot = window.CROSS_ASSET_RISK_SNAPSHOT;
    if (!snapshot) throw new Error("The bundled dashboard snapshot did not load");
    renderMarketMeta();
    populateControls();
    renderUniverse();
    renderForecast(getComparison());
    replayMonth.addEventListener("input", () => renderDecisionReplay(getSelectedModel(getComparison())));
    document.querySelectorAll("[data-replay-preset]").forEach((button) => {
      button.addEventListener("click", () => jumpToReplayPreset(button.dataset.replayPreset));
    });
    commoditySelect.addEventListener("change", () => renderForecast(getComparison()));
    benchmarkSelect.addEventListener("change", () => renderForecast(getComparison()));
    modelSelect.addEventListener("change", () => renderForecast(getComparison()));
  } catch (error) {
    document.querySelector("#load-error").hidden = false;
    const hint = window.location.protocol === "file:"
      ? " Open the site through an HTTP(S) server; browsers block this local data request from file:// pages."
      : " Confirm the deployment includes risk-model/dashboard/data/dashboard.json.";
    document.querySelector("#load-error p").textContent = `${error.message}.${hint} The bundled snapshot is already included; rebuilding the model pipeline is not required.`;
  }
}

start();
