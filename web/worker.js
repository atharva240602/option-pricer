// Runs the WebAssembly engine off the main thread so the page stays responsive.
import createPricer from "./wasm/pricer.js";

const ready = createPricer();

self.onmessage = async ({ data: { id, fn, args } }) => {
  const m = await ready;
  const t0 = performance.now();
  try {
    const result = m[fn](...args);
    self.postMessage({ id, result, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
