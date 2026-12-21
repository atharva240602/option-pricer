#pragma once

#include <vector>

#include "pricer/types.hpp"

namespace pricer {

enum class Exercise { European, American };

// Cox–Ross–Rubinstein binomial tree. O(steps^2) time, O(steps) memory.
// American exercise is checked at every node, which is what Black–Scholes cannot do.
double binomial_price(OptionType type, Exercise ex, const MarketParams& p, int steps = 1000);

// The whole tree, for inspection and display. Node (i, j) is at time step i with j up-moves
// and is stored at index i * (i + 1) / 2 + j.
struct BinomialLattice {
    int steps = 0;
    double dt = 0, up = 0, down = 0, prob = 0, discount = 0;  // discount per step
    std::vector<double> spot, value;
    std::vector<unsigned char> exercised;  // 1 where early exercise beats continuation
};

BinomialLattice binomial_lattice(OptionType type, Exercise ex, const MarketParams& p, int steps);

}  // namespace pricer
