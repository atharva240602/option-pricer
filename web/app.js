import { Chart, fmt } from "./charts.js";
import { fast, slow, coalesce, $, COL, money, num, signed } from "./engine.js";
import { bsBreakdown } from "./bsmath.js";
import { state, params, onChange, changed } from "./state.js";
import { initVerify, updateVerify } from "./verify.js";
import { initMarket } from "./market.js";

// ===========================================================================
// Inputs
// ===========================================================================
const SLIDERS = [
  { key: "spot", label: "Spot S", min: 25, max: 250, step: 0.5, dyn: true },
  { key: "strike", label: "Strike K", min: 25, max: 250, step: 0.5, dyn: true },
  { key: "vol", label: "Volatility σ (%)", min: 0.01, max: 1.5, step: 0.0025, pct: true },
  { key: "rate", label: "Rate r (%)", min: -0.02, max: 0.15, step: 0.0005, pct: true },
  { key: "dividend", label: "Dividend yield q (%)", min: 0, max: 0.1, step: 0.0005, pct: true },
  { key: "expiry", label: "Time to expiry T (yrs)", min: 0.005, max: 5, step: 0.005, dec: 4 },
  { key: "steps", label: "Averaging fixings n", min: 1, max: 252, step: 1, int: true, asianOnly: true },
];
const inputs = {};

function showValue(s, v) {
  return s.pct ? (v * 100).toFixed(2) : s.int ? String(v) : (+v).toFixed(s.dec || 2);
}

// Spot and strike sliders re-centre around the typed value, so SPY at 727 and a $40 stock both work.
function recentre(s, v) {
  if (!s.dyn) return;
  const r = inputs[s.key].range;
  r.min = Math.max(0.01, +(v * 0.25).toPrecision(2));
  r.max = +(v * 2.5).toPrecision(2);
  r.step = v > 400 ? 1 : v > 40 ? 0.5 : 0.05;
}

function buildInputs() {
  const host = $("market-inputs");
  for (const s of SLIDERS) {
    const el = document.createElement("div");
    el.className = "slider";
    if (s.asianOnly) el.dataset.asian = "1";
    el.innerHTML = `<div class="top-row"><span>${s.label}</span><input type="number" step="any" /></div>
      <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" />`;
    const numEl = el.querySelector('input[type="number"]');
    const range = el.querySelector('input[type="range"]');
    inputs[s.key] = { num: numEl, range, s };
    range.addEventListener("input", () => {
      state[s.key] = s.int ? Math.round(+range.value) : +range.value;
      numEl.value = showValue(s, state[s.key]);
      if (s.key === "expiry") syncExpiryDate();
      changed();
    });
    numEl.addEventListener("change", () => {
      let v = +numEl.value;
      if (!Number.isFinite(v)) return void (numEl.value = showValue(s, state[s.key]));
      if (s.pct) v /= 100;
      if (s.int) v = Math.round(v);
      if (s.dyn) v = Math.max(0.01, v);
      else v = Math.min(Math.max(v, s.min), s.key === "expiry" ? 30 : s.max);
      state[s.key] = v;
      recentre(s, v);
      range.value = v;
      numEl.value = showValue(s, v);
      if (s.key === "expiry") syncExpiryDate();
      changed();
    });
    host.appendChild(el);
  }
  syncInputs();
}

// Push state into every control (used after the Market tab loads a quote).
export function syncInputs() {
  for (const { num: n, range, s } of Object.values(inputs)) {
    recentre(s, state[s.key]);
    range.value = state[s.key];
    n.value = showValue(s, state[s.key]);
  }
  document.querySelectorAll(".seg").forEach((seg) =>
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.value === state[seg.dataset.key])));
  $("qty").value = state.qty;
  $("mult").value = state.mult;
  syncExpiryDate();
  syncContractUI();
}

function syncExpiryDate() {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + Math.round(state.expiry * 365));
  $("expiry-date").value = d.toISOString().slice(0, 10);
  $("expiry-hint").textContent = `${Math.round(state.expiry * 365)} calendar days (ACT/365).`;
}

