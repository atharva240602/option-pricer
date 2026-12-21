#include <gtest/gtest.h>

#include <cmath>
#include <vector>

#include "pricer/binomial.hpp"
#include "pricer/black_scholes.hpp"
#include "pricer/market.hpp"

using namespace pricer;

TEST(ParityFit, RecoversRateAndDividendFromASyntheticChain) {
    MarketParams p;
    p.spot = 727.39; p.rate = 0.041; p.dividend = 0.013; p.expiry = 91.0 / 365;
    std::vector<double> k, cmp;
    for (double strike = 600; strike <= 850; strike += 5) {
        p.strike = strike;
        p.vol = 0.12 + 0.0004 * std::abs(strike - 727);  // a smile does not affect parity
        k.push_back(strike);
        cmp.push_back(bs_price(OptionType::Call, p) - bs_price(OptionType::Put, p));
    }
    const ParityFit f = fit_parity(k, cmp, p.spot, p.expiry);
    EXPECT_NEAR(f.rate, 0.041, 1e-10);
    EXPECT_NEAR(f.dividend, 0.013, 1e-10);
    EXPECT_NEAR(f.forward, p.spot * std::exp((0.041 - 0.013) * p.expiry), 1e-8);
    EXPECT_NEAR(f.r2, 1.0, 1e-12);
    EXPECT_LT(f.rmse, 1e-9);
}

TEST(ParityFit, RejectsDegenerateInput) {
    EXPECT_THROW(fit_parity({100}, {1}, 100, 1), std::invalid_argument);
    EXPECT_THROW(fit_parity({100, 100}, {1, 2}, 100, 1), std::invalid_argument);
}

TEST(AmericanImpliedVol, RoundTripsThroughTheTree) {
    MarketParams p;
    p.spot = 100; p.rate = 0.05; p.expiry = 0.5;
    for (double k : {85.0, 100.0, 115.0}) {
        for (double vol : {0.15, 0.3, 0.6}) {
            p.strike = k; p.vol = vol;
            const double price = binomial_price(OptionType::Put, Exercise::American, p, 300);
            if (price - payoff(OptionType::Put, p.spot, k) < 1e-3) continue;  // no time value
            EXPECT_NEAR(implied_vol_american(OptionType::Put, price, p, 300), vol, 1e-5)
                << "K=" << k << " vol=" << vol;
        }
    }
}

TEST(AmericanImpliedVol, NanBelowIntrinsic) {
    MarketParams p;
    p.strike = 120;
    EXPECT_TRUE(std::isnan(implied_vol_american(OptionType::Put, 19.0, p)));
}

TEST(BinomialLattice, RootMatchesFastTreeAndLeavesArePayoffs) {
    MarketParams p;
    p.strike = 105; p.dividend = 0.01;
    for (Exercise ex : {Exercise::European, Exercise::American}) {
        const auto L = binomial_lattice(OptionType::Put, ex, p, 6);
        EXPECT_NEAR(L.value[0], binomial_price(OptionType::Put, ex, p, 6), 1e-12);
        for (int j = 0; j <= 6; ++j) {
            const std::size_t idx = 6 * 7 / 2 + j;
            EXPECT_DOUBLE_EQ(L.value[idx], payoff(OptionType::Put, L.spot[idx], p.strike));
        }
    }
}

TEST(BinomialLattice, OnlyAmericanPutsExerciseEarly) {
    MarketParams p;
    p.strike = 130;  // deep in the money: early exercise should appear
    auto count = [](const BinomialLattice& L) {
        int c = 0;
        for (auto e : L.exercised) c += e;
        return c;
    };
    EXPECT_GT(count(binomial_lattice(OptionType::Put, Exercise::American, p, 10)), 0);
    EXPECT_EQ(count(binomial_lattice(OptionType::Put, Exercise::European, p, 10)), 0);
    EXPECT_EQ(count(binomial_lattice(OptionType::Call, Exercise::American, p, 10)), 0);  // q = 0
}
