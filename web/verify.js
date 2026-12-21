// Verify tab: recompute the engine's answers by hand and show every intermediate step.
import { Chart, fmt, localPoint, canvasScale } from "./charts.js";
import { fast, slow, coalesce, $, COL } from "./engine.js";
import { bsBreakdown } from "./bsmath.js";
import { params } from "./state.js";

const f6 = (v) => (Number.isFinite(v) ? (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-4 && v !== 0) ? v.toExponential(4) : v.toFixed(6)) : "—");
const g = (v) => (Number.isFinite(v) ? +v.toPrecision(6) : "—");
const sci = (v) => (v === 0 ? "0" : Math.abs(v).toExponential(1));

function node(name, formula, subst, val, children = [], cls = "") {
  return { name, formula, subst, val, children, cls };
}
function renderTree(nodes) {
  const li = (n) => `<li><div class="eq ${n.cls}"><span class="name">${n.name}</span>` +
    (n.formula ? `<span class="formula">${n.formula}</span>` : "") +
    (n.subst ? `<span class="subst">= ${n.subst}</span>` : "") +
    `<span class="val">${typeof n.val === "string" ? n.val : f6(n.val)}</span></div>` +
    (n.children.length ? `<ul>${n.children.map(li).join("")}</ul>` : "") + "</li>";
  return `<ul>${nodes.map(li).join("")}</ul>`;
}
function chip(id, ok, text) {
  const el = $(id);
  el.className = `chip ${ok === null ? "info" : ok ? "pass" : "fail"}`;
  el.textContent = text;
}

let convChart, pathsChart, latticeChart;
let lattice = null, hoverNode = -1;

export function initVerify() {
  convChart = new Chart($("conv"));
  pathsChart = new Chart($("paths-chart"));
  const c = $("lattice");
  latticeChart = { canvas: c, ctx: c.getContext("2d") };
  new ResizeObserver(() => drawLattice()).observe(c);
  c.addEventListener("mousemove", (e) => {
    if (!lattice) return;
    const { x: mx, y: my } = localPoint(c, e);
    let best = -1, bd = 30 * 30;
    lattice.pos.forEach(([x, y], i) => { const d = (x - mx) ** 2 + (y - my) ** 2; if (d < bd) { bd = d; best = i; } });
    if (best !== hoverNode) { hoverNode = best; drawLattice(); }
  });
  c.addEventListener("mouseleave", () => { hoverNode = -1; drawLattice(); });
  $("v-steps").addEventListener("input", (e) => { $("v-steps-n").textContent = e.target.value; updateLattice(); });
}

export const updateVerify = coalesce(async () => {
  if ($("view-verify").hidden) return;
  const p = params();
  const eu = { ...p };
  $("v-context").textContent =
    `Checking ${p.contract} ${p.type}: S = ${g(p.spot)}, K = ${g(p.strike)}, σ = ${g(p.vol * 100)}%, r = ${g(p.rate * 100)}%, q = ${g(p.dividend * 100)}%, T = ${g(p.expiry)}.` +
    (p.contract !== "european" ? " The equation tree and parity check apply to the European option with these inputs." : "");
  await Promise.all([verifyBS(eu), verifyGreeks(eu), updateLattice(), verifyPaths(p)]);
  await verifyMC(p);
});