function bindControls() {
  document.querySelectorAll(".seg").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      state[seg.dataset.key] = b.dataset.value;
      syncInputs();
      changed();
    });
  });
  $("expiry-date").addEventListener("change", (e) => {
    const t = new Date(e.target.value + "T12:00:00");
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days = Math.round((t - today) / 86400000);
    if (!Number.isFinite(days)) return;
    state.expiry = Math.max(1, days) / 365;
    syncInputs();
    changed();
  });
  $("qty").addEventListener("change", (e) => { state.qty = +e.target.value || 0; changed("position"); });
  $("mult").addEventListener("change", (e) => { state.mult = Math.max(1, +e.target.value || 1); changed("position"); });
  $("paths").addEventListener("change", (e) => { state.paths = +e.target.value; changed("mc"); });
  $("seed").addEventListener("change", (e) => { state.seed = Math.max(0, Math.round(+e.target.value || 0)); changed("mc"); });
  $("antithetic").addEventListener("change", (e) => { state.antithetic = e.target.checked; changed("mc"); });
  $("controlVariate").addEventListener("change", (e) => { state.controlVariate = e.target.checked; changed("mc"); });
  $("curve-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $("curve-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    curveTab = b.dataset.g;
    drawCurve();
  });
  $("scen-mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $("scen-mode").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    scenMode = b.dataset.m;
    renderScenario();
  });
}

function syncContractUI() {
  const c = state.contract;
  document.querySelectorAll("[data-asian]").forEach((el) => (el.style.display = c === "asian" ? "" : "none"));
  $("mc-inputs").classList.toggle("disabled", c === "american");
}

// ===========================================================================
// Views
// ===========================================================================
const VIEWS = ["price", "market", "verify", "about"];
let currentView = "price";
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "price";
  currentView = v;
  for (const id of VIEWS) $(`view-${id}`).hidden = id !== v;
  document.querySelectorAll("#views a").forEach((a) => a.classList.toggle("on", a.dataset.view === v));
  if (v === "verify") updateVerify();
  window.scrollTo(0, 0);
}
export const isVisible = (v) => currentView === v;

// ===========================================================================
// Price view
// ===========================================================================
let quote = { price: NaN };       // headline value per share for the selected contract
let greeks = null;                // per-option Greeks for the selected contract
let methods = [];                 // rows for the methods table
let mcRow = null;
let grid = null, scenMode = "pnl";
let curve = null, curveTab = "price", lastBS = null, lastTree = null, asianCurve = null;
let engineReady = false;
const t0 = performance.now();

function markReady() {
  if (engineReady) return;
  engineReady = true;
  const ms = Math.round(performance.now() - t0);
  const el = $("engine-status");
  el.classList.add("ready");
  el.innerHTML = `<span class="dot"></span>C++ engine · wasm · ${ms} ms`;
  $("about-engine").textContent = `WebAssembly engine loaded in ${ms} ms`;
}

function showError(e) {
  console.error(e);
  $("q-sub").innerHTML = `<span class="bad">${String(e.message || e).replace("Error: ", "")}</span>`;
}

const updatePrice = coalesce(async () => {
  const p = params();
  const bs = await fast.get("blackScholes", p);
  markReady();
  lastBS = bs;
  const kind = p.contract;
  const { result: tree, ms: treeMs } = await fast.call("binomial", p, 1000);
  lastTree = tree;

  if (kind === "european") {
    quote = { price: bs.price, method: "Black–Scholes" };
    greeks = bs;
    methods = [
      { name: "Black–Scholes", meta: "closed form", price: bs.price, ref: true },
      { name: "Binomial tree", meta: `1,000 steps · ${treeMs.toFixed(1)} ms`, price: tree.european, diff: tree.european - bs.price },
    ];
  } else if (kind === "american") {
    quote = { price: tree.american, method: "binomial tree, 1,000 steps" };
    methods = [
      { name: "Binomial tree, American", meta: `1,000 steps · ${treeMs.toFixed(1)} ms`, price: tree.american, ref: true },
      { name: "Binomial tree, European", meta: "same tree, no early exercise", price: tree.european, diff: tree.european - tree.american },
      { name: "Black–Scholes, European", meta: "closed form", price: bs.price, diff: bs.price - tree.american },
      { name: "Early-exercise premium", meta: "American − European (tree)", price: tree.american - tree.european },
    ];
    greeks = await bumpGreeks((q) => fast.get("binomial", q, 500).then((r) => r.american), p);
  } else {
    const geo = await fast.get("geometricAsian", p, p.steps);
    if (!Number.isFinite(quote.price) || quote.contract !== "asian") quote = { price: NaN, method: "Monte Carlo" };
    methods = [
      { name: "Geometric-average Asian", meta: "closed form · the control variate", price: geo.price },
      { name: "European (Black–Scholes)", meta: "no averaging, for context", price: bs.price },
    ];
  }
  quote.contract = kind;
  renderQuote();
  renderMethods();
  renderGreeks();

  // Value-vs-spot curve.
  const lo = Math.max(0.01, Math.min(0.3 * p.strike, 0.8 * p.spot));
  const hi = Math.max(1.8 * p.strike, 1.2 * p.spot);
  curve = await fast.get("spotCurve", p, lo, hi, 161, kind === "american" ? 200 : 0);
  curve.params = p;
  asianCurve = null;
  if (kind === "asian") {
    const xs = Array.from({ length: 41 }, (_, i) => lo + ((hi - lo) * i) / 40);
    const ys = await Promise.all(xs.map((s) => fast.get("geometricAsian", { ...p, spot: s }, p.steps).then((r) => r.price)));
    asianCurve = { x: xs, y: ys };
  }
  drawCurve();

  if (kind !== "asian") {
    grid = { p, values: await fast.get("scenarioGrid", p, SPOT_SHOCKS, VOL_SHOCKS) };
    renderScenario();
  }
}, showError);

