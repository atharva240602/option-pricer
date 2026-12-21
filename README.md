# Option Pricer

[![CI](https://github.com/atharva240602/option-pricer/actions/workflows/ci.yml/badge.svg)](https://github.com/atharva240602/option-pricer/actions/workflows/ci.yml)
[![Live demo](https://github.com/atharva240602/option-pricer/actions/workflows/pages.yml/badge.svg)](https://atharva240602.github.io/option-pricer/)

A derivatives pricing library in modern C++17, with an interactive front end that runs the same code compiled to WebAssembly.

**Live demo: [atharva240602.github.io/option-pricer](https://atharva240602.github.io/option-pricer/)**. The C++ engine runs in your browser, in a Web Worker. The site has four tabs:

- **Price.** Price a European, American or Asian option every way the library can, with Greeks per option and per position, and a spot × vol P&L scenario grid.
- **Market check.** Load a real option chain (CSV). It backs out the market's forward, rate and dividend from put–call parity, solves implied vols, and runs four validity checks. Click a quote to price it.
- **Verify.** Shows the work behind every number:
  - a Black–Scholes equation tree with each node recomputed in JavaScript and compared to the C++ engine
  - analytic Greeks against finite differences
  - put–call parity
  - the Monte Carlo estimator rebuilt from its running sums
  - an interactive binomial lattice that explains every node

| Method | Contracts | Notes |
|---|---|---|
| Black–Scholes–Merton, closed form | European call and put | Continuous dividend yield, all five Greeks, implied-vol solver |
| Monte Carlo | European, arithmetic Asian | Antithetic variates and control variates, 95% confidence intervals, multithreaded |
| Cox–Ross–Rubinstein binomial tree | European, American | Early exercise checked at every node |

## Results

All numbers below come from `pricer_cli` and `pricer_bench` on an AMD Ryzen 7 4800H (8 cores, 16 threads), built with g++ 12 at `-O3`.

**At-the-money one-year put** (S = K = 100, r = 5%, σ = 20%), 2M paths:

```
Black-Scholes (closed form)         5.5735
Monte Carlo                         price     std err    time     variance reduction
  plain                             5.5728    0.0061     23.9 ms    1.0x
  antithetic                        5.5698    0.0047     12.0 ms    1.7x
  antithetic + control variate      5.5753    0.0019     10.0 ms    9.9x
Binomial (2000 steps)   European 5.5725   American 6.0900   early-exercise premium 0.5175
Asian, 12 fixings       arithmetic (MC + geometric CV) 3.5344 ± 0.0001   variance reduction 1675x
```

**Thread scaling**, 20M paths, European call:

| Threads | Time | Throughput | Speedup |
|---:|---:|---:|---:|
| 1 | 1041 ms | 19.2M paths/s | 1.00× |
| 2 | 518 ms | 38.6M paths/s | 2.01× |
| 4 | 269 ms | 74.4M paths/s | 3.87× |
| 8 | 143 ms | 139.4M paths/s | 7.26× |
| 16 | 88 ms | 227.2M paths/s | 11.82× |

**Convergence**: standard error versus path count for the at-the-money call (exact value 10.450584):

| Paths | Plain MC (s.e.) | Antithetic + CV (s.e.) |
|---:|---:|---:|
| 1,000 | 9.8660 (0.4386) | 10.5301 (0.0787) |
| 100,000 | 10.3505 (0.0462) | 10.4546 (0.0087) |
| 10,000,000 | 10.4446 (0.0047) | 10.4514 (0.0009) |

The variance-reduced estimator at 100k paths is about as precise as plain Monte Carlo at 10M paths.

## Validation on real market data

`pricer_chain` (and the Market check tab) take a chain of bid/ask quotes and test the pricer against it. Here it is on the SPY options expiring 2027-03-19, quoted at the 2026-12-18 close (spot 727.39, 91 days, American exercise, 115 quotes):

```
0. Naive European parity on American quotes:  r = -5.05%  q = -9.04%   <- early-exercise premium
1. Parity, early-exercise premium removed:    r = 6.02% (+/- 0.37)  q = 1.44%  F = 735.74 (+/- 0.02)
   R^2 = 0.999976, residual 0.197 vs mean (call + put) spread 2.939
2. Call vs put implied vol (American, tree): 30/30 strikes consistent within the bid-ask
3. Round trip price -> IV -> price:           115/115 inside the bid-ask
4. One flat vol (ATM 16.36%):                  1/61 OTM quotes inside the bid-ask  (the smile)
```

What this shows:

- The forward is pinned tightly.
- Calls and puts imply the same volatility once early exercise is handled.
- The engines invert each other exactly.
- Black–Scholes with a single volatility cannot fit a real chain. That is expected, and it is why volatility is quoted by strike.

Two cautions:

- **The rate/dividend split is less certain than the forward.** SPY pays discrete quarterly dividends, while the model uses a continuous yield.
- **Market data is not bundled.** The quotes came from Yahoo Finance's delayed page for personal testing. Bring your own file: the parser accepts `type,strike,bid,ask` rows with `# spot/quote_date/expiry/style` headers, or wide `STRIKE,C_BID,C_ASK,P_BID,P_ASK` end-of-day files.

## Design notes

- **Random numbers.** The generator is xoshiro256++, seeded through SplitMix64, with normals from the Marsaglia polar method. It is several times faster than `std::mt19937_64` and its state is small enough to create one per block of paths.
- **Deterministic parallelism.** Paths are split into fixed blocks of 4,096. Each block's random stream depends only on `(seed, block index)`, and block results are reduced in a fixed order. As a result the price is *bit-identical* for any thread count, and a test checks this.
- **Control variates with a fitted β.** The coefficient is estimated from the same sample, β = Cov(Y, X) / Var(X), and the reported standard error accounts for it. The controls are:
  - the discounted terminal stock price, for European options (its mean S₀e^(−qT) is known exactly)
  - the closed-form geometric-average Asian, for arithmetic Asians (correlation ≈ 0.999, hence the 1000×+ variance reduction)
- **Variance-reduction factor.** Every result reports how many times more paths plain Monte Carlo would need for the same standard error, measured from the same run.
- **Implied volatility.** Newton–Raphson on vega, starting from the Brenner–Subrahmanyam approximation and safeguarded by a bisection bracket. It returns NaN when the price violates no-arbitrage bounds, rather than silently returning garbage.
- **WebAssembly.** The library builds with Emscripten into a 66 KB `.wasm` file, exposed through Embind. The page runs two Web Workers: one for closed forms, so the sliders stay at 60 fps, and one for Monte Carlo.

## Tests

35 GoogleTest cases (`tests/`), run in CI on Linux and Windows:

- Black–Scholes matches Hull's textbook example (Example 15.6: c = 4.76, p = 0.81).
- Put–call parity holds to 1e-10, with and without dividends.
- Each analytic Greek (Δ, Γ, vega, Θ, ρ) matches a central finite difference, for calls and puts.
- Implied vol round-trips (price → σ → price) across strikes and vols, and returns NaN outside arbitrage bounds.
- All four Monte Carlo variants land within 4 standard errors of the closed form.
- Standard error falls as 1/√N, and variance reduction is verified to actually reduce variance.
- Results are bit-identical on 1 thread and on 7 threads.
- A single-fixing geometric Asian equals the European price, and the arithmetic Asian lies between the geometric Asian and the European (AM–GM).
- The put–call parity fit recovers r and q exactly from a synthetic chain with a smile.
- American implied vol round-trips through the tree.
- The full lattice matches the fast tree, and only American puts exercise early.
- The binomial tree converges to Black–Scholes; an American call with no dividends equals the European call; and the American put converges, to 4.4867, within 0.01 of the Longstaff–Schwartz (2001) finite-difference benchmark (S = 36, K = 40: 4.478).

## Build

Requires CMake ≥ 3.20 and a C++17 compiler. GoogleTest is fetched automatically.

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure
./build/pricer_cli --type put --paths 2000000
./build/pricer_bench
./build/pricer_chain quotes.csv          # validate against a real option chain
```

WebAssembly build, which needs the [Emscripten SDK](https://emscripten.org):

```bash
emcmake cmake -S . -B build-wasm -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm            # writes web/wasm/pricer.{js,wasm}
python scripts/serve.py             # layout check, then http://localhost:8080
```

The site is laid out once, at 1360 px, and `web/fit.js` zooms the page to the window, so every laptop and desktop sees the same layout. Phones fall back to a responsive single column.

The site has a light (cream) and a dark (black) theme with a toggle that remembers the choice. Every colour is a variable in `web/styles.css`; `scripts/check_theme.py` checks that both themes match and that text stays readable.

`scripts/serve.py` serves the site only after a layout check passes. The check opens it in headless Chrome or Edge at ten screen sizes, from a 1024×768 laptop to a 4K monitor, including common Windows scaling settings. On every tab it fails on:

- sideways scrolling
- an element outside the window or its card
- clipped content
- a broken two-column layout

The Pages workflow runs the same check before every deploy. To run it alone, use `python scripts/serve.py --check-only`; to serve without it, add `--skip-check`. To see one size's report in a browser, open the site with `?layoutcheck`.

## Layout

```
include/pricer/   public headers: types, black_scholes, monte_carlo, binomial, rng, normal
src/              implementations
tests/            GoogleTest suite
apps/             pricer_cli: price one contract every way; pricer_chain: validate against a quote file
bench/            thread scaling and convergence benchmark
wasm/             Embind bindings
web/              static site (HTML/CSS/JS, dependency-free canvas charts)
scripts/serve.py  local server with the pre-serve layout check
data/             your quote files (gitignored)
```

## References

- J. Hull, *Options, Futures, and Other Derivatives*.
- P. Glasserman, *Monte Carlo Methods in Financial Engineering* (2003), ch. 4 on variance reduction.
- A. Kemna and A. Vorst, "A pricing method for options based on average asset values" (1990).
- F. Longstaff and E. Schwartz, "Valuing American options by simulation" (2001).
- D. Blackman and S. Vigna, "Scrambled linear pseudorandom number generators" (2021).

## License

MIT