// ---- Black–Scholes equation tree ------------------------------------------------
async function verifyBS(p) {
  const b = bsBreakdown(p);
  const engine = (await fast.get("blackScholes", p)).price;
  const diff = engine - b.price;
  const C = b.call ? "C" : "P";
  const sgn = b.call ? "" : "−";
  const d1n = `N(${sgn}d₁)`, d2n = `N(${sgn}d₂)`;
  const d1 = node("d₁", "[ln(S/K) + (r − q + σ²/2)T] / σ√T", `(${f6(b.lnSK)} + ${f6(b.drift)}) / ${f6(b.volSqrtT)}`, b.d1, [
    node("ln(S/K)", "", `ln(${g(p.spot)} / ${g(p.strike)})`, b.lnSK),
    node("(r−q+σ²/2)T", "", `(${g(p.rate)} − ${g(p.dividend)} + ${g(p.vol)}²/2) × ${g(p.expiry)}`, b.drift),
    node("σ√T", "", `${g(p.vol)} × √${g(p.expiry)}`, b.volSqrtT),
  ]);
  const tree = [
    node(C, b.call ? "S·e<sup>−qT</sup>·N(d₁) − K·e<sup>−rT</sup>·N(d₂)" : "K·e<sup>−rT</sup>·N(−d₂) − S·e<sup>−qT</sup>·N(−d₁)",
      b.call ? `${f6(b.assetLeg)} − ${f6(b.cashLeg)}` : `${f6(b.cashLeg)} − ${f6(b.assetLeg)}`, b.price, [
        node("asset leg", `S·e<sup>−qT</sup>·${d1n}`, `${g(p.spot)} × ${f6(b.dfq)} × ${f6(b.Nd1)}`, b.assetLeg, [
          node("e<sup>−qT</sup>", "", `exp(−${g(p.dividend)} × ${g(p.expiry)})`, b.dfq),
          node(d1n, "standard normal CDF", `Φ(${sgn}${f6(b.d1)})`, b.Nd1, [d1]),
        ]),
        node("cash leg", `K·e<sup>−rT</sup>·${d2n}`, `${g(p.strike)} × ${f6(b.dfr)} × ${f6(b.Nd2)}`, b.cashLeg, [
          node("e<sup>−rT</sup>", "", `exp(−${g(p.rate)} × ${g(p.expiry)})`, b.dfr),
          node(d2n, "", `Φ(${sgn}${f6(b.d2)})`, b.Nd2, [
            node("d₂", "d₁ − σ√T", `${f6(b.d1)} − ${f6(b.volSqrtT)}`, b.d2),
          ]),
        ]),
      ], "root"),
    node("C++ engine", "bs_price()", "", engine, [], "check"),
    node("difference", "JavaScript − C++", "", sci(diff), [], "check"),
  ];
  $("v-tree").innerHTML = renderTree(tree);
  const ok = Math.abs(diff) < 1e-9 * Math.max(1, engine);
  chip("v-bs-chip", ok, ok ? `match · |Δ| ${sci(diff)}` : `mismatch ${sci(diff)}`);

  // Put–call parity on engine prices.
  const [c, pp] = await Promise.all([
    fast.get("blackScholes", { ...p, type: "call" }), fast.get("blackScholes", { ...p, type: "put" }),
  ]);
  const lhs = c.price - pp.price, rhs = p.spot * b.dfq - p.strike * b.dfr;
  $("v-parity").innerHTML = renderTree([
    node("C − P", "engine prices", `${f6(c.price)} − ${f6(pp.price)}`, lhs),
    node("S·e<sup>−qT</sup> − K·e<sup>−rT</sup>", "", `${f6(p.spot * b.dfq)} − ${f6(p.strike * b.dfr)}`, rhs),
    node("difference", "", "", sci(lhs - rhs), [], "check"),
  ]);
  chip("v-parity-chip", Math.abs(lhs - rhs) < 1e-9 * p.spot, `|Δ| ${sci(lhs - rhs)}`);
}

// ---- Greeks: analytic vs finite difference of engine prices -----------------------
async function verifyGreeks(p) {
  const price = (q) => fast.get("blackScholes", q).then((r) => r.price);
  const a = await fast.get("blackScholes", p);
  const hS = 1e-3 * p.spot, hS2 = 1e-2 * p.spot, hv = 1e-4, hr = 1e-4, ht = Math.min(1e-4, p.expiry / 4);
  const [su, sd, s2u, s2d, v0, vu, vd, ru, rd, tu, td] = await Promise.all([
    price({ ...p, spot: p.spot + hS }), price({ ...p, spot: p.spot - hS }),
    price({ ...p, spot: p.spot + hS2 }), price({ ...p, spot: p.spot - hS2 }), price(p),
    price({ ...p, vol: p.vol + hv }), price({ ...p, vol: p.vol - hv }),
    price({ ...p, rate: p.rate + hr }), price({ ...p, rate: p.rate - hr }),
    price({ ...p, expiry: p.expiry + ht }), price({ ...p, expiry: p.expiry - ht }),
  ]);
  const rows = [
    ["Delta", a.delta, (su - sd) / (2 * hS), "∂V/∂S"],
    ["Gamma", a.gamma, (s2u - 2 * v0 + s2d) / (hS2 * hS2), "∂²V/∂S²"],
    ["Vega", a.vega, (vu - vd) / (2 * hv), "∂V/∂σ"],
    ["Theta", a.theta, -(tu - td) / (2 * ht), "−∂V/∂T"],
    ["Rho", a.rho, (ru - rd) / (2 * hr), "∂V/∂r"],
  ];
  let worst = 0;
  $("v-greeks").innerHTML = `<thead><tr><th>Greek</th><th class="n">Formula</th><th class="n">Bump</th><th class="n">Rel. diff</th></tr></thead><tbody>` +
    rows.map(([n, an, fd, d]) => {
      const rel = Math.abs(an - fd) / Math.max(1e-8, Math.abs(an));
      if (Math.abs(an) > 1e-6) worst = Math.max(worst, rel);
      return `<tr><td>${n}<span class="meta">${d}</span></td><td class="n">${f6(an)}</td><td class="n">${f6(fd)}</td><td class="n ${rel < 1e-3 || Math.abs(an) < 1e-6 ? "good" : "bad"}">${sci(rel)}</td></tr>`;
    }).join("") + "</tbody>";
  chip("v-greeks-chip", worst < 1e-3, `worst ${sci(worst)}`);
}

