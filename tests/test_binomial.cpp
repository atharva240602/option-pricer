#include <gtest/gtest.h>

#include "pricer/binomial.hpp"
#include "pricer/black_scholes.hpp"

using namespace pricer;

TEST(Binomial, EuropeanConvergesToBlackScholes) {
    MarketParams p;
    p.strike = 95; p.dividend = 0.02; p.vol = 0.25;
    for (OptionType t : {OptionType::Call, OptionType::Put}) {
        EXPECT_NEAR(binomial_price(t, Exercise::European, p, 2000), bs_price(t, p), 5e-3);
    }
}

TEST(Binomial, AmericanCallWithoutDividendsEqualsEuropean) {
    // Never optimal to exercise a call early on a non-dividend-paying stock.
    MarketParams p;
    EXPECT_NEAR(binomial_price(OptionType::Call, Exercise::American, p, 1000),
                binomial_price(OptionType::Call, Exercise::European, p, 1000), 1e-10);
}

TEST(Binomial, AmericanPutMatchesLongstaffSchwartzBenchmark) {
    // Longstaff & Schwartz (2001), Table 1: S=36, K=40, r=6%, sigma=20%, T=1.
    // Their finite-difference American put = 4.478, European = 3.844. Their grid is coarse;
    // the tree converges to 4.4867, so the published value is checked to within 0.01.
    MarketParams p;
    p.spot = 36; p.strike = 40; p.rate = 0.06; p.vol = 0.20; p.expiry = 1.0;
    const double am2k = binomial_price(OptionType::Put, Exercise::American, p, 2000);
    const double am8k = binomial_price(OptionType::Put, Exercise::American, p, 8000);
    EXPECT_NEAR(am2k, am8k, 1e-4);  // converged
    EXPECT_NEAR(am8k, 4.478, 1e-2);
    EXPECT_NEAR(bs_price(OptionType::Put, p), 3.844, 5e-3);
}

TEST(Binomial, EarlyExercisePremiumIsNonNegative) {
    MarketParams p;
    for (double s : {70.0, 90.0, 100.0, 120.0}) {
        p.spot = s;
        EXPECT_GE(binomial_price(OptionType::Put, Exercise::American, p, 500),
                  binomial_price(OptionType::Put, Exercise::European, p, 500));
    }
}
