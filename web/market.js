// Market check tab: load a real option chain, back out the market's forward, rate and
// dividend from put–call parity, solve implied vols, and test the pricer against the quotes.
import { Chart } from "./charts.js";
import { slow, $, COL, num, pct } from "./engine.js";

let chain = null;      // parsed file: { meta, quotes, expiries }
let result = null;     // last analysis
let onPrice = () => {};
let smileChart, errChart;

export function initMarket({ priceQuote }) {
  onPrice = priceQuote;
  smileChart = new Chart($("smile"));
  errChart = new Chart($("flaterr"));
  $("chain-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("chain-name").textContent = file.name;
    $("chain-text").value = await file.text();
    load();
  });
  $("chain-text").addEventListener("change", load);
  $("m-expiry").addEventListener("change", () => fillMetaForExpiry());
  $("m-run").addEventListener("click", analyze);
  $("m-table").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-i]");
    if (!tr || !result) return;
    const q = result.quotes[+tr.dataset.i];
    if (!Number.isFinite(q.iv)) return;
    onPrice({
      contract: result.american ? "american" : "european", type: q.type === "C" ? "call" : "put",
      spot: result.spot, strike: q.strike, rate: result.fit.rate, dividend: Math.max(0, result.fit.dividend),
      vol: q.iv, expiry: result.T,
    });
  });
  $("m-expiry").hidden = true;
}