// ---- Monte Carlo estimator rebuilt from its running sums ---------------------------
async function verifyMC(p) {
  const mc = { ...p, contract: p.contract === "asian" ? "asian" : "european" };
  const r = await slow.get("monteCarlo", mc);
  const n = r.samples;
  const beta = p.controlVariate && r.controlVar > 0 ? r.covariance / r.controlVar : 0;
  const est = r.payoffMean - beta * (r.controlSampleMean - r.controlMean);
  const v = p.controlVariate && r.controlVar > 0 ? Math.max(0, r.payoffVar - r.covariance ** 2 / r.controlVar) : r.payoffVar;
  const se = Math.sqrt(v / n);
  const Y = mc.contract === "asian" ? "arithmetic-average payoff" : "payoff";
  const X = mc.contract === "asian" ? "geometric-average payoff" : "e<sup>−rT</sup>S<sub>T</sub>";
  const exact = mc.contract === "european" ? (await fast.get("blackScholes", p)).price : null;
  const nodes = [
    node("price", p.controlVariate ? "Ȳ − β(X̄ − E[X])" : "Ȳ", p.controlVariate ? `${f6(r.payoffMean)} − ${f6(beta)} × (${f6(r.controlSampleMean)} − ${f6(r.controlMean)})` : "", est, [
      node("n", p.antithetic ? "antithetic pairs (path + mirror averaged)" : "independent paths", "", String(n)),
      node("Ȳ", `mean discounted ${Y}`, "", r.payoffMean),
      ...(p.controlVariate ? [
        node("β", "Cov(X, Y) / Var(X)", `${f6(r.covariance)} / ${f6(r.controlVar)}`, beta),
        node("X̄ − E[X]", `control ${X}: sample mean − exact mean`, `${f6(r.controlSampleMean)} − ${f6(r.controlMean)}`, r.controlSampleMean - r.controlMean),
      ] : []),
    ], "root"),
    node("std. error", p.controlVariate ? "√[(s²<sub>Y</sub> − Cov²/Var X) / n]" : "√(s²<sub>Y</sub> / n)",
      p.controlVariate ? `√[(${f6(r.payoffVar)} − ${f6(r.covariance ** 2 / r.controlVar)}) / ${n}]` : `√(${f6(r.payoffVar)} / ${n})`, se),
    node("95% CI", "price ± 1.96 · s.e.", "", `[${(est - 1.959964 * se).toFixed(4)}, ${(est + 1.959964 * se).toFixed(4)}]`),
    node("C++ engine", "", "", `${r.price.toFixed(6)} ± ${r.stdError.toFixed(6)}`, [], "check"),
    node("difference", "price, s.e.", "", `${sci(est - r.price)}, ${sci(se - r.stdError)}`, [], "check"),
  ];
  let ok = Math.abs(est - r.price) < 1e-9 * Math.max(1, Math.abs(est)) && Math.abs(se - r.stdError) < 1e-9 * Math.max(1e-9, se);
  if (exact !== null) {
    const z = (r.price - exact) / r.stdError;
    nodes.push(node("vs exact", "(MC − Black–Scholes) / s.e.", `(${f6(r.price)} − ${f6(exact)}) / ${f6(r.stdError)}`, `${z.toFixed(2)} s.e.`, [], "check"));
    ok = ok && Math.abs(z) < 3;
  }
  $("v-mc").innerHTML = renderTree(nodes);
  chip("v-mc-chip", ok, ok ? (exact !== null ? "rebuilt · within 3 s.e. of exact" : "rebuilt from sums") : "check failed");
  $("v-mc-hint").textContent = `${fmt.si(r.paths)} paths, seed ${p.seed}. The engine reports its running sums; the estimate, β and standard error are rebuilt from them here.` +
    (p.contract === "american" ? " (American contracts have no Monte Carlo pricer here; shown for the European option.)" : "");
  await convergence(mc, p.contract === "american" ? p : null, exact);
}

