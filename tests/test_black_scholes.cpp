#include <gtest/gtest.h>

#include <cmath>

#include "pricer/black_scholes.hpp"

using namespace pricer;

namespace {
MarketParams hull_example() {
    // Hull, "Options, Futures, and Other Derivatives", Example 15.6:
    // S0 = 42, K = 40, r = 10%, sigma = 20%, T = 0.5  ->  c = 4.76, p = 0.81
    MarketParams p;
    p.spot = 42; p.strike = 40; p.rate = 0.10; p.vol = 0.20; p.expiry = 0.5;
    return p;
}
}  // namespace

TEST(BlackScholes, MatchesHullTextbookExample) {
    const auto p = hull_example();
    EXPECT_NEAR(bs_price(OptionType::Call, p), 4.76, 5e-3);
    EXPECT_NEAR(bs_price(OptionType::Put, p), 0.81, 5e-3);
}

TEST(BlackScholes, PutCallParityHoldsWithDividends) {
    for (double s : {60.0, 90.0, 100.0, 110.0, 160.0}) {
        for (double q : {0.0, 0.03}) {
            MarketParams p;
            p.spot = s; p.dividend = q; p.vol = 0.35; p.expiry = 2.0;
            const double lhs = bs_price(OptionType::Call, p) - bs_price(OptionType::Put, p);
            const double rhs = s * std::exp(-q * p.expiry) - p.strike * std::exp(-p.rate * p.expiry);
            EXPECT_NEAR(lhs, rhs, 1e-10) << "S=" << s << " q=" << q;
        }
    }
}

TEST(BlackScholes, PriceRespectsNoArbitrageBounds) {
    MarketParams p;
    for (double s : {50.0, 100.0, 150.0}) {
        p.spot = s;
        const double c = bs_price(OptionType::Call, p);
        EXPECT_GE(c, std::max(0.0, s - p.strike * std::exp(-p.rate * p.expiry)) - 1e-12);
        EXPECT_LE(c, s);
    }
}

TEST(BlackScholes, ZeroExpiryAndZeroVolGiveIntrinsic) {
    MarketParams p;
    p.spot = 110; p.expiry = 0.0;
    EXPECT_DOUBLE_EQ(bs_price(OptionType::Call, p), 10.0);
    EXPECT_DOUBLE_EQ(bs_price(OptionType::Put, p), 0.0);

    p.expiry = 1.0; p.vol = 0.0;
    EXPECT_NEAR(bs_price(OptionType::Call, p), 110.0 - 100.0 * std::exp(-0.05), 1e-12);
}

TEST(BlackScholes, RejectsInvalidInputs) {
    MarketParams p;
    p.spot = -1;
    EXPECT_THROW(bs_price(OptionType::Call, p), std::invalid_argument);
    p.spot = 100; p.vol = -0.1;
    EXPECT_THROW(bs_price(OptionType::Call, p), std::invalid_argument);
}

// Each analytic Greek must agree with a central finite difference of the price.
class GreeksVsFiniteDifference : public ::testing::TestWithParam<OptionType> {};

TEST_P(GreeksVsFiniteDifference, Agree) {
    const OptionType t = GetParam();
    MarketParams p;
    p.spot = 105; p.strike = 100; p.rate = 0.04; p.dividend = 0.02; p.vol = 0.25; p.expiry = 0.75;
    const Greeks g = bs_greeks(t, p);

    auto bump = [&](double MarketParams::*field, double h) {
        MarketParams up = p, dn = p;
        up.*field += h; dn.*field -= h;
        return std::pair{bs_price(t, up), bs_price(t, dn)};
    };
    const double h = 1e-4;
    auto [su, sd] = bump(&MarketParams::spot, h);
    EXPECT_NEAR(g.delta, (su - sd) / (2 * h), 1e-7);
    EXPECT_NEAR(g.gamma, (su - 2 * bs_price(t, p) + sd) / (h * h), 1e-4);
    auto [vu, vd] = bump(&MarketParams::vol, h);
    EXPECT_NEAR(g.vega, (vu - vd) / (2 * h), 1e-6);
    auto [ru, rd] = bump(&MarketParams::rate, h);
    EXPECT_NEAR(g.rho, (ru - rd) / (2 * h), 1e-6);
    auto [tu, td] = bump(&MarketParams::expiry, h);
    EXPECT_NEAR(g.theta, -(tu - td) / (2 * h), 1e-6);  // theta = -dV/dT
}

INSTANTIATE_TEST_SUITE_P(CallAndPut, GreeksVsFiniteDifference,
                         ::testing::Values(OptionType::Call, OptionType::Put));

TEST(ImpliedVol, RoundTripsAcrossStrikesAndVols) {
    for (OptionType t : {OptionType::Call, OptionType::Put}) {
        for (double k : {60.0, 90.0, 100.0, 120.0, 180.0}) {
            for (double vol : {0.05, 0.2, 0.6, 1.5}) {
                MarketParams p;
                p.strike = k; p.vol = vol;
                const double price = bs_price(t, p);
                // Deep in/out of the money at low vol there is no time value left, so vol is
                // not identifiable from the price. Skip those points.
                if (bs_greeks(t, p).vega < 1e-3) continue;
                EXPECT_NEAR(implied_vol(t, price, p), vol, 1e-6) << "K=" << k << " vol=" << vol;
            }
        }
    }
}

TEST(ImpliedVol, ReturnsNanOutsideArbitrageBounds) {
    MarketParams p;
    EXPECT_TRUE(std::isnan(implied_vol(OptionType::Call, 150.0, p)));  // above S
    EXPECT_TRUE(std::isnan(implied_vol(OptionType::Call, -1.0, p)));
}