// Monte Carlo runs on the slow worker; for Asians it also produces the headline price and Greeks.
const runMC = coalesce(async () => {
  const p = params();
  if (p.contract === "american") { mcRow = null; renderMethods(); return; }
  mcRow = { name: "Monte Carlo", meta: "running…", price: NaN, pending: true };
  renderMethods();
  const r = await slow.get("monteCarlo", p);
  const vr = p.antithetic || p.controlVariate;
  const tech = [p.antithetic && "antithetic", p.controlVariate && "control variate"].filter(Boolean).join(" + ") || "plain";
  mcRow = {
    name: "Monte Carlo", price: r.price, se: r.stdError, ci: [r.ciLow, r.ciHigh],
    meta: `${fmt.si(r.paths)} paths · ${tech}`,
    meta2: `${r.elapsedMs.toFixed(0)} ms · ${(r.paths / r.elapsedMs / 1e3).toFixed(1)}M paths/s` +
      (vr ? ` · variance ÷${r.varianceReduction.toFixed(r.varianceReduction >= 100 ? 0 : 1)}` : ""),
  };
  if (p.contract === "european") {
    mcRow.diff = r.price - lastBS.price;
    mcRow.z = mcRow.diff / r.stdError;
    renderMethods();
  } else {
    quote = { price: r.price, se: r.stdError, method: `Monte Carlo, ${fmt.si(r.paths)} paths`, contract: "asian" };
    mcRow.ref = true;
    renderQuote();
    renderMethods();
    greeks = null;
    renderGreeks();
    greeks = await bumpGreeks((q) => slow.get("monteCarlo", { ...q, paths: 200_000 }).then((x) => x.price), p);
    renderGreeks();
    grid = { p, values: await slow.get("scenarioGrid", p, SPOT_SHOCKS, VOL_SHOCKS) };
    renderScenario();
  }
}, showError);

// Greeks by central finite differences of any pricer. Used for American (tree) and Asian
// (Monte Carlo with common random numbers: every bump reuses the same seed).
async function bumpGreeks(price, p) {
  const h = 0.01 * p.spot, dv = 0.01, dr = 0.001, dt = Math.min(1 / 365, p.expiry / 2);
  const [v0, up, dn, vu, vd, tt, ru, rd] = await Promise.all([
    price(p), price({ ...p, spot: p.spot + h }), price({ ...p, spot: p.spot - h }),
    price({ ...p, vol: p.vol + dv }), price({ ...p, vol: Math.max(0.001, p.vol - dv) }),
    price({ ...p, expiry: p.expiry - dt }), price({ ...p, rate: p.rate + dr }), price({ ...p, rate: p.rate - dr }),
  ]);
  return {
    delta: (up - dn) / (2 * h), gamma: (up - 2 * v0 + dn) / (h * h),
    vega: (vu - vd) / (2 * dv), theta: ((tt - v0) / dt) * 1, rho: (ru - rd) / (2 * dr), bumped: true,
  };
}

function renderQuote() {
  const p = params();
  const name = `${p.contract[0].toUpperCase() + p.contract.slice(1)} ${p.type}`;
  $("q-label").textContent = `${name} · ${quote.method || ""}`;
  $("q-price").textContent = Number.isFinite(quote.price) ? quote.price.toFixed(4) : "…";
  const pos = quote.price * p.qty * p.mult;
  $("q-sub").textContent = Number.isFinite(quote.price)
    ? `${quote.se ? `± ${quote.se.toFixed(4)} s.e. · ` : ""}position ${money(pos)}  (${p.qty} × ${p.mult})`
    : "simulating…";

  const intrinsic = Math.max(0, p.type === "call" ? p.spot - p.strike : p.strike - p.spot);
  const be = p.type === "call" ? p.strike + quote.price : p.strike - quote.price;
  const b = bsBreakdown(p);
  const facts = [
    ["Intrinsic", num(intrinsic, 2)],
    ["Time value", num(quote.price - intrinsic, 2)],
    ["Breakeven", num(be, 2)],
    ["P(ITM)*", Number.isFinite(b.probITM) ? `${(b.probITM * 100).toFixed(1)}%` : "—"],
  ];
  $("q-facts").innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  $("q-facts").title = "*Risk-neutral probability of finishing in the money: N(d₂) for calls, N(−d₂) for puts.";
}