const NS = [1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6];
const TREE_STEPS = [10, 15, 20, 30, 40, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000];

async function convergence(mc, american, exact) {
  if (american) {
    const am = [], eu = [];
    for (const n of TREE_STEPS) { const r = await slow.get("binomial", american, n); am.push(r.american); eu.push(r.european); }
    const bs = (await fast.get("blackScholes", american)).price;
    $("conv-title").textContent = "Tree convergence by step count";
    convChart.set({
      xLog: true, xName: "steps", xFmt: fmt.si, tipFmt: (v) => v.toFixed(4),
      series: [
        { name: "American", x: TREE_STEPS, y: am, color: COL.teal, dots: true },
        { name: "European", x: TREE_STEPS, y: eu, color: COL.rose, dots: true },
      ],
      hlines: [{ y: bs, color: COL.gold, dash: [5, 4], label: "Black–Scholes" }],
      legend: [{ label: "American", color: COL.teal }, { label: "European", color: COL.rose }, { label: "BS", color: COL.gold, dash: [5, 4] }],
    });
    return;
  }
  const plain = [], vr = [];
  for (const n of NS) {
    plain.push(await slow.get("monteCarlo", { ...mc, paths: n, antithetic: false, controlVariate: false }));
    vr.push(await slow.get("monteCarlo", { ...mc, paths: n, antithetic: true, controlVariate: true }));
  }
  const ref = exact ?? vr[vr.length - 1].price;
  const band = (rs) => ({ lo: rs.map((q) => q.ciLow), hi: rs.map((q) => q.ciHigh) });
  $("conv-title").textContent = "Convergence: estimate and 95% CI by path count";
  convChart.set({
    xLog: true, xName: "paths", xFmt: fmt.si, tipFmt: (v) => v.toFixed(4),
    series: [
      { name: "Plain", x: NS, y: plain.map((q) => q.price), band: band(plain), color: COL.rose, dots: true },
      { name: "Anti + CV", x: NS, y: vr.map((q) => q.price), band: band(vr), color: COL.teal, dots: true },
    ],
    hlines: [{ y: ref, color: COL.gold, dash: [5, 4], label: exact !== null ? "exact" : "best estimate" }],
    legend: [{ label: "Plain", color: COL.rose }, { label: "Antithetic + CV", color: COL.teal }, { label: exact !== null ? "Exact" : "Reference", color: COL.gold, dash: [5, 4] }],
  });
}

