#include <gtest/gtest.h>

#include <cmath>
#include <numeric>

#include "pricer/black_scholes.hpp"
#include "pricer/monte_carlo.hpp"

using namespace pricer;

namespace {
McConfig cfg(std::uint64_t paths, bool anti, bool cv, unsigned threads = 0) {
    McConfig c;
    c.paths = paths; c.antithetic = anti; c.control_variate = cv; c.threads = threads;
    return c;
}
}  // namespace

// All four estimator variants must bracket the closed-form price. Seeds are fixed, so
// these tests are deterministic; 4 standard errors leaves a wide margin.
class EuropeanVsClosedForm
    : public ::testing::TestWithParam<std::tuple<OptionType, bool, bool>> {};

TEST_P(EuropeanVsClosedForm, WithinFourStandardErrors) {
    const auto [type, anti, cv] = GetParam();
    MarketParams p;
    p.spot = 100; p.strike = 105; p.rate = 0.03; p.dividend = 0.01; p.vol = 0.3; p.expiry = 1.5;
    const McResult r = mc_european(type, p, cfg(400'000, anti, cv));
    const double exact = bs_price(type, p);
    EXPECT_LT(std::abs(r.price - exact), 4 * r.std_error)
        << "mc=" << r.price << " exact=" << exact << " se=" << r.std_error;
    EXPECT_LE(r.ci_low, r.price);
    EXPECT_GE(r.ci_high, r.price);
}

INSTANTIATE_TEST_SUITE_P(
    AllVariants, EuropeanVsClosedForm,
    ::testing::Combine(::testing::Values(OptionType::Call, OptionType::Put), ::testing::Bool(),
                       ::testing::Bool()));

TEST(MonteCarlo, VarianceReductionActuallyReducesVariance) {
    MarketParams p;
    const McResult plain = mc_european(OptionType::Call, p, cfg(200'000, false, false));
    const McResult both = mc_european(OptionType::Call, p, cfg(200'000, true, true));
    EXPECT_NEAR(plain.variance_reduction, 1.0, 1e-9);
    EXPECT_GT(both.variance_reduction, 2.0);
    EXPECT_LT(both.std_error, plain.std_error);
}

TEST(MonteCarlo, StandardErrorShrinksAsOneOverRootN) {
    MarketParams p;
    const double se1 = mc_european(OptionType::Call, p, cfg(100'000, false, false)).std_error;
    const double se4 = mc_european(OptionType::Call, p, cfg(400'000, false, false)).std_error;
    EXPECT_NEAR(se4 / se1, 0.5, 0.03);
}

TEST(MonteCarlo, ResultIsIndependentOfThreadCount) {
    MarketParams p;
    const McResult one = mc_european(OptionType::Put, p, cfg(300'000, true, true, 1));
    const McResult many = mc_european(OptionType::Put, p, cfg(300'000, true, true, 7));
    EXPECT_EQ(one.price, many.price);  // bit-identical, not just close
    EXPECT_EQ(one.std_error, many.std_error);
}

TEST(MonteCarlo, SeedChangesTheEstimate) {
    MarketParams p;
    McConfig a = cfg(50'000, true, false), b = a;
    b.seed = 7;
    EXPECT_NE(mc_european(OptionType::Call, p, a).price, mc_european(OptionType::Call, p, b).price);
}

TEST(GeometricAsian, SingleFixingEqualsEuropean) {
    MarketParams p;
    p.dividend = 0.02;
    for (OptionType t : {OptionType::Call, OptionType::Put}) {
        EXPECT_NEAR(geometric_asian_price(t, p, 1), bs_price(t, p), 1e-12);
    }
}

TEST(ArithmeticAsian, ControlVariateAndPlainAgree) {
    MarketParams p;
    McConfig c = cfg(400'000, false, false);
    c.steps = 12;
    const McResult plain = mc_asian_arithmetic(OptionType::Call, p, c);
    c.control_variate = true; c.antithetic = true;
    const McResult vr = mc_asian_arithmetic(OptionType::Call, p, c);
    const double tol = 4 * std::hypot(plain.std_error, vr.std_error);
    EXPECT_NEAR(plain.price, vr.price, tol);
    // The geometric control is almost perfectly correlated with the arithmetic payoff.
    EXPECT_GT(vr.variance_reduction, 50.0);
}

TEST(ArithmeticAsian, CallIsWorthAtLeastGeometricCall) {
    // Arithmetic mean >= geometric mean path by path (AM-GM), so the call is worth more.
    MarketParams p;
    McConfig c = cfg(200'000, true, true);
    c.steps = 52;
    const McResult r = mc_asian_arithmetic(OptionType::Call, p, c);
    EXPECT_GT(r.price, geometric_asian_price(OptionType::Call, p, 52));
    EXPECT_LT(r.price, bs_price(OptionType::Call, p));  // averaging lowers volatility
}

TEST(SimulatePaths, ShapeStartAndRiskNeutralDrift) {
    MarketParams p;
    const int steps = 10, n = 20'000;
    const auto paths = simulate_paths(p, steps, n, 1);
    ASSERT_EQ(paths.size(), static_cast<size_t>(n * (steps + 1)));
    double sum_st = 0;
    for (int j = 0; j < n; ++j) {
        EXPECT_EQ(paths[j * (steps + 1)], p.spot);
        sum_st += paths[j * (steps + 1) + steps];
    }
    const double fwd = p.spot * std::exp(p.rate * p.expiry);
    EXPECT_NEAR(sum_st / n, fwd, 0.01 * fwd);
}
