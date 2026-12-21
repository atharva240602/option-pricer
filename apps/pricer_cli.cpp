// Command-line front end: prices one contract every way the library can and prints a table.
//
//   pricer_cli --spot 100 --strike 100 --rate 0.05 --vol 0.2 --expiry 1 --type put
//              [--dividend 0.0] [--paths 1000000] [--steps 12] [--seed 42] [--threads 0]

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "pricer/binomial.hpp"
#include "pricer/black_scholes.hpp"
#include "pricer/monte_carlo.hpp"

using namespace pricer;

namespace {

void usage() {
    std::puts(
        "usage: pricer_cli [--spot S] [--strike K] [--rate r] [--dividend q] [--vol sigma]\n"
        "                  [--expiry T] [--type call|put] [--paths N] [--steps n]\n"
        "                  [--seed s] [--threads t]");
}

void print_mc(const char* label, const McResult& r) {
    std::printf("  %-28s %10.4f   +/- %.4f  [%.4f, %.4f]  %7.1f ms  VR %6.1fx\n", label, r.price,
                r.std_error, r.ci_low, r.ci_high, r.elapsed_ms, r.variance_reduction);
}

}  // namespace

int main(int argc, char** argv) {
    MarketParams p;
    McConfig cfg;
    OptionType type = OptionType::Call;

    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "-h" || key == "--help") { usage(); return 0; }
        if (i + 1 >= argc) { usage(); return 1; }
        const char* val = argv[++i];
        if (key == "--spot") p.spot = std::atof(val);
        else if (key == "--strike") p.strike = std::atof(val);
        else if (key == "--rate") p.rate = std::atof(val);
        else if (key == "--dividend") p.dividend = std::atof(val);
        else if (key == "--vol") p.vol = std::atof(val);
        else if (key == "--expiry") p.expiry = std::atof(val);
        else if (key == "--type") type = std::strcmp(val, "put") == 0 ? OptionType::Put : OptionType::Call;
        else if (key == "--paths") cfg.paths = std::strtoull(val, nullptr, 10);
        else if (key == "--steps") cfg.steps = std::atoi(val);
        else if (key == "--seed") cfg.seed = std::strtoull(val, nullptr, 10);
        else if (key == "--threads") cfg.threads = static_cast<unsigned>(std::atoi(val));
        else { std::fprintf(stderr, "unknown option %s\n", key.c_str()); usage(); return 1; }
    }

    try {
        const char* name = type == OptionType::Call ? "call" : "put";
        std::printf("European %s  S=%.4g K=%.4g r=%.4g q=%.4g vol=%.4g T=%.4g\n\n", name, p.spot,
                    p.strike, p.rate, p.dividend, p.vol, p.expiry);

        const double bs = bs_price(type, p);
        const Greeks g = bs_greeks(type, p);
        std::printf("Black-Scholes (closed form)    %10.4f\n", bs);
        std::printf("  delta %.4f  gamma %.4f  vega %.4f  theta %.4f  rho %.4f\n\n", g.delta,
                    g.gamma, g.vega, g.theta, g.rho);

        std::printf("Monte Carlo, %llu paths\n", static_cast<unsigned long long>(cfg.paths));
        McConfig c = cfg;
        c.antithetic = false; c.control_variate = false;
        print_mc("plain", mc_european(type, p, c));
        c.antithetic = true;
        print_mc("antithetic", mc_european(type, p, c));
        c.control_variate = true;
        const McResult best = mc_european(type, p, c);
        print_mc("antithetic + control var.", best);
        std::printf("  threads used: %u, %.1f M paths/s\n\n", best.threads_used,
                    best.paths / best.elapsed_ms / 1e3);

        std::printf("Binomial tree (CRR, 2000 steps)\n");
        const double eu = binomial_price(type, Exercise::European, p, 2000);
        const double am = binomial_price(type, Exercise::American, p, 2000);
        std::printf("  European %10.4f   American %10.4f   early-exercise premium %.4f\n\n", eu,
                    am, am - eu);

        std::printf("Asian, arithmetic average of %d fixings\n", cfg.steps);
        std::printf("  geometric (closed form)       %10.4f\n",
                    geometric_asian_price(type, p, cfg.steps));
        print_mc("arithmetic (MC + geo. CV)", mc_asian_arithmetic(type, p, cfg));
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: %s\n", e.what());
        return 1;
    }
    return 0;
}