// ---- Binomial lattice -----------------------------------------------------------
const updateLattice = coalesce(async () => {
  const p = params();
  const steps = +$("v-steps").value;
  const american = p.contract === "american";
  let L;
  try {
    L = await fast.get("lattice", p, steps, american);
  } catch (e) {
    lattice = null;
    $("v-lattice-params").textContent = String(e.message || e);
    chip("v-tree-chip", false, "invalid");
    drawLattice();
    return;
  }
  const at = (i, j) => (i * (i + 1)) / 2 + j;
  // Recompute the whole tree in JavaScript from the leaves, using only u, d, p and the discount.
  const V = new Array(L.value.length);
  for (let j = 0; j <= steps; j++) V[at(steps, j)] = Math.max(0, p.type === "call" ? L.spot[at(steps, j)] - p.strike : p.strike - L.spot[at(steps, j)]);
  for (let i = steps - 1; i >= 0; i--) for (let j = 0; j <= i; j++) {
    const cont = L.discount * (L.prob * V[at(i + 1, j + 1)] + (1 - L.prob) * V[at(i + 1, j)]);
    const ex = Math.max(0, p.type === "call" ? L.spot[at(i, j)] - p.strike : p.strike - L.spot[at(i, j)]);
    V[at(i, j)] = american ? Math.max(cont, ex) : cont;
  }
  const maxDiff = Math.max(...V.map((v, k) => Math.abs(v - L.value[k])));
  const fine = await fast.get("binomial", p, 1000);
  lattice = { ...L, V, p, american, pos: [] };
  $("v-lattice-params").innerHTML =
    `Δt = T/n = ${f6(L.dt)} · u = e<sup>σ√Δt</sup> = ${f6(L.up)} · d = 1/u = ${f6(L.down)} · ` +
    `p = (e<sup>(r−q)Δt</sup> − d)/(u − d) = ${f6(L.prob)} · e<sup>−rΔt</sup> = ${f6(L.discount)}`;
  $("v-lattice-note").textContent =
    `${steps}-step root ${f6(L.value[0])} vs 1,000 steps ${f6(american ? fine.american : fine.european)}. ` +
    `Hover a node for its backward-induction step.${american ? " Teal nodes exercise early." : ""}`;
  chip("v-tree-chip", maxDiff < 1e-10, `JS rebuild of all ${L.value.length} nodes · max |Δ| ${sci(maxDiff)}`);
  drawLattice();
});

function drawLattice() {
  const { canvas: c, ctx } = latticeChart;
  const dpr = canvasScale(c), W = c.clientWidth, H = c.clientHeight;
  if (!W) return;
  c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!lattice) return;
  const L = lattice, n = L.steps, at = (i, j) => (i * (i + 1)) / 2 + j;
  const padX = 54, padY = 30;
  const X = (i) => padX + (i / n) * (W - 2 * padX);
  const Y = (i, j) => H / 2 - (2 * j - i) * ((H - 2 * padY) / (2 * n));
  L.pos = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= i; j++) L.pos[at(i, j)] = [X(i), Y(i, j)];
  ctx.strokeStyle = "rgba(255,255,255,0.12)"; ctx.lineWidth = 1;
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    const [x, y] = L.pos[at(i, j)];
    for (const k of [j, j + 1]) { const [x2, y2] = L.pos[at(i + 1, k)]; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke(); }
  }
  ctx.font = '11px "JetBrains Mono", monospace'; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const small = n > 7;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= i; j++) {
    const k = at(i, j), [x, y] = L.pos[k];
    const ex = L.exercised[k] > 0;
    ctx.fillStyle = k === hoverNode ? "#26324a" : ex ? "rgba(90,209,192,0.22)" : "#151b27";
    ctx.strokeStyle = ex ? COL.teal : k === 0 ? COL.gold : "rgba(255,255,255,0.18)";
    ctx.beginPath(); ctx.roundRect(x - 34, y - 15, 68, 30, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#9aa3b5"; ctx.fillText(L.spot[k].toFixed(small ? 1 : 2), x, y - 6);
    ctx.fillStyle = ex ? COL.teal : COL.gold; ctx.fillText(L.value[k].toFixed(small ? 2 : 3), x, y + 7);
  }
  ctx.textAlign = "left"; ctx.fillStyle = "#6b7487";
  ctx.fillText("S (top) · option value (bottom)", 8, 12);
  for (let i = 0; i <= n; i++) { ctx.textAlign = "center"; ctx.fillText(`t${i}`, X(i), H - 8); }

  if (hoverNode >= 0) {
    let i = 0; while (((i + 1) * (i + 2)) / 2 <= hoverNode) i++;
    const j = hoverNode - (i * (i + 1)) / 2, [x, y] = L.pos[hoverNode];
    const p = L.p, s = L.spot[hoverNode];
    const exv = Math.max(0, p.type === "call" ? s - p.strike : p.strike - s);
    const lines = [`node (step ${i}, ${j} up-moves)   S = ${f6(s)}`];
    if (i === n) lines.push(`leaf: payoff max(${p.type === "call" ? "S − K" : "K − S"}, 0) = ${f6(L.value[hoverNode])}`);
    else {
      const vu = L.value[at(i + 1, j + 1)], vd = L.value[at(i + 1, j)];
      const cont = L.discount * (L.prob * vu + (1 - L.prob) * vd);
      lines.push(`continue = e^(−rΔt)[p·Vu + (1−p)·Vd]`);
      lines.push(`         = ${f6(L.discount)} × [${f6(L.prob)} × ${f6(vu)} + ${f6(1 - L.prob)} × ${f6(vd)}] = ${f6(cont)}`);
      if (L.american) lines.push(`exercise = ${f6(exv)}  →  V = max = ${f6(L.value[hoverNode])}${L.exercised[hoverNode] ? "  (exercise)" : ""}`);
    }
    ctx.font = '12px "JetBrains Mono", monospace';
    const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 22, bh = lines.length * 18 + 12;
    let bx = x + 42; if (bx + bw > W - 4) bx = x - 42 - bw; if (bx < 4) bx = 4;
    const by = Math.min(Math.max(4, y - bh / 2), H - bh - 4);
    ctx.fillStyle = "rgba(10,13,20,0.96)"; ctx.strokeStyle = "rgba(232,183,90,0.4)";
    ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.fill(); ctx.stroke();
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    lines.forEach((l, k) => { ctx.fillStyle = k ? "#eef0f5" : "#e8b75a"; ctx.fillText(l, bx + 11, by + 15 + k * 18); });
  }
}

