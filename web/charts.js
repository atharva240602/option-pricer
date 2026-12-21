// Minimal dependency-free canvas line chart with bands, reference lines and hover readout.

const FONT = '11px "JetBrains Mono", ui-monospace, monospace';
const GRID = "--grid";
const AXIS = "--dim";

// A theme colour name ("--ink") -> its current value.
export const tone = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// fit.js (page zoom) provides zoom-aware versions; these fallbacks keep the
// charts working if it is missing, e.g. a stale cached page.
export const localPoint = (el, e) => window.localPoint ? window.localPoint(el, e)
  : (({ left, top }) => ({ x: e.clientX - left, y: e.clientY - top }))(el.getBoundingClientRect());
export const canvasScale = (el) => window.canvasScale ? window.canvasScale(el) : (window.devicePixelRatio || 1);

function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

// Tick label with just enough decimals for the tick spacing.
function tickFmt(step) {
  const d = Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));
  return (v) => (Math.abs(v) >= 1e5 ? v.toExponential(1) : v.toFixed(d));
}

function linearTicks(min, max, count) {
  const step = niceStep(max - min, count);
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}

function logTicks(min, max) {
  const out = [];
  for (let e = Math.ceil(Math.log10(min) - 1e-9); 10 ** e <= max * (1 + 1e-9); e++) out.push(10 ** e);
  return out;
}

