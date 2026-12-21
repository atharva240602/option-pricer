// Layout check. Open the site with ?layoutcheck and this script walks every
// view at the current window size and reports anything that does not fit:
//
//   - the page scrolls sideways
//   - an element pokes out of the window or out of its card
//   - text or a table is clipped (content wider than its box)
//   - the desktop layout broke: inputs beside results, two-up cards side by side
//
// scripts/check_layout.py opens the site in headless Chrome/Edge at a range of
// laptop and desktop sizes and fails if any size reports a problem. The report
// is also POSTed to /__layout_report when the page is served by that script.
import { bsBreakdown } from "./bsmath.js";

const VIEWS = ["price", "market", "verify", "about"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOL = 1.5; // px of rounding slack

async function waitFor(fn, ms = 60000) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}

function describe(el) {
  let s = el.tagName.toLowerCase();
  if (el.id) s += "#" + el.id;
  else if (el.classList.length) s += "." + [...el.classList].join(".");
  const txt = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
  return txt ? `${s} "${txt}"` : s;
}

const visible = (el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
};
// Inside a box that is meant to scroll (the quotes table) things may run past
// the edge; that box itself is still checked.
const inScroller = (el, stop) => {
  for (let p = el.parentElement; p && p !== stop; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (/(auto|scroll)/.test(o.overflowX + o.overflowY)) return true;
  }
  return false;
};

function checkView(name) {
  const issues = [];
  const view = document.getElementById(`view-${name}`);
  const root = document.documentElement;
  const vw = window.innerWidth;

  if (root.scrollWidth > root.clientWidth + 1) {
    issues.push(`page scrolls sideways: content ${root.scrollWidth} > window ${root.clientWidth}`);
  }

  const els = [...document.querySelector(".bar").querySelectorAll("*"), ...view.querySelectorAll("*")].filter(visible);
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (!inScroller(el, null) && (r.left < -TOL || r.right > vw + TOL)) {
      issues.push(`outside the window: ${describe(el)} (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`);
    }
    // Clipped content: a box narrower than what is in it.
    if (!/^(INPUT|SELECT|TEXTAREA|CANVAS|OPTION|svg)$/i.test(el.tagName) && el.clientWidth > 0) {
      const o = getComputedStyle(el).overflowX;
      if (o !== "visible" && el.scrollWidth > el.clientWidth + 1) {
        issues.push(`content wider than its box (${o}): ${describe(el)} needs ${el.scrollWidth}px, has ${el.clientWidth}px`);
      }
    }
  }

  // Nothing spills out of its card.
  for (const card of view.querySelectorAll(".card")) {
    if (!visible(card)) continue;
    const c = card.getBoundingClientRect();
    for (const el of card.querySelectorAll("*")) {
      if (!visible(el) || inScroller(el, card)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > c.right + TOL || r.left < c.left - TOL) {
        issues.push(`spills out of its card: ${describe(el)} (card ${Math.round(c.left)}–${Math.round(c.right)}, element ${Math.round(r.left)}–${Math.round(r.right)})`);
        break; // one per card is enough
      }
    }
  }

  // The desktop layout is the same on every screen.
  if (root.classList.contains("fit")) {
    // Every view lays out at its full design width, whatever the window.
    const want = parseFloat(getComputedStyle(view).maxWidth);
    if (Math.abs(view.offsetWidth - want) > 1) {
      issues.push(`view laid out ${view.offsetWidth}px wide instead of its design width ${want}px (page not scaled to fit)`);
    }
    if (name === "price") {
      const a = view.querySelector(".controls").getBoundingClientRect();
      const b = view.querySelector(".content").getBoundingClientRect();
      if (a.right > b.left + TOL) issues.push("inputs panel is not beside the results");
    }
    for (const two of view.querySelectorAll(".two")) {
      const kids = [...two.children].filter(visible);
      if (kids.length === 2) {
        const [a, b] = kids.map((k) => k.getBoundingClientRect());
        if (Math.abs(a.top - b.top) > TOL) issues.push(`two-up cards stacked instead of side by side: ${describe(two)}`);
      }
    }
    const stats = view.querySelector(".stats");
    if (stats && visible(stats)) {
      const tops = new Set([...stats.children].map((k) => Math.round(k.getBoundingClientRect().top)));
      if (tops.size > 1) issues.push("stat cards wrapped onto more than one row");
    }
  }
  return [...new Set(issues)];
}

// A small synthetic chain (with a smile) so the Market check results render
// without any real market data.
function demoChain() {
  const S = 100, T = 91 / 365, r = 0.04, q = 0.01, F = S * Math.exp((r - q) * T);
  const rows = ["# spot: 100", "# quote_date: 2026-01-02", "# expiry: 2026-04-03", "# style: european", "type,strike,bid,ask"];
  for (let K = 75; K <= 125; K += 2.5) {
    const m = Math.log(K / F), vol = 0.2 - 0.1 * m + 0.6 * m * m;
    for (const type of ["call", "put"]) {
      const p = bsBreakdown({ spot: S, strike: K, rate: r, dividend: q, vol, expiry: T, type }).price;
      if (p < 0.05) continue;
      const h = Math.max(0.02, 0.01 * p);
      rows.push(`${type === "call" ? "C" : "P"},${K},${(p - h).toFixed(2)},${(p + h).toFixed(2)}`);
    }
  }
  return rows.join("\n");
}

async function run() {
  const report = {
    tag: new URLSearchParams(location.search).get("tag"),
    window: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    zoom: window.fitZoom,
    layoutWidth: Math.round(window.innerWidth / (window.fitZoom || 1)),
    views: {},
  };
  const ready = await waitFor(() => document.getElementById("engine-status").classList.contains("ready"));
  if (!ready) report.views.engine = ["C++ engine did not load"];

  for (const v of VIEWS) {
    location.hash = v;
    await sleep(400);
    if (v === "price") await sleep(1500); // Monte Carlo row
    if (v === "market") {
      const ta = document.getElementById("chain-text");
      ta.value = demoChain();
      ta.dispatchEvent(new Event("change"));
      document.getElementById("m-run").click();
      const ok = await waitFor(() => !document.getElementById("m-results").hidden);
      if (!ok) { report.views.market = ["Market check did not produce results"]; continue; }
      await sleep(300);
    }
    if (v === "verify") await waitFor(() => !/…|—/.test(document.getElementById("view-verify").textContent.slice(0, 2000)), 8000), await sleep(2500);
    report.views[v] = checkView(v);
  }
  location.hash = "price";

  report.pass = Object.values(report.views).every((a) => a.length === 0);
  const out = document.createElement("pre");
  out.id = "layout-report";
  out.textContent = JSON.stringify(report, null, 2);
  out.style.cssText = "position:fixed;left:8px;bottom:8px;max-width:60%;max-height:60%;overflow:auto;z-index:99;" +
    `background:#000d;padding:10px;border:1px solid ${report.pass ? "#5ad1c0" : "#ef7f8f"};font:11px monospace;color:#eee`;
  document.body.appendChild(out);
  document.title = report.pass ? "LAYOUT PASS" : "LAYOUT FAIL";
  console.log("[layoutcheck]", report.pass ? "PASS" : "FAIL", report);
  fetch("/__layout_report", { method: "POST", body: JSON.stringify(report) }).catch(() => {});
  return report;
}

window.layoutCheck = run;
run();