// ---- Sample paths ------------------------------------------------------------------
async function verifyPaths(p) {
  const steps = p.contract === "asian" ? Math.min(p.steps, 252) : 120;
  const [paths, term] = await Promise.all([
    fast.get("samplePaths", p, steps, 60, p.seed), fast.get("samplePaths", p, 1, 20000, p.seed + 1),
  ]);
  const vals = paths.values, n = vals.length / (steps + 1);
  const t = Array.from({ length: steps + 1 }, (_, i) => (p.expiry * i) / steps);
  const series = [];
  for (let k = 0; k < n; k++) series.push({ x: t, y: Array.from(vals.subarray(k * (steps + 1), (k + 1) * (steps + 1))), color: [COL.teal, COL.blue, COL.violet][k % 3], width: 1, alpha: 0.35 });
  const terminal = [];
  for (let i = 1; i < term.values.length; i += 2) terminal.push(term.values[i]);
  const sorted = [...terminal].sort((a, b) => a - b);
  const yMax = Math.max(sorted[Math.floor(sorted.length * 0.995)], p.strike * 1.05);
  const yMin = Math.min(sorted[Math.floor(sorted.length * 0.002)], p.strike * 0.95);
  pathsChart.set({
    series, hover: false, xFmt: (v) => `${+v.toFixed(2)}y`, padRight: 120, yRange: [yMin, yMax],
    hlines: [{ y: p.strike, color: "rgba(232,183,90,0.7)", label: "K" }],
    after: (ctx, s) => {
      const bins = 48, counts = new Array(bins).fill(0), w = (s.y1 - s.y0) / bins;
      for (const v of terminal) { const b = Math.floor((v - s.y0) / w); if (b >= 0 && b < bins) counts[b]++; }
      const max = Math.max(...counts), x0 = s.pad.l + s.pw + 14;
      for (let b = 0; b < bins; b++) {
        const yTop = s.sy(s.y0 + (b + 1) * w), yBot = s.sy(s.y0 + b * w), mid = s.y0 + (b + 0.5) * w;
        const itm = p.type === "call" ? mid > p.strike : mid < p.strike;
        ctx.fillStyle = itm ? "rgba(232,183,90,0.75)" : "rgba(154,163,181,0.35)";
        ctx.fillRect(x0, yTop + 0.5, (counts[b] / max) * 96, Math.max(1, yBot - yTop - 1));
      }
      const itm = terminal.filter((v) => (p.type === "call" ? v > p.strike : v < p.strike)).length / terminal.length;
      ctx.font = '11px "JetBrains Mono", monospace'; ctx.textAlign = "left"; ctx.textBaseline = "top";
      ctx.fillStyle = COL.gold; ctx.fillText(`P(ITM) ${(itm * 100).toFixed(1)}%`, x0, s.pad.t + s.ph + 8);
      ctx.fillStyle = COL.dim; ctx.fillText("S_T histogram", x0, s.pad.t + s.ph + 22);
    },
  });
}
