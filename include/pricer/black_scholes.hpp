#pragma once

#include "pricer/types.hpp"

namespace pricer {

// Sensitivities of the Black–Scholes price.
//   vega  : per 1.00 change in vol (divide by 100 for "per vol point")
//   theta : per year of calendar time (divide by 365 for "per day")
//   rho   : per 1.00 change in r
struct Greeks {
    double delta = 0.0;
    double gamma = 0.0;
    double vega = 0.0;
    double theta = 0.0;
    double rho = 0.0;
};

// Closed-form Black–Scholes–Merton price of a European option with continuous dividend yield.
double bs_price(OptionType type, const MarketParams& p);

// Closed-form Greeks.
Greeks bs_greeks(OptionType type, const MarketParams& p);

// Implied volatility from a market price. Newton–Raphson on vega, safeguarded by a
// bisection bracket so it always converges when a solution exists.
// Returns NaN if the price lies outside the no-arbitrage bounds.
double implied_vol(OptionType type, double market_price, MarketParams p, double tol = 1e-10,
                   int max_iter = 100);

}  // namespace pricer
