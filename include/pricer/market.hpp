#pragma once

#include <vector>

#include "pricer/binomial.hpp"
#include "pricer/types.hpp"

namespace pricer {

// Put–call parity for European options:  C - P = D * (F - K),  with D = exp(-rT) the
// discount factor and F the forward. Regressing (C - P) on K across strikes gives
// slope -D and intercept D*F, i.e. the market's own discount rate and forward,
// with no rate or dividend assumption needed.
struct ParityFit {
    double discount = 1.0;  // D
    double forward = 0.0;   // F
    double rate = 0.0;      // r = -ln(D) / T
    double dividend = 0.0;  // q = r - ln(F / S) / T
    double r2 = 0.0;        // goodness of fit
    double rmse = 0.0;      // residual root-mean-square error, in price units
    double rate_se = 0.0;   // standard error of r from the regression slope
    double forward_se = 0.0;
    int n = 0;
};

// Weighted least squares; pass empty weights for ordinary least squares. Weighting by
// 1 / spread^2 keeps wide, stale quotes from dominating.
ParityFit fit_parity(const std::vector<double>& strikes, const std::vector<double>& call_minus_put,
                     double spot, double expiry, const std::vector<double>& weights = {});

// One strike of a chain with both a call and a put quote.
struct ChainPair {
    double strike = 0, call_mid = 0, put_mid = 0, call_spread = 0, put_spread = 0;
};

// Parity for American options. American prices include an early-exercise premium, so
// C - P is not linear in K and a plain fit gives nonsense rates. Each pass estimates the
// premium (binomial American minus Black-Scholes, at the strike's implied vol), removes it
// to get European-equivalent prices, and refits. Converges in a few passes.
ParityFit fit_parity_american(const std::vector<ChainPair>& pairs, double spot, double expiry,
                              int passes = 5, int steps = 300);

// Implied volatility for an American option: bisection on the binomial tree price.
// Returns NaN if the price is below intrinsic value or above the no-arbitrage bound.
double implied_vol_american(OptionType type, double market_price, MarketParams p, int steps = 300,
                            double tol = 1e-7);

}  // namespace pricer
