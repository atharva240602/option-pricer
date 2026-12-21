// The C++ library compiled to WebAssembly, running in Web Workers.
// `fast` serves closed-form and tree work so the UI tracks every keystroke;
// `slow` runs Monte Carlo and chain analysis so long jobs never block it.

class Engine {
  constructor() {
    this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.seq = 0;
    this.pending = new Map();
    this.worker.onmessage = ({ data }) => {
      const p = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.error) return p.reject(new Error(data.error));
      if (data.result && data.result.error) return p.reject(new Error(data.result.error));
      p.resolve(data);
    };
  }
  call(fn, ...args) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, fn, args });
    });
  }
  async get(fn, ...args) { return (await this.call(fn, ...args)).result; }
}

export const fast = new Engine();
export const slow = new Engine();

// Run at most one instance of an async job at a time; a trigger while it runs
// schedules exactly one more run, with whatever the state is by then.
export function coalesce(job, onError = console.error) {
  let running = false, dirty = false;
  const run = async () => {
    if (running) { dirty = true; return; }
    running = true;
    try { await job(); } catch (e) { onError(e); }
    finally {
      running = false;
      if (dirty) { dirty = false; run(); }
    }
  };
  return run;
}

export const $ = (id) => document.getElementById(id);
// Names of the theme colours in styles.css; charts.js looks them up when drawing.
export const COL = { main: "--ink", teal: "--teal", rose: "--rose", violet: "--violet", dim: "--dim", muted: "--muted" };

export const money = (v, d = 2) =>
  (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const num = (v, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : "—");
export const pct = (v, d = 2) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : "—");
export const signed = (v, d = 4) => (Number.isFinite(v) ? (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(d) : "—");
