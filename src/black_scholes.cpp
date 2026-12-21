#include "pricer/black_scholes.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

#include "pricer/normal.hpp"

namespace pricer {

namespace {

struct D12 {
    double d1, d2, sqrt_t, df_r, df_q;
};

D12 compute_d(const MarketParams& p) {
    const double sqrt_t = std::sqrt(p.expiry);
    const double sig_sqrt_t = p.vol * sqrt_t;
    const double d1 =
        (std::log(p.spot / p.strike) + (p.rate - p.dividend + 0.5 * p.vol * p.vol) * p.expiry) /
        sig_sqrt_t;
    return {d1, d1 - sig_sqrt_t, sqrt_t, std::exp(-p.rate * p.expiry),
            std::exp(-p.dividend * p.expiry)};
}

// With zero time or zero vol the terminal price is deterministic: the option is worth the
// discounted intrinsic value of the forward.
bool degenerate(const MarketParams& p) { return p.expiry <= 0.0 || p.vol * std::sqrt(p.expiry) < 1e-12; }

}  // namespace

double bs_price(OptionType type, const MarketParams& p) {
    p.validate();
    if (degenerate(p)) {
        const double fwd_s = p.spot * std::exp(-p.dividend * p.expiry);
        const double fwd_k = p.strike * std::exp(-p.rate * p.expiry);
        return payoff(type, fwd_s, fwd_k);
    }
    const D12 d = compute_d(p);
    if (type == OptionType::Call) {
        return p.spot * d.df_q * norm_cdf(d.d1) - p.strike * d.df_r * norm_cdf(d.d2);
    }
    return p.strike * d.df_r * norm_cdf(-d.d2) - p.spot * d.df_q * norm_cdf(-d.d1);
}

Greeks bs_greeks(OptionType type, const MarketParams& p) {
    p.validate();
    Greeks g;
    if (degenerate(p)) {
        const double df_q = std::exp(-p.dividend * p.expiry);
        const double df_r = std::exp(-p.rate * p.expiry);
        const bool itm = (type == OptionType::Call) ? p.spot * df_q > p.strike * df_r
                                                    : p.spot * df_q < p.strike * df_r;
        if (itm) {
            const double sign = (type == OptionType::Call) ? 1.0 : -1.0;
            g.delta = sign * df_q;
            g.rho = sign * p.strike * p.expiry * df_r;
        }
        return g;
    }
    const D12 d = compute_d(p);
    const double pdf_d1 = norm_pdf(d.d1);
    g.gamma = d.df_q * pdf_d1 / (p.spot * p.vol * d.sqrt_t);
    g.vega = p.spot * d.df_q * pdf_d1 * d.sqrt_t;
    const double decay = -p.spot * d.df_q * pdf_d1 * p.vol / (2.0 * d.sqrt_t);
    if (type == OptionType::Call) {
        g.delta = d.df_q * norm_cdf(d.d1);
        g.theta = decay - p.rate * p.strike * d.df_r * norm_cdf(d.d2) +
                  p.dividend * p.spot * d.df_q * norm_cdf(d.d1);
        g.rho = p.strike * p.expiry * d.df_r * norm_cdf(d.d2);
    } else {
        g.delta = d.df_q * (norm_cdf(d.d1) - 1.0);
        g.theta = decay + p.rate * p.strike * d.df_r * norm_cdf(-d.d2) -
                  p.dividend * p.spot * d.df_q * norm_cdf(-d.d1);
        g.rho = -p.strike * p.expiry * d.df_r * norm_cdf(-d.d2);
    }
    return g;
}

double implied_vol(OptionType type, double market_price, MarketParams p, double tol, int max_iter) {
    p.validate();
    const double nan = std::numeric_limits<double>::quiet_NaN();
    if (p.expiry <= 0.0) return nan;

    const double df_q = std::exp(-p.dividend * p.expiry);
    const double df_r = std::exp(-p.rate * p.expiry);
    const double lower = payoff(type, p.spot * df_q, p.strike * df_r);
    const double upper = (type == OptionType::Call) ? p.spot * df_q : p.strike * df_r;
    if (!(market_price > lower) || !(market_price < upper)) return nan;

    double lo = 1e-8, hi = 10.0;
    // Brenner–Subrahmanyam starting point, clamped into the bracket.
    double sigma = std::sqrt(2.0 * 3.14159265358979323846 / p.expiry) * market_price / p.spot;
    sigma = std::clamp(sigma, 0.05, 3.0);

    for (int i = 0; i < max_iter; ++i) {
        p.vol = sigma;
        const double diff = bs_price(type, p) - market_price;
        if (std::abs(diff) < tol) return sigma;
        // Price is increasing in vol, so the sign of diff tightens the bracket.
        if (diff > 0.0) hi = sigma; else lo = sigma;

        const double vega = bs_greeks(type, p).vega;
        double next = (vega > 1e-14) ? sigma - diff / vega : 0.5 * (lo + hi);
        if (!(next > lo && next < hi)) next = 0.5 * (lo + hi);  // Newton left the bracket
        if (hi - lo < tol) return next;
        sigma = next;
    }
    return sigma;
}

}  // namespace pricer
