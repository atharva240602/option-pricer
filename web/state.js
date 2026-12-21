// Shared pricing inputs. Views subscribe to changes; inputs and the Market tab publish them.
export const state = {
  contract: "european", type: "call",
  spot: 100, strike: 100, vol: 0.2, rate: 0.05, dividend: 0, expiry: 1, steps: 12,
  paths: 1_000_000, seed: 42, antithetic: true, controlVariate: true,
  qty: 1, mult: 100,
};

export const params = () => ({ ...state });

const subscribers = new Set();
export const onChange = (fn) => subscribers.add(fn);
export function changed(what = "inputs") {
  for (const fn of subscribers) fn(what);
}