export const fmt = {
  num: (v, d = 2) => (Math.abs(v) >= 1e4 ? v.toExponential(1) : v.toFixed(d)),
  si: (v) => (v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${+(v / 1e3).toFixed(1)}k` : `${v}`),
};

export class Chart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.opts = null;
    this.mouse = null;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener("mousemove", (e) => {
      this.mouse = localPoint(canvas, e);
      this.draw();
    });
    window.addEventListener("themechange", () => this.draw());
    canvas.addEventListener("mouseleave", () => { this.mouse = null; this.draw(); });
  }

  set(opts) { this.opts = opts; this.draw(); }

  draw() {
    const o = this.opts;
    const c = this.canvas, ctx = this.ctx;
    const dpr = canvasScale(c);
    const W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!o) return;

    const pad = { l: 56, r: 14 + (o.padRight || 0), t: o.legend ? 28 : 12, b: 34 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    // ---- extents ----
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of o.series) {
      for (let i = 0; i < s.x.length; i++) {
        const x = s.x[i];
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        const ys = s.band ? [s.y[i], s.band.lo[i], s.band.hi[i]] : [s.y[i]];
        for (const y of ys) if (Number.isFinite(y)) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      }
    }
    for (const h of o.hlines || []) { y0 = Math.min(y0, h.y); y1 = Math.max(y1, h.y); }
    if (o.yRange) [y0, y1] = o.yRange;
    if (!Number.isFinite(y0)) return;
    if (y1 - y0 < 1e-12) { y0 -= 1; y1 += 1; }
    const yp = (y1 - y0) * 0.06; y0 -= yp; y1 += yp;
    if (o.xRange) [x0, x1] = o.xRange;

    const lx = (v) => (o.xLog ? Math.log10(v) : v);
    const sx = (v) => pad.l + ((lx(v) - lx(x0)) / (lx(x1) - lx(x0))) * pw;
    const sy = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * ph;
    const scale = { sx, sy, x0, x1, y0, y1, pad, pw, ph, W, H };

    // ---- grid + axes ----
    ctx.font = FONT; ctx.lineWidth = 1;
    ctx.fillStyle = tone(AXIS); ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const yCount = Math.max(3, Math.floor(ph / 55));
    const yFmt = o.yFmt || tickFmt(niceStep(y1 - y0, yCount));
    for (const t of linearTicks(y0, y1, yCount)) {
      const y = Math.round(sy(t)) + 0.5;
      ctx.strokeStyle = tone(GRID); ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
      ctx.fillText(yFmt(t), pad.l - 8, y);
    }
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const xCount = Math.max(3, Math.floor(pw / 90));
    const xt = o.xLog ? logTicks(x0, x1) : linearTicks(x0, x1, xCount);
    const xFmt = o.xFmt || tickFmt(niceStep(x1 - x0, xCount));
    for (const t of xt) {
      const x = Math.round(sx(t)) + 0.5;
      ctx.strokeStyle = tone(GRID); ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph); ctx.stroke();
      ctx.fillText(xFmt(t), x, pad.t + ph + 8);
    }
    if (o.xLabel) { ctx.textAlign = "right"; ctx.fillText(o.xLabel, pad.l + pw, pad.t + ph + 22); }

    ctx.save();
    ctx.beginPath(); ctx.rect(pad.l, pad.t, pw, ph); ctx.clip();

    // ---- reference lines ----
    const refLine = (x, y, xx, yy, l) => {
      ctx.strokeStyle = tone(l.color || AXIS); ctx.setLineDash(l.dash || [4, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(xx, yy); ctx.stroke(); ctx.setLineDash([]);
    };
    for (const v of o.vlines || []) refLine(sx(v.x), pad.t, sx(v.x), pad.t + ph, v);
    for (const h of o.hlines || []) refLine(pad.l, sy(h.y), pad.l + pw, sy(h.y), h);

    // ---- series ----
    for (const s of o.series) {
      if (s.band) {
        ctx.fillStyle = tone(s.bandColor || s.color); ctx.globalAlpha = 0.14;
        ctx.beginPath();
        const ok = s.x.map((_, i) => Number.isFinite(s.band.lo[i]) && Number.isFinite(s.band.hi[i]));
        let first = true;
        s.x.forEach((x, i) => { if (!ok[i]) return; first ? ctx.moveTo(sx(x), sy(s.band.hi[i])) : ctx.lineTo(sx(x), sy(s.band.hi[i])); first = false; });
        for (let i = s.x.length - 1; i >= 0; i--) if (ok[i]) ctx.lineTo(sx(s.x[i]), sy(s.band.lo[i]));
        ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = tone(s.color); ctx.lineWidth = s.width || 2; ctx.globalAlpha = s.alpha ?? 1;
      ctx.setLineDash(s.dash || []); ctx.lineJoin = "round";
      if (s.line !== false) {
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < s.x.length; i++) {
          if (!Number.isFinite(s.y[i])) { started = false; continue; }
          const X = sx(s.x[i]), Y = sy(s.y[i]);
          if (started) ctx.lineTo(X, Y); else { ctx.moveTo(X, Y); started = true; }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      if (s.dots) {
        ctx.fillStyle = tone(s.color);
        s.x.forEach((x, i) => {
          if (!Number.isFinite(s.y[i])) return;
          ctx.beginPath(); ctx.arc(sx(x), sy(s.y[i]), s.r || 2.5, 0, 7); ctx.fill();
        });
      }
    }
    for (const p of o.points || []) {
      ctx.fillStyle = tone(p.color); ctx.strokeStyle = tone("--bg"); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), p.r || 5, 0, 7); ctx.stroke(); ctx.fill();
    }
    ctx.restore();
    if (o.after) o.after(ctx, scale);

    // ---- labels on reference lines ----
    ctx.font = FONT; ctx.textBaseline = "bottom"; ctx.textAlign = "left";
    for (const v of o.vlines || []) if (v.label) { ctx.fillStyle = tone(v.color || AXIS); ctx.fillText(v.label, sx(v.x) + 5, pad.t + 14); }
    for (const h of o.hlines || []) if (h.label) { ctx.fillStyle = tone(h.color || AXIS); ctx.textAlign = "right"; ctx.fillText(h.label, pad.l + pw - 4, sy(h.y) - 3); }

    // ---- legend ----
    if (o.legend) {
      let x = pad.l; ctx.textBaseline = "middle"; ctx.textAlign = "left";
      for (const l of o.legend) {
        ctx.strokeStyle = tone(l.color); ctx.lineWidth = 2; ctx.setLineDash(l.dash || []);
        ctx.beginPath(); ctx.moveTo(x, 10); ctx.lineTo(x + 16, 10); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = tone("--muted"); ctx.fillText(l.label, x + 22, 10);
        x += 30 + ctx.measureText(l.label).width + 14;
      }
    }

    // ---- hover ----
    const m = this.mouse;
    if (o.hover === false || !m || m.x < pad.l || m.x > pad.l + pw || m.y < pad.t || m.y > pad.t + ph) return;
    const hs = o.series.filter((s) => s.name);
    if (!hs.length) return;
    const ref = hs[0];
    let best = 0, bd = Infinity;
    for (let i = 0; i < ref.x.length; i++) {
      const d = Math.abs(sx(ref.x[i]) - m.x);
      if (d < bd) { bd = d; best = i; }
    }
    const hx = ref.x[best];
    const X = sx(hx);
    ctx.strokeStyle = tone("--dim"); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X + 0.5, pad.t); ctx.lineTo(X + 0.5, pad.t + ph); ctx.stroke();

    const lines = [{ text: `${o.xName || "x"} ${(o.xFmt || ((v) => fmt.num(v)))(hx)}`, color: "--muted" }];
    for (const s of hs) {
      let j = 0, d0 = Infinity;
      for (let i = 0; i < s.x.length; i++) { const d = Math.abs(s.x[i] - hx); if (d < d0) { d0 = d; j = i; } }
      const v = s.y[j];
      if (!Number.isFinite(v)) continue;
      ctx.fillStyle = tone(s.color); ctx.beginPath(); ctx.arc(sx(s.x[j]), sy(v), 4, 0, 7); ctx.fill();
      let t = `${s.name} ${(o.tipFmt || o.yFmt || fmt.num)(v)}`;
      if (s.band) t += ` ± ${(o.tipFmt || fmt.num)((s.band.hi[j] - s.band.lo[j]) / 2)}`;
      lines.push({ text: t, color: s.color });
    }
    ctx.font = FONT;
    const bw = Math.max(...lines.map((l) => ctx.measureText(l.text).width)) + 20;
    const bh = lines.length * 17 + 10;
    let bx = X + 12; if (bx + bw > W - 4) bx = X - 12 - bw;
    const by = Math.min(Math.max(pad.t, m.y - bh / 2), pad.t + ph - bh);
    ctx.fillStyle = tone("--bg"); ctx.strokeStyle = tone("--ink");
    ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 0); ctx.fill(); ctx.stroke();
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    lines.forEach((l, i) => { ctx.fillStyle = tone(i ? l.color : "--muted"); ctx.fillText(l.text, bx + 10, by + 14 + i * 17); });
  }
}