function renderMethods() {
  const rows = [...methods];
  if (mcRow) rows.splice(state.contract === "asian" ? 0 : rows.length, 0, mcRow);
  const head = `<thead><tr><th>Method</th><th class="n">Price</th><th class="n">${state.contract === "european" ? "vs exact" : "vs reference"}</th></tr></thead>`;
  const body = rows.map((r) => {
    let cmp = "";
    if (r.z !== undefined) cmp = `${signed(r.diff)}<span class="meta ${Math.abs(r.z) < 3 ? "good" : "bad"}">${signed(r.z, 1)} s.e.</span>`;
    else if (r.diff !== undefined) cmp = signed(r.diff);
    const price = r.pending ? "…" : num(r.price);
    const ci = r.ci ? `<span class="meta">± ${r.se.toFixed(4)}</span><span class="meta">[${r.ci[0].toFixed(3)}, ${r.ci[1].toFixed(3)}]</span>` : "";
    return `<tr><td>${r.name}${r.ref ? '<span class="refchip">reference</span>' : ""}<span class="meta">${r.meta || ""}</span>` +
      (r.meta2 ? `<span class="meta">${r.meta2}</span>` : "") + `</td><td class="n">${price}${ci}</td><td class="n">${cmp}</td></tr>`;
  }).join("");
  $("methods").innerHTML = head + `<tbody>${body}</tbody>`;
}

function renderGreeks() {
  const p = params();
  const k = p.qty * p.mult;
  if (!greeks) {
    $("greeks").innerHTML = `<tbody><tr><td class="muted">Waiting for Monte Carlo…</td></tr></tbody>`;
    $("greeks-hint").textContent = "";
    return;
  }
  const g = greeks;
  const rows = [
    ["Delta", g.delta, g.delta * k, (v) => `${v.toFixed(1)} sh`, "shares-equivalent"],
    ["Gamma", g.gamma, g.gamma * k, (v) => `${v.toFixed(2)} sh`, "delta change per $1 move"],
    ["Vega", g.vega / 100, (g.vega / 100) * k, (v) => money(v), "per 1 vol point"],
    ["Theta", g.theta / 365, (g.theta / 365) * k, (v) => money(v), "per calendar day"],
    ["Rho", g.rho / 100, (g.rho / 100) * k, (v) => money(v), "per 1% rate"],
  ];
  $("greeks").innerHTML = `<thead><tr><th>Greek</th><th class="n">Per option</th><th class="n">Position</th></tr></thead><tbody>` +
    rows.map(([n, v, pos, f, unit]) =>
      `<tr><td>${n}<span class="meta">${unit}</span></td><td class="n">${num(v, 4)}</td><td class="n">${f(pos)}</td></tr>`).join("") +
    "</tbody>";
  $("greeks-hint").textContent = g.bumped
    ? (state.contract === "american" ? "finite differences on the tree" : "finite differences, common random numbers")
    : "closed form";
}

const SPOT_SHOCKS = [-0.2, -0.1, -0.05, -0.02, 0, 0.02, 0.05, 0.1, 0.2];
const VOL_SHOCKS = [0.1, 0.05, 0, -0.05, -0.1];

