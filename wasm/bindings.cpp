// Embind layer: exposes the C++ pricing library to JavaScript.
// Every function takes a plain JS object of market inputs and returns a JS object;
// library exceptions are caught here and returned as { error: "..." }.

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <exception>
#include <string>
#include <vector>

#include "pricer/binomial.hpp"
#include "pricer/black_scholes.hpp"
#include "pricer/market.hpp"
#include "pricer/monte_carlo.hpp"

using emscripten::val;
using namespace pricer;

namespace {

MarketParams params(const val& o) {
    MarketParams p;
    p.spot = o["spot"].as<double>();
    p.strike = o["strike"].as<double>();
    p.rate = o["rate"].as<double>();
    p.dividend = o["dividend"].as<double>();
    p.vol = o["vol"].as<double>();
    p.expiry = o["expiry"].as<double>();
    return p;
}

OptionType option_type(const val& o) {
    return o["type"].as<std::string>() == "put" ? OptionType::Put : OptionType::Call;
}

McConfig mc_config(const val& o) {
    McConfig c;
    c.paths = static_cast<std::uint64_t>(o["paths"].as<double>());
    c.steps = o["steps"].as<int>();
    c.seed = static_cast<std::uint64_t>(o["seed"].as<double>());
    c.antithetic = o["antithetic"].as<bool>();
    c.control_variate = o["controlVariate"].as<bool>();
    return c;
}

val error(const std::exception& e) {
    val out = val::object();
    out.set("error", std::string(e.what()));
    return out;
}

val to_js(const McResult& r) {
    val out = val::object();
    out.set("price", r.price);
    out.set("stdError", r.std_error);
    out.set("ciLow", r.ci_low);
    out.set("ciHigh", r.ci_high);
    out.set("paths", static_cast<double>(r.paths));
    out.set("elapsedMs", r.elapsed_ms);
    out.set("varianceReduction", r.variance_reduction);
    out.set("beta", r.cv_beta);
    out.set("samples", r.samples);
    out.set("payoffMean", r.payoff_mean);
    out.set("payoffVar", r.payoff_var);
    out.set("controlSampleMean", r.control_sample_mean);
    out.set("controlMean", r.control_mean);
    out.set("controlVar", r.control_var);
    out.set("covariance", r.covariance);
    return out;
}

val to_array(const std::vector<double>& v) {
    // Copy into a JS-owned Float64Array so it outlives the wasm heap view.
    return val::global("Float64Array").new_(emscripten::typed_memory_view(v.size(), v.data()))
        .call<val>("slice");
}

// ---- exported functions --------------------------------------------------------

val black_scholes(const val& o) {
    try {
        const auto p = params(o);
        const auto t = option_type(o);
        const Greeks g = bs_greeks(t, p);
        val out = val::object();
        out.set("price", bs_price(t, p));
        out.set("delta", g.delta);
        out.set("gamma", g.gamma);
        out.set("vega", g.vega);
        out.set("theta", g.theta);
        out.set("rho", g.rho);
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val implied_volatility(const val& o, double market_price) {
    try {
        val out = val::object();
        out.set("vol", implied_vol(option_type(o), market_price, params(o)));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val monte_carlo(const val& o) {
    try {
        const auto p = params(o);
        const auto t = option_type(o);
        const auto c = mc_config(o);
        const std::string kind = o["contract"].as<std::string>();
        if (kind == "asian") return to_js(mc_asian_arithmetic(t, p, c));
        return to_js(mc_european(t, p, c));
    } catch (const std::exception& e) { return error(e); }
}

val geometric_asian(const val& o, int fixings) {
    try {
        val out = val::object();
        out.set("price", geometric_asian_price(option_type(o), params(o), fixings));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val binomial(const val& o, int steps) {
    try {
        const auto p = params(o);
        const auto t = option_type(o);
        val out = val::object();
        out.set("european", binomial_price(t, Exercise::European, p, steps));
        out.set("american", binomial_price(t, Exercise::American, p, steps));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

// Price and Greeks across a range of spot prices, for the main chart.
// American values come from a binomial tree with `tree_steps` steps per point.
val spot_curve(const val& o, double s_min, double s_max, int n, int tree_steps) {
    try {
        MarketParams p = params(o);
        const auto t = option_type(o);
        const bool want_american = tree_steps > 0;
        std::vector<double> s(n), price(n), delta(n), gamma(n), vega(n), theta(n), payoff_v(n),
            american(want_american ? n : 0);
        for (int i = 0; i < n; ++i) {
            p.spot = s_min + (s_max - s_min) * i / (n - 1);
            const Greeks g = bs_greeks(t, p);
            s[i] = p.spot;
            price[i] = bs_price(t, p);
            delta[i] = g.delta; gamma[i] = g.gamma; vega[i] = g.vega; theta[i] = g.theta;
            payoff_v[i] = payoff(t, p.spot, p.strike);
            if (want_american) american[i] = binomial_price(t, Exercise::American, p, tree_steps);
        }
        val out = val::object();
        out.set("spot", to_array(s));
        out.set("price", to_array(price));
        out.set("delta", to_array(delta));
        out.set("gamma", to_array(gamma));
        out.set("vega", to_array(vega));
        out.set("theta", to_array(theta));
        out.set("payoff", to_array(payoff_v));
        if (want_american) out.set("american", to_array(american));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val sample_paths(const val& o, int steps, int n_paths, double seed) {
    try {
        val out = val::object();
        out.set("steps", steps);
        out.set("values",
                to_array(simulate_paths(params(o), steps, n_paths, static_cast<std::uint64_t>(seed))));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val lattice(const val& o, int steps, bool american) {
    try {
        if (steps > 12) throw std::invalid_argument("lattice display is limited to 12 steps");
        const auto L = binomial_lattice(option_type(o), american ? Exercise::American : Exercise::European,
                                        params(o), steps);
        std::vector<double> ex(L.exercised.begin(), L.exercised.end());
        val out = val::object();
        out.set("steps", L.steps);
        out.set("dt", L.dt);
        out.set("up", L.up);
        out.set("down", L.down);
        out.set("prob", L.prob);
        out.set("discount", L.discount);
        out.set("spot", to_array(L.spot));
        out.set("value", to_array(L.value));
        out.set("exercised", to_array(ex));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

val fit_to_js(const ParityFit& f) {
    val out = val::object();
    out.set("discount", f.discount);
    out.set("forward", f.forward);
    out.set("rate", f.rate);
    out.set("dividend", f.dividend);
    out.set("r2", f.r2);
    out.set("rmse", f.rmse);
    out.set("rateSe", f.rate_se);
    out.set("forwardSe", f.forward_se);
    out.set("n", f.n);
    return out;
}

// pairs: [{strike, callMid, putMid, callSpread, putSpread}]
val parity(const val& pairs_js, double spot, double expiry, bool american) {
    try {
        std::vector<ChainPair> pairs;
        std::vector<double> k, y, w;
        const int n = pairs_js["length"].as<int>();
        for (int i = 0; i < n; ++i) {
            const val q = pairs_js[i];
            ChainPair cp{q["strike"].as<double>(), q["callMid"].as<double>(), q["putMid"].as<double>(),
                         q["callSpread"].as<double>(), q["putSpread"].as<double>()};
            pairs.push_back(cp);
            k.push_back(cp.strike);
            y.push_back(cp.call_mid - cp.put_mid);
            const double spread = std::max(1e-3, cp.call_spread + cp.put_spread);
            w.push_back(1.0 / (spread * spread));
        }
        val out = val::object();
        out.set("naive", fit_to_js(fit_parity(k, y, spot, expiry, w)));
        out.set("fit", fit_to_js(american ? fit_parity_american(pairs, spot, expiry)
                                          : fit_parity(k, y, spot, expiry, w)));
        return out;
    } catch (const std::exception& e) { return error(e); }
}

// quotes: [{type, strike, price}] -> implied vols (NaN where none exists)
val implied_vols(const val& o, const val& quotes, bool american, int steps) {
    try {
        MarketParams p = params(o);
        const int n = quotes["length"].as<int>();
        std::vector<double> out(n);
        for (int i = 0; i < n; ++i) {
            const val q = quotes[i];
            p.strike = q["strike"].as<double>();
            const OptionType t = q["type"].as<std::string>() == "P" ? OptionType::Put : OptionType::Call;
            const double price = q["price"].as<double>();
            out[i] = american ? implied_vol_american(t, price, p, steps, 1e-6) : implied_vol(t, price, p);
        }
        return to_array(out);
    } catch (const std::exception& e) { return error(e); }
}

// quotes: [{type, strike, vol}] -> model prices
val price_batch(const val& o, const val& quotes, bool american, int steps) {
    try {
        MarketParams p = params(o);
        const int n = quotes["length"].as<int>();
        std::vector<double> out(n);
        for (int i = 0; i < n; ++i) {
            const val q = quotes[i];
            p.strike = q["strike"].as<double>();
            p.vol = q["vol"].as<double>();
            const OptionType t = q["type"].as<std::string>() == "P" ? OptionType::Put : OptionType::Call;
            out[i] = !std::isfinite(p.vol) ? NAN
                     : american ? binomial_price(t, Exercise::American, p, steps) : bs_price(t, p);
        }
        return to_array(out);
    } catch (const std::exception& e) { return error(e); }
}

// Value of the selected contract under spot and vol shocks; row-major [volShock][spotShock].
// Asian values use Monte Carlo with common random numbers (same seed in every cell).
val scenario_grid(const val& o, const val& spot_shocks, const val& vol_shocks) {
    try {
        const MarketParams base = params(o);
        const auto t = option_type(o);
        const std::string kind = o["contract"].as<std::string>();
        McConfig c = mc_config(o);
        c.paths = 40'000;
        const int ns = spot_shocks["length"].as<int>(), nv = vol_shocks["length"].as<int>();
        std::vector<double> out;
        for (int i = 0; i < nv; ++i) {
            for (int j = 0; j < ns; ++j) {
                MarketParams p = base;
                p.spot = base.spot * (1.0 + spot_shocks[j].as<double>());
                p.vol = std::max(0.001, base.vol + vol_shocks[i].as<double>());
                double v;
                if (kind == "american") v = binomial_price(t, Exercise::American, p, 300);
                else if (kind == "asian") v = mc_asian_arithmetic(t, p, c).price;
                else v = bs_price(t, p);
                out.push_back(v);
            }
        }
        return to_array(out);
    } catch (const std::exception& e) { return error(e); }
}

}  // namespace

EMSCRIPTEN_BINDINGS(pricer_module) {
    emscripten::function("blackScholes", &black_scholes);
    emscripten::function("impliedVol", &implied_volatility);
    emscripten::function("monteCarlo", &monte_carlo);
    emscripten::function("geometricAsian", &geometric_asian);
    emscripten::function("binomial", &binomial);
    emscripten::function("spotCurve", &spot_curve);
    emscripten::function("samplePaths", &sample_paths);
    emscripten::function("lattice", &lattice);
    emscripten::function("parity", &parity);
    emscripten::function("impliedVols", &implied_vols);
    emscripten::function("priceBatch", &price_batch);
    emscripten::function("scenarioGrid", &scenario_grid);
}
