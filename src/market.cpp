#include "pricer/market.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace pricer {

ParityFit fit_parity(const std::vector<double>& strikes, const std::vector<double>& call_minus_put,
                     double spot, double expiry, const std::vector<double>& weights) {
    const std::size_t n = strikes.size();
    if (n < 2 || call_minus_put.size() != n) throw std::invalid_argument("need >= 2 matched strikes");
    if (!weights.empty() && weights.size() != n) throw std::invalid_argument("weights size mismatch");
    if (!(spot > 0) || !(expiry > 0)) throw std::invalid_argument("spot and expiry must be > 0");
    auto w = [&](std::size_t i) { return weights.empty() ? 1.0 : weights[i]; };

    double sw = 0, mk = 0, my = 0;
    for (std::size_t i = 0; i < n; ++i) { sw += w(i); mk += w(i) * strikes[i]; my += w(i) * call_minus_put[i]; }
    if (!(sw > 0)) throw std::invalid_argument("weights must be positive");
    mk /= sw; my /= sw;
    double skk = 0, sky = 0, syy = 0;
    for (std::size_t i = 0; i < n; ++i) {
        const double dk = strikes[i] - mk, dy = call_minus_put[i] - my;
        skk += w(i) * dk * dk; sky += w(i) * dk * dy; syy += w(i) * dy * dy;
    }
    if (skk <= 0) throw std::invalid_argument("strikes must not all be equal");
    const double slope = sky / skk;
    const double intercept = my - slope * mk;

    ParityFit f;
    f.n = static_cast<int>(n);
    f.discount = -slope;
    if (!(f.discount > 0)) throw std::domain_error("fitted discount factor is not positive");
    f.forward = intercept / f.discount;
    f.rate = -std::log(f.discount) / expiry;
    f.dividend = f.rate - std::log(f.forward / spot) / expiry;

    double sse = 0, wsse = 0;
    for (std::size_t i = 0; i < n; ++i) {
        const double e = call_minus_put[i] - (intercept + slope * strikes[i]);
        sse += e * e;
        wsse += w(i) * e * e;
    }
    f.rmse = std::sqrt(sse / n);
    f.r2 = syy > 0 ? 1.0 - wsse / syy : 1.0;
    if (n > 2) {
        // Weights are treated as relative precisions; residual scale estimated from the fit.
        const double s2 = wsse / (n - 2);
        const double slope_se = std::sqrt(s2 / skk);
        f.rate_se = slope_se / (f.discount * expiry);
        // F = -a / b. Delta method with the full covariance: a and b are strongly
        // (negatively) correlated because the strikes sit far from K = 0.
        const double var_a = s2 * (1.0 / sw + mk * mk / skk);
        const double var_b = s2 / skk;
        const double cov_ab = -mk * s2 / skk;
        const double ga = -1.0 / slope, gb = intercept / (slope * slope);
        f.forward_se = std::sqrt(std::max(0.0, ga * ga * var_a + gb * gb * var_b + 2 * ga * gb * cov_ab));
    }
    return f;
}

ParityFit fit_parity_american(const std::vector<ChainPair>& pairs, double spot, double expiry,
                              int passes, int steps) {
    const std::size_t n = pairs.size();
    std::vector<double> k(n), y(n), w(n), eep_c(n, 0.0), eep_p(n, 0.0);
    for (std::size_t i = 0; i < n; ++i) {
        k[i] = pairs[i].strike;
        const double spread = std::max(1e-3, pairs[i].call_spread + pairs[i].put_spread);
        w[i] = 1.0 / (spread * spread);
    }
    ParityFit f;
    for (int pass = 0; pass <= passes; ++pass) {
        for (std::size_t i = 0; i < n; ++i)
            y[i] = (pairs[i].call_mid - eep_c[i]) - (pairs[i].put_mid - eep_p[i]);
        f = fit_parity(k, y, spot, expiry, w);
        if (pass == passes) break;

        // Re-estimate each strike's premium at the current r, q and that strike's
        // implied vol (taken from the out-of-the-money side, the more liquid quote).
        MarketParams p;
        p.spot = spot; p.rate = f.rate; p.dividend = f.dividend; p.expiry = expiry;
        for (std::size_t i = 0; i < n; ++i) {
            p.strike = k[i];
            const bool call_otm = k[i] >= spot;
            const OptionType t = call_otm ? OptionType::Call : OptionType::Put;
            const double vol = implied_vol_american(t, call_otm ? pairs[i].call_mid : pairs[i].put_mid, p, steps, 1e-6);
            if (!std::isfinite(vol)) continue;
            p.vol = vol;
            eep_c[i] = binomial_price(OptionType::Call, Exercise::American, p, steps) -
                       binomial_price(OptionType::Call, Exercise::European, p, steps);
            eep_p[i] = binomial_price(OptionType::Put, Exercise::American, p, steps) -
                       binomial_price(OptionType::Put, Exercise::European, p, steps);
        }
    }
    return f;
}

double implied_vol_american(OptionType type, double market_price, MarketParams p, int steps,
                            double tol) {
    p.validate();
    const double nan = std::numeric_limits<double>::quiet_NaN();
    if (p.expiry <= 0) return nan;
    const double intrinsic = payoff(type, p.spot, p.strike);
    const double upper = (type == OptionType::Call) ? p.spot : p.strike;
    if (!(market_price > intrinsic) || !(market_price < upper)) return nan;

    auto price_at = [&](double vol) {
        p.vol = vol;
        return binomial_price(type, Exercise::American, p, steps);
    };
    // Lowest vol that keeps the tree's risk-neutral probability inside [0, 1].
    const double dt = p.expiry / steps;
    double lo = std::max(1e-3, 1.5 * std::abs(p.rate - p.dividend) * std::sqrt(dt)), hi = 5.0;
    if (price_at(lo) > market_price || price_at(hi) < market_price) return nan;
    // The tree price is increasing in vol; bisection is slow but cannot fail.
    while (hi - lo > tol) {
        const double mid = 0.5 * (lo + hi);
        (price_at(mid) < market_price ? lo : hi) = mid;
    }
    return 0.5 * (lo + hi);
}

}  // namespace pricer
