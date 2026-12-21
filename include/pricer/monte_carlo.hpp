#pragma once

#include <cstdint>
#include <vector>

#include "pricer/types.hpp"

namespace pricer {

struct McConfig {
    std::uint64_t paths = 1'000'000;  // simulated paths (antithetic pairs count as two)
    int steps = 12;                   // monitoring dates for path-dependent payoffs
    std::uint64_t seed = 42;
    bool antithetic = true;
    bool control_variate = true;
    unsigned threads = 0;  // 0 = all hardware threads; ignored in single-threaded builds
};

struct McResult {
    double price = 0.0;
    double std_error = 0.0;
    double ci_low = 0.0;   // 95% confidence interval
    double ci_high = 0.0;
    std::uint64_t paths = 0;
    double elapsed_ms = 0.0;
    // Variance of a plain estimator divided by the variance actually achieved, at the
    // same path count. "8x" means plain Monte Carlo would need 8x as many paths.
    double variance_reduction = 1.0;
    double cv_beta = 0.0;  // fitted control-variate coefficient (0 if unused)
    unsigned threads_used = 1;

    // Estimator internals, so a run can be checked by hand (see the Verify tab).
    double samples = 0;              // n: independent samples (antithetic pairs count once)
    double payoff_mean = 0;          // mean of Y, the discounted payoff (pair-averaged)
    double payoff_var = 0;           // sample variance of Y
    double control_sample_mean = 0;  // mean of X, the control
    double control_mean = 0;         // E[X], known exactly
    double control_var = 0;          // sample variance of X
    double covariance = 0;           // sample Cov(X, Y)
};

// European option. Control variate: the discounted terminal stock price, whose
// expectation S0*exp(-qT) is known exactly.
McResult mc_european(OptionType type, const MarketParams& p, const McConfig& cfg);

// Arithmetic-average Asian option with cfg.steps equally spaced fixings (no closed form).
// Control variate: the geometric-average Asian, which has a closed form.
McResult mc_asian_arithmetic(OptionType type, const MarketParams& p, const McConfig& cfg);

// Closed-form price of a discretely monitored geometric-average Asian option.
double geometric_asian_price(OptionType type, const MarketParams& p, int fixings);

// Sample GBM paths for display: row-major, n_paths rows of (steps + 1) prices.
std::vector<double> simulate_paths(const MarketParams& p, int steps, int n_paths,
                                   std::uint64_t seed);

}  // namespace pricer
