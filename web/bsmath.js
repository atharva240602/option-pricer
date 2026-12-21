// Independent JavaScript implementation of the Black–Scholes pieces, used by the Verify tab
// to cross-check the C++ engine. It deliberately shares no code with the engine: the normal
// CDF here is Hart's algorithm (as given by West, 2005), not erfc.

export function ncdf(x) {
  const a = Math.abs(x);
  let c;
  if (a > 37) c = 0;
  else {
    const e = Math.exp(-a * a / 2);
    if (a < 7.07106781186547) {
      let b = 3.52624965998911e-2 * a + 0.700383064443688;
      b = b * a + 6.37396220353165; b = b * a + 33.912866078383; b = b * a + 112.079291497871;
      b = b * a + 221.213596169931; b = b * a + 220.206867912376;
      c = e * b;
      b = 8.83883476483184e-2 * a + 1.75566716318264; b = b * a + 16.064177579207;
      b = b * a + 86.7807322029461; b = b * a + 296.564248779674; b = b * a + 637.333633378831;
      b = b * a + 793.826512519948; b = b * a + 440.413735824752;
      c /= b;
    } else {
      let b = a + 0.65; b = a + 4 / b; b = a + 3 / b; b = a + 2 / b; b = a + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

export const npdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

// Every intermediate quantity of the Black–Scholes–Merton formula.
export function bsBreakdown({ spot: S, strike: K, rate: r, dividend: q, vol: s, expiry: T, type }) {
  const lnSK = Math.log(S / K);
  const drift = (r - q + 0.5 * s * s) * T;
  const sqrtT = Math.sqrt(T);
  const volSqrtT = s * sqrtT;
  const d1 = (lnSK + drift) / volSqrtT;
  const d2 = d1 - volSqrtT;
  const dfq = Math.exp(-q * T), dfr = Math.exp(-r * T);
  const call = type !== "put";
  const Nd1 = ncdf(call ? d1 : -d1), Nd2 = ncdf(call ? d2 : -d2);
  const assetLeg = S * dfq * Nd1;
  const cashLeg = K * dfr * Nd2;
  const price = call ? assetLeg - cashLeg : cashLeg - assetLeg;
  const pdf = npdf(d1);
  const greeks = {
    delta: call ? dfq * ncdf(d1) : dfq * (ncdf(d1) - 1),
    gamma: dfq * pdf / (S * volSqrtT),
    vega: S * dfq * pdf * sqrtT,
    theta: -S * dfq * pdf * s / (2 * sqrtT) + (call
      ? -r * K * dfr * ncdf(d2) + q * S * dfq * ncdf(d1)
      : r * K * dfr * ncdf(-d2) - q * S * dfq * ncdf(-d1)),
    rho: call ? K * T * dfr * ncdf(d2) : -K * T * dfr * ncdf(-d2),
  };
  return { lnSK, drift, sqrtT, volSqrtT, d1, d2, dfq, dfr, Nd1, Nd2, assetLeg, cashLeg, price, greeks, call,
           probITM: Nd2 };
}
