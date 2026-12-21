#include "pricer/binomial.hpp"

#include <algorithm>
#include <cmath>
#include <vector>

namespace pricer {

double binomial_price(OptionType type, Exercise ex, const MarketParams& p, int steps) {
    p.validate();
    if (steps < 1) throw std::invalid_argument("steps must be >= 1");
    if (p.expiry <= 0.0) return payoff(type, p.spot, p.strike);

    const double dt = p.expiry / steps;
    const double u = std::exp(p.vol * std::sqrt(dt));
    const double d = 1.0 / u;
    const double growth = std::exp((p.rate - p.dividend) * dt);
    const double disc = std::exp(-p.rate * dt);
    if (u - d < 1e-15) {  // zero vol: deterministic forward
        return std::exp(-p.rate * p.expiry) *
               payoff(type, p.spot * std::exp((p.rate - p.dividend) * p.expiry), p.strike);
    }
    const double q = (growth - d) / (u - d);
    if (q < 0.0 || q > 1.0) {
        throw std::invalid_argument("too few steps: risk-neutral probability outside [0, 1]");
    }
    const double pu = disc * q, pd = disc * (1.0 - q);

    // Terminal layer: node j has j up-moves.
    std::vector<double> v(steps + 1);
    const double u2 = u * u;
    double s = p.spot * std::pow(d, steps);
    for (int j = 0; j <= steps; ++j, s *= u2) v[j] = payoff(type, s, p.strike);

    const bool american = (ex == Exercise::American);
    for (int i = steps - 1; i >= 0; --i) {
        double si = p.spot * std::pow(d, i);  // lowest node at step i
        for (int j = 0; j <= i; ++j, si *= u2) {
            const double cont = pu * v[j + 1] + pd * v[j];
            v[j] = american ? std::max(cont, payoff(type, si, p.strike)) : cont;
        }
    }
    return v[0];
}

BinomialLattice binomial_lattice(OptionType type, Exercise ex, const MarketParams& p, int steps) {
    p.validate();
    if (steps < 1 || steps > 2000) throw std::invalid_argument("steps must be in [1, 2000]");
    if (!(p.expiry > 0) || !(p.vol > 0)) throw std::invalid_argument("lattice needs expiry > 0 and vol > 0");
    BinomialLattice L;
    L.steps = steps;
    L.dt = p.expiry / steps;
    L.up = std::exp(p.vol * std::sqrt(L.dt));
    L.down = 1.0 / L.up;
    L.discount = std::exp(-p.rate * L.dt);
    L.prob = (std::exp((p.rate - p.dividend) * L.dt) - L.down) / (L.up - L.down);
    if (L.prob < 0.0 || L.prob > 1.0) {
        throw std::invalid_argument("too few steps: risk-neutral probability outside [0, 1]");
    }
    const std::size_t n_nodes = static_cast<std::size_t>(steps + 1) * (steps + 2) / 2;
    L.spot.resize(n_nodes);
    L.value.resize(n_nodes);
    L.exercised.assign(n_nodes, 0);
    auto at = [](int i, int j) { return static_cast<std::size_t>(i) * (i + 1) / 2 + j; };

    for (int i = 0; i <= steps; ++i)
        for (int j = 0; j <= i; ++j)
            L.spot[at(i, j)] = p.spot * std::pow(L.up, j) * std::pow(L.down, i - j);
    for (int j = 0; j <= steps; ++j) L.value[at(steps, j)] = payoff(type, L.spot[at(steps, j)], p.strike);
    for (int i = steps - 1; i >= 0; --i) {
        for (int j = 0; j <= i; ++j) {
            const double cont = L.discount * (L.prob * L.value[at(i + 1, j + 1)] +
                                              (1.0 - L.prob) * L.value[at(i + 1, j)]);
            const double ex_val = payoff(type, L.spot[at(i, j)], p.strike);
            if (ex == Exercise::American && ex_val > cont) {
                L.value[at(i, j)] = ex_val;
                L.exercised[at(i, j)] = 1;
            } else {
                L.value[at(i, j)] = cont;
            }
        }
    }
    return L;
}

}  // namespace pricer
