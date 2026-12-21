#pragma once

#include <stdexcept>
#include <string>

namespace pricer {

enum class OptionType { Call, Put };

// Market and contract inputs for a single-asset option under Black–Scholes dynamics.
// All rates are continuously compounded and annualised; T is in years.
struct MarketParams {
    double spot = 100.0;      // S0
    double strike = 100.0;    // K
    double rate = 0.05;       // r, risk-free rate
    double dividend = 0.0;    // q, continuous dividend yield
    double vol = 0.20;        // sigma
    double expiry = 1.0;      // T

    void validate() const {
        if (!(spot > 0.0)) throw std::invalid_argument("spot must be > 0");
        if (!(strike > 0.0)) throw std::invalid_argument("strike must be > 0");
        if (!(vol >= 0.0)) throw std::invalid_argument("vol must be >= 0");
        if (!(expiry >= 0.0)) throw std::invalid_argument("expiry must be >= 0");
    }
};

inline double payoff(OptionType type, double s, double k) {
    const double x = (type == OptionType::Call) ? s - k : k - s;
    return x > 0.0 ? x : 0.0;
}

}  // namespace pricer