const tint = (name, a) => `color-mix(in srgb, var(${name}) ${(a * 100).toFixed(1)}%, transparent)`;
function renderScenario() {
  if (!grid) return;
  const { p, values } = grid;
  const ns = SPOT_SHOCKS.length;
  const base = values[2 * ns + 4];
  const k = state.qty * state.mult;
  const cell = (v) => (scenMode === "pnl" ? (v - base) * k : v);
  const all = Array.from(values, cell);
  const maxAbs = Math.max(...all.map(Math.abs)) || 1;
  let html = `<thead><tr><th></th>${SPOT_SHOCKS.map((s) => `<th>${s === 0 ? "spot" : signed(s * 100, 0) + "%"}<br><span class="muted">${(p.spot * (1 + s)).toFixed(2)}</span></th>`).join("")}</tr></thead><tbody>`;
  VOL_SHOCKS.forEach((dv, i) => {
    html += `<tr><th>${dv === 0 ? "σ" : `σ ${signed(dv * 100, 0)}`}<br><span class="muted">${((p.vol + dv) * 100).toFixed(1)}%</span></th>`;
    for (let j = 0; j < ns; j++) {
      const v = cell(values[i * ns + j]);
      const a = scenMode === "pnl" ? Math.min(0.55, (Math.abs(v) / maxAbs) * 0.55) : 0.06 + 0.4 * (Math.abs(v) / maxAbs);
      const bg = scenMode === "pnl" ? tint(v >= 0 ? "--teal" : "--rose", a) : tint("--ink", a * 0.5);
      const txt = scenMode === "pnl" ? (Math.abs(v) < 0.005 ? "0" : money(v, 0)) : v.toFixed(2);
      html += `<td class="${i === 2 && j === 4 ? "base" : ""}" style="background:${bg}">${txt}</td>`;
    }
    html += "</tr>";
  });
  $("scenario").innerHTML = html + "</tbody>";
  const how = p.contract === "american" ? "binomial tree, 300 steps" : p.contract === "asian" ? "Monte Carlo, 40k paths, same seed in every cell" : "Black–Scholes";
  $("scen-hint").textContent = `Instant spot and volatility shocks, all else equal. ${scenMode === "pnl" ? `P&L of ${state.qty} × ${state.mult}` : "Value per share"} · ${how}.`;
}

function finiteDiff(x, y) {
  const out = new Array(x.length).fill(NaN);
  for (let i = 1; i < x.length - 1; i++) out[i] = (y[i + 1] - y[i - 1]) / (x[i + 1] - x[i - 1]);
  return out;
}

function drawCurve() {
  if (!curve || !lastBS) return;
  const p = curve.params, g = curveTab;
  const x = Array.from(curve.spot);
  const scale = { price: 1, delta: 1, gamma: 1, vega: 0.01, theta: 1 / 365 }[g];
  const series = [{ name: "European (BS)", x, y: Array.from(curve[g], (v) => v * scale), color: COL.main, width: 2.2 }];
  const legend = [{ label: p.contract === "european" ? "Black–Scholes" : "European (BS)", color: COL.main }];
  if (p.contract === "american" && curve.american && (g === "price" || g === "delta")) {
    const am = Array.from(curve.american);
    series.push({ name: "American", x, y: g === "price" ? am : finiteDiff(x, am), color: COL.teal, width: 2.2 });
    legend.push({ label: "American (tree)", color: COL.teal });
  }
  if (p.contract === "asian" && asianCurve && g === "price") {
    series.push({ name: "Geometric Asian", x: asianCurve.x, y: asianCurve.y, color: COL.violet, width: 2.2 });
    legend.push({ label: "Geometric Asian", color: COL.violet });
  }
  if (g === "price") {
    series.push({ name: "Payoff", x, y: Array.from(curve.payoff), color: COL.dim, width: 1.4, dash: [5, 4] });
    legend.push({ label: "Payoff at expiry", color: COL.dim, dash: [5, 4] });
  }
  const onAm = p.contract === "american" && g === "price" && lastTree;
  const ref = { price: onAm ? lastTree.american : lastBS.price, delta: lastBS.delta, gamma: lastBS.gamma, vega: lastBS.vega / 100, theta: lastBS.theta / 365 }[g];
  $("curve-title").textContent = { price: "Value across spot", delta: "Delta across spot", gamma: "Gamma across spot", vega: "Vega across spot (per vol pt)", theta: "Theta across spot (per day)" }[g];
  curveChart.set({
    series, legend, xName: "S", xLabel: "spot", tipFmt: (v) => v.toFixed(4),
    vlines: [{ x: p.strike, color: COL.dim, label: "K" }],
    points: [{ x: p.spot, y: ref, color: onAm ? COL.teal : COL.main }],
  });
}

// ===========================================================================
let mcTimer = 0;
onChange((what) => {
  if (what === "position") { renderQuote(); renderGreeks(); renderScenario(); return; }
  if (what !== "mc") updatePrice();
  clearTimeout(mcTimer);
  mcTimer = setTimeout(runMC, what === "mc" ? 0 : 250);
  if (isVisible("verify")) updateVerify();
});

const curveChart = new Chart($("curve"));
buildInputs();
bindControls();
initVerify();
initMarket({
  priceQuote(q) {
    Object.assign(state, q);
    syncInputs();
    location.hash = "#price";
    changed();
  },
});
window.addEventListener("hashchange", route);
route();
changed();