// ---- parsing ------------------------------------------------------------------------
const norm = (s) => s.toLowerCase().replace(/[\[\]\s_"'\-./()]/g, "");
function splitCSV(line) {
  const out = []; let cur = "", q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if ((ch === "," || ch === "\t" || ch === ";") && !q) { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
function isoDate(s) {
  if (!s) return "";
  const m = String(s).match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  const d = new Date(s);
  return Number.isNaN(+d) ? "" : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const numOf = (s) => parseFloat(String(s ?? "").replace(/[$,\s]/g, ""));

export function parseChain(text) {
  const meta = {};
  let header = null;
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const i = line.indexOf(":");
      if (i > 0) meta[norm(line.slice(1, i))] = line.slice(i + 1).trim();
      continue;
    }
    const cells = splitCSV(line);
    if (!header) { header = cells.map(norm); continue; }
    rows.push(cells);
  }
  if (!header) throw new Error("no header row found");
  const col = (...names) => names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iStrike = col("strike", "strikeprice", "k");
  const iType = col("type", "cp", "callput", "putcall", "optiontype", "right");
  const iBid = col("bid"), iAsk = col("ask");
  const iCB = col("cbid", "callbid"), iCA = col("cask", "callask"), iPB = col("pbid", "putbid"), iPA = col("pask", "putask");
  const iExp = col("expiry", "expiration", "expirationdate", "expiredate", "expdate");
  const iSpot = col("underlyinglast", "underlyingprice", "underlying", "spot");
  const iDate = col("quotedate", "tradedate", "date");
  if (iStrike < 0) throw new Error("no strike column");

  const quotes = [];
  const push = (type, r, bid, ask) => {
    const strike = numOf(r[iStrike]), b = numOf(bid), a = numOf(ask);
    if (!(strike > 0) || !(b > 0) || !(a >= b)) return;
    quotes.push({
      type, strike, bid: b, ask: a,
      expiry: iExp >= 0 ? isoDate(r[iExp]) : "", spot: iSpot >= 0 ? numOf(r[iSpot]) : NaN,
      date: iDate >= 0 ? isoDate(r[iDate]) : "",
    });
  };
  if (iType >= 0 && iBid >= 0 && iAsk >= 0) {
    for (const r of rows) {
      const t = String(r[iType]).trim().toUpperCase()[0];
      if (t === "C" || t === "P") push(t, r, r[iBid], r[iAsk]);
    }
  } else if (iCB >= 0 && iCA >= 0 && iPB >= 0 && iPA >= 0) {
    for (const r of rows) { push("C", r, r[iCB], r[iCA]); push("P", r, r[iPB], r[iPA]); }
  } else {
    throw new Error("need columns type,strike,bid,ask or STRIKE,C_BID,C_ASK,P_BID,P_ASK");
  }
  if (!quotes.length) throw new Error("no usable quotes (bid > 0 and ask ≥ bid)");
  const expiries = [...new Set(quotes.map((q) => q.expiry).filter(Boolean))].sort();
  return { meta, quotes, expiries };
}

function load() {
  result = null;
  $("m-results").hidden = true;
  try {
    chain = parseChain($("chain-text").value);
  } catch (e) {
    chain = null;
    status(String(e.message || e), true);
    return;
  }
  const m = chain.meta;
  const sel = $("m-expiry");
  if (chain.expiries.length > 1) {
    sel.innerHTML = chain.expiries.map((d) => `<option>${d}</option>`).join("");
    sel.hidden = false;
    $("m-expiry-date").hidden = true;
  } else {
    sel.hidden = true;
    $("m-expiry-date").hidden = false;
    $("m-expiry-date").value = chain.expiries[0] || isoDate(m.expiry) || "";
  }
  $("m-date").value = isoDate(m.quotedate) || chain.quotes.find((q) => q.date)?.date || "";
  if (m.style) $("m-style").value = m.style.toLowerCase().startsWith("am") ? "american" : "european";
  fillMetaForExpiry();
  if (m.spot) $("m-spot").value = numOf(m.spot);
  status(`${chain.quotes.length} quotes loaded${chain.expiries.length > 1 ? ` across ${chain.expiries.length} expiries` : ""}${m.underlying ? ` · ${m.underlying}` : ""}. Check the fields, then Analyze.`);
}

function fillMetaForExpiry() {
  if (!chain) return;
  const exp = $("m-expiry").hidden ? null : $("m-expiry").value;
  const q = chain.quotes.find((x) => (!exp || x.expiry === exp) && Number.isFinite(x.spot));
  if (q && !chain.meta.spot) $("m-spot").value = q.spot;
}

function status(msg, bad = false) {
  $("m-status").innerHTML = bad ? `<span class="bad">${msg}</span>` : msg;
}

// ---- analysis -----------------------------------------------------------------------
async function analyze() {
  if (!chain) load();
  if (!chain) return;
  const spot = +$("m-spot").value;
  const date = $("m-date").value;
  const expiry = $("m-expiry").hidden ? $("m-expiry-date").value : $("m-expiry").value;
  const american = $("m-style").value === "american";
  const band = Math.max(0.02, (+$("m-band").value || 10) / 100);
  const days = Math.round((new Date(expiry + "T12:00:00") - new Date(date + "T12:00:00")) / 86400000);
  if (!(spot > 0)) return status("Enter the underlying spot price at the quote time.", true);
  if (!(days > 0)) return status("Quote date and expiry are needed, with expiry after the quote date.", true);
  const T = days / 365;

  const quotes = chain.quotes.filter((q) => !q.expiry || q.expiry === expiry)
    .map((q) => ({ ...q, mid: (q.bid + q.ask) / 2, spread: q.ask - q.bid }))
    .sort((a, b) => a.strike - b.strike || a.type.localeCompare(b.type));
  const calls = new Map(), puts = new Map();
  for (const q of quotes) (q.type === "C" ? calls : puts).set(q.strike, q);
  const pairs = [...calls.keys()].filter((k) => puts.has(k) && Math.abs(k / spot - 1) <= band).map((k) => ({
    strike: k, callMid: calls.get(k).mid, putMid: puts.get(k).mid, callSpread: calls.get(k).spread, putSpread: puts.get(k).spread,
  }));
  if (pairs.length < 3) return status(`Need at least 3 strikes with both a call and a put within ±${band * 100}% of spot.`, true);

  $("m-run").disabled = true;
  const t0 = performance.now();
  try {
    status(`Fitting put–call parity on ${pairs.length} strikes${american ? ", removing the early-exercise premium" : ""}…`);
    const { fit, naive } = await slow.get("parity", pairs, spot, T, american);
    const base = { spot, strike: spot, rate: fit.rate, dividend: fit.dividend, vol: 0.2, expiry: T, type: "call" };
    status(`Solving ${quotes.length * 3} implied vols${american ? " on the binomial tree" : ""}…`);
    const STEPS = 200;
    const asks = (key) => quotes.map((q) => ({ type: q.type, strike: q.strike, price: q[key] }));
    const [ivMid, ivBid, ivAsk] = [
      await slow.get("impliedVols", base, asks("mid"), american, STEPS),
      await slow.get("impliedVols", base, asks("bid"), american, STEPS),
      await slow.get("impliedVols", base, asks("ask"), american, STEPS),
    ];
    quotes.forEach((q, i) => { q.iv = ivMid[i]; q.ivBid = ivBid[i]; q.ivAsk = ivAsk[i]; q.otm = q.type === "C" ? q.strike >= spot : q.strike < spot; });

    // ATM vol: the out-of-the-money quote nearest the spot.
    const atm = quotes.filter((q) => q.otm && Number.isFinite(q.iv)).sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0];
    const atmIv = atm ? atm.iv : NaN;

    status("Repricing…");
    const own = await slow.get("priceBatch", base, quotes.map((q) => ({ type: q.type, strike: q.strike, vol: q.iv })), american, STEPS);
    const flat = await slow.get("priceBatch", base, quotes.map((q) => ({ type: q.type, strike: q.strike, vol: atmIv })), american, STEPS);
    quotes.forEach((q, i) => { q.roundTrip = own[i] - q.mid; q.flat = flat[i]; });

    // Call/put consistency: OTM mid IV must sit inside the ITM quote's IV bid–ask.
    const consistency = pairs.map(({ strike }) => {
      const c = calls.get(strike), p = puts.get(strike);
      const otm = strike >= spot ? c : p, itm = strike >= spot ? p : c;
      const lo = Number.isFinite(itm.ivBid) ? itm.ivBid : 0, hi = Number.isFinite(itm.ivAsk) ? itm.ivAsk : Infinity;
      return { strike, ok: Number.isFinite(otm.iv) && otm.iv >= lo - 1e-9 && otm.iv <= hi + 1e-9, finite: Number.isFinite(otm.iv) };
    }).filter((c) => c.finite);

    result = { spot, T, days, date, expiry, american, fit, naive, quotes, atm, atmIv, consistency, pairs };
    render();
    status(`Analyzed ${quotes.length} quotes, ${days} days to expiry (T = ${T.toFixed(4)}), in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
  } catch (e) {
    status(String(e.message || e), true);
  } finally {
    $("m-run").disabled = false;
  }
}

// ---- rendering ----------------------------------------------------------------------
function chipHtml(kind, text) { return `<span class="chip ${kind}">${text}</span>`; }

function render() {
  const r = result, f = r.fit;
  $("m-results").hidden = false;
  $("m-fwd").textContent = f.forward.toFixed(2);
  $("m-fwd-s").textContent = `± ${f.forwardSe.toFixed(2)} · ${((f.forward / r.spot - 1) * 100).toFixed(2)}% over spot`;
  $("m-rate").textContent = pct(f.rate);
  $("m-rate-s").textContent = `± ${(f.rateSe * 100).toFixed(2)} pts (parity slope)`;
  $("m-div").textContent = pct(f.dividend);
  $("m-div-s").textContent = r.american ? `naive European fit: r ${pct(r.naive.rate)}, q ${pct(r.naive.dividend)}` : `continuous yield equivalent`;
  $("m-atm").textContent = pct(r.atmIv);
  $("m-atm-s").textContent = r.atm ? `${r.atm.type === "C" ? "call" : "put"} K = ${r.atm.strike}` : "";

  const meanSpread = r.pairs.reduce((s, p) => s + p.callSpread + p.putSpread, 0) / r.pairs.length;
  const rt = r.quotes.filter((q) => Number.isFinite(q.roundTrip));
  const rtIn = rt.filter((q) => Math.abs(q.roundTrip) <= q.spread / 2 + 1e-9).length;
  const rtMax = Math.max(...rt.map((q) => Math.abs(q.roundTrip)));
  const cons = r.consistency.filter((c) => c.ok).length;
  const otm = r.quotes.filter((q) => q.otm && Number.isFinite(q.flat));
  const flatIn = otm.filter((q) => q.flat >= q.bid && q.flat <= q.ask).length;
  const worst = otm.reduce((w, q) => (Math.abs(q.flat - q.mid) > Math.abs(w.flat - w.mid) ? q : w), otm[0]);

  const checks = [
    [f.rmse < 0.5 * meanSpread ? "pass" : "fail", "Put–call parity",
      `C − P is linear in K across ${f.n} strikes: R² ${f.r2.toFixed(6)}, residual ${f.rmse.toFixed(3)} against a typical call + put spread of ${meanSpread.toFixed(3)}.` +
      (r.american ? ` Early-exercise premium removed first; without that the fit gives r = ${pct(r.naive.rate)}, which is meaningless.` : "")],
    [cons === r.consistency.length ? "pass" : cons >= 0.9 * r.consistency.length ? "info" : "fail", "Call and put implied vols agree",
      `${cons} / ${r.consistency.length} strikes: the out-of-the-money IV lies inside the in-the-money quote's IV bid–ask. One volatility explains both sides, so the fitted forward and the ${r.american ? "tree" : "formula"} are consistent.`],
    [rtIn === rt.length ? "pass" : "fail", "Round trip",
      `${rtIn} / ${rt.length} quotes: price → implied vol → price lands inside the bid–ask (max error ${rtMax.toExponential(1)}).`],
    ["info", "Flat volatility",
      `Using one σ (${pct(r.atmIv)}) for every strike prices ${flatIn} / ${otm.length} out-of-the-money quotes inside the spread; worst miss ${worst ? (worst.flat - worst.mid).toFixed(2) : "—"} at K = ${worst?.strike}. This is the smile: Black–Scholes with a single volatility is not a market model, and the IV column is how desks quote it.`],
  ];
  $("m-checks").innerHTML = checks.map(([k, t, d]) =>
    `<li>${chipHtml(k, k === "pass" ? "PASS" : k === "fail" ? "FAIL" : "NOTE")}<div><b>${t}</b><p>${d}</p></div></li>`).join("");

  // Smile.
  const lo = r.spot * 0.7, hi = r.spot * 1.3;
  const inRange = (q) => q.strike >= lo && q.strike <= hi;
  const otmQ = r.quotes.filter((q) => q.otm && inRange(q) && Number.isFinite(q.iv));
  const callsQ = r.quotes.filter((q) => q.type === "C" && inRange(q));
  const putsQ = r.quotes.filter((q) => q.type === "P" && inRange(q));
  const P = (v) => v * 100;
  smileChart.set({
    xName: "K", tipFmt: (v) => `${v.toFixed(2)}%`, yFmt: (v) => `${v.toFixed(0)}%`,
    series: [
      { name: "OTM mid", x: otmQ.map((q) => q.strike), y: otmQ.map((q) => P(q.iv)), color: COL.gold, width: 1.8,
        band: { lo: otmQ.map((q) => P(q.ivBid)), hi: otmQ.map((q) => P(q.ivAsk)) } },
      { name: "Call", x: callsQ.map((q) => q.strike), y: callsQ.map((q) => P(q.iv)), color: COL.teal, line: false, dots: true, r: 2.2 },
      { name: "Put", x: putsQ.map((q) => q.strike), y: putsQ.map((q) => P(q.iv)), color: COL.rose, line: false, dots: true, r: 2.2 },
    ],
    yRange: (() => { const v = otmQ.map((q) => P(q.iv)); return [Math.max(0, Math.min(...v) - 3), Math.max(...v) + 3]; })(),
    hlines: [{ y: P(r.atmIv), color: COL.dim, dash: [4, 4], label: "ATM" }],
    vlines: [{ x: r.spot, color: "rgba(232,183,90,0.5)", label: "S" }],
    legend: [{ label: "OTM mid IV", color: COL.gold }, { label: "Calls", color: COL.teal }, { label: "Puts", color: COL.rose }],
  });

  const errQ = otmQ.filter((q) => Number.isFinite(q.flat));
  errChart.set({
    xName: "K", tipFmt: (v) => v.toFixed(3),
    series: [
      { name: "Model − mid", x: errQ.map((q) => q.strike), y: errQ.map((q) => q.flat - q.mid), color: COL.rose, dots: true, width: 1.6 },
      { name: "½ spread", x: errQ.map((q) => q.strike), y: errQ.map(() => 0), color: COL.dim, width: 1,
        band: { lo: errQ.map((q) => -q.spread / 2), hi: errQ.map((q) => q.spread / 2) }, bandColor: COL.teal },
    ],
    vlines: [{ x: r.spot, color: "rgba(232,183,90,0.5)", label: "S" }],
    legend: [{ label: "Flat-vol model − mid", color: COL.rose }, { label: "± ½ bid–ask", color: COL.teal }],
  });

  // Table.
  const head = `<thead><tr><th class="n">Strike</th><th>Type</th><th class="n">Bid</th><th class="n">Ask</th><th class="n">Mid</th><th class="n">IV</th><th class="n">IV bid–ask</th><th class="n">Round trip</th><th class="n">Flat-vol</th></tr></thead>`;
  const body = r.quotes.map((q, i) => {
    const inSpread = Number.isFinite(q.flat) && q.flat >= q.bid && q.flat <= q.ask;
    return `<tr data-i="${i}" class="${q.otm ? "" : "muted"}"><td class="n">${q.strike}</td><td>${q.type === "C" ? "Call" : "Put"}${q.otm ? "" : " · ITM"}</td>` +
      `<td class="n">${q.bid.toFixed(2)}</td><td class="n">${q.ask.toFixed(2)}</td><td class="n">${q.mid.toFixed(3)}</td>` +
      `<td class="n">${pct(q.iv)}</td><td class="n">${Number.isFinite(q.ivBid) ? (q.ivBid * 100).toFixed(1) : "—"}–${Number.isFinite(q.ivAsk) ? (q.ivAsk * 100).toFixed(1) : "—"}</td>` +
      `<td class="n ${Math.abs(q.roundTrip) <= q.spread / 2 ? "good" : "bad"}">${Number.isFinite(q.roundTrip) ? q.roundTrip.toExponential(1) : "—"}</td>` +
      `<td class="n ${inSpread ? "good" : ""}">${num(q.flat, 3)}</td></tr>`;
  }).join("");
  $("m-table").innerHTML = head + `<tbody>${body}</tbody>`;
}
