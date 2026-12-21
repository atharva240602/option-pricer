// Throughput and convergence benchmark.
//
//   pricer_bench            -> thread-scaling table and convergence CSV (bench/convergence.csv)

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <thread>

#include "pricer/black_scholes.hpp"
#include "pricer/monte_carlo.hpp"

using namespace pricer;

int main(int argc, char** argv) {
    const char* csv_path = argc > 1 ? argv[1] : "convergence.csv";
    MarketParams p;  // ATM 1y call, S=K=100, r=5%, vol=20%
    const double exact = bs_price(OptionType::Call, p);

    // ---- thread scaling: 20M-path European call ---------------------------------
    const unsigned hw = std::max(1u, std::thread::hardware_concurrency());
    std::printf("Thread scaling, European call, 20M paths (antithetic + control variate)\n");
    std::printf("%8s %12s %14s %10s\n", "threads", "time (ms)", "M paths/s", "speedup");
    double base_ms = 0;
    for (unsigned t = 1; t <= hw; t *= 2) {
        McConfig c;
        c.paths = 20'000'000; c.threads = t;
        mc_european(OptionType::Call, p, c);  // warm-up
        const McResult r = mc_european(OptionType::Call, p, c);
        if (t == 1) base_ms = r.elapsed_ms;
        std::printf("%8u %12.1f %14.1f %9.2fx\n", t, r.elapsed_ms, r.paths / r.elapsed_ms / 1e3,
                    base_ms / r.elapsed_ms);
        if (t * 2 > hw && t != hw) t = hw / 2;  // make sure the last row uses every thread
    }

    // ---- convergence: error vs paths, plain vs variance-reduced -----------------
    std::FILE* f = std::fopen(csv_path, "w");
    if (!f) { std::perror(csv_path); return 1; }
    std::fprintf(f, "paths,plain_price,plain_se,vr_price,vr_se,exact\n");
    std::printf("\nConvergence (exact %.6f), written to %s\n", exact, csv_path);
    std::printf("%10s %12s %10s %12s %10s\n", "paths", "plain", "se", "anti+cv", "se");
    for (std::uint64_t n = 1000; n <= 10'000'000; n *= 10) {
        McConfig plain;
        plain.paths = n; plain.antithetic = false; plain.control_variate = false;
        McConfig vr;
        vr.paths = n;
        const McResult a = mc_european(OptionType::Call, p, plain);
        const McResult b = mc_european(OptionType::Call, p, vr);
        std::fprintf(f, "%llu,%.8f,%.8f,%.8f,%.8f,%.8f\n", static_cast<unsigned long long>(n),
                     a.price, a.std_error, b.price, b.std_error, exact);
        std::printf("%10llu %12.6f %10.6f %12.6f %10.6f\n", static_cast<unsigned long long>(n),
                    a.price, a.std_error, b.price, b.std_error);
    }
    std::fclose(f);
    return 0;
}
