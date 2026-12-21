#include "pricer/monte_carlo.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <tuple>
#include <utility>

#include "pricer/normal.hpp"
#include "pricer/rng.hpp"

#if !defined(__EMSCRIPTEN__) || defined(__EMSCRIPTEN_PTHREADS__)
#define PRICER_HAS_THREADS 1
#include <thread>
#endif

namespace pricer {

namespace {

// Running sums for one block of samples. Y is the payoff estimator, X the control,
// R the individual (non-antithetic-averaged) payoffs used to measure plain-MC variance.
struct Sums {
    double n = 0, sy = 0, syy = 0, sx = 0, sxx = 0, sxy = 0;
    double nr = 0, sr = 0, srr = 0;

    void add(const Sums& o) {
        n += o.n; sy += o.sy; syy += o.syy; sx += o.sx; sxx += o.sxx; sxy += o.sxy;
        nr += o.nr; sr += o.sr; srr += o.srr;
    }
};

constexpr std::uint64_t kBlockUnits = 4096;

// Generic engine. path_fn(z, sign) maps a vector of standard normals (sign = +1 or -1
// for the antithetic mirror) to {discounted payoff, discounted control}.
template <class PathFn>
McResult run_mc(const McConfig& cfg, int dims, double control_mean, PathFn path_fn) {
    const auto start = std::chrono::steady_clock::now();
    const bool anti = cfg.antithetic;
    const std::uint64_t paths = std::max<std::uint64_t>(cfg.paths, 2);
    const std::uint64_t units = anti ? (paths + 1) / 2 : paths;  // independent samples
    const std::uint64_t n_blocks = (units + kBlockUnits - 1) / kBlockUnits;
    std::vector<Sums> block_sums(n_blocks);

    auto do_block = [&](std::uint64_t b) {
        NormalGen gen(stream_seed(cfg.seed, b));
        std::vector<double> z(dims);
        const std::uint64_t begin = b * kBlockUnits;
        const std::uint64_t end = std::min(units, begin + kBlockUnits);
        Sums s;
        for (std::uint64_t i = begin; i < end; ++i) {
            for (int d = 0; d < dims; ++d) z[d] = gen();
            double y, x;
            if (anti) {
                const auto [y1, x1] = path_fn(z, 1.0);
                const auto [y2, x2] = path_fn(z, -1.0);
                y = 0.5 * (y1 + y2);
                x = 0.5 * (x1 + x2);
                s.nr += 2; s.sr += y1 + y2; s.srr += y1 * y1 + y2 * y2;
            } else {
                std::tie(y, x) = path_fn(z, 1.0);
                s.nr += 1; s.sr += y; s.srr += y * y;
            }
            s.n += 1; s.sy += y; s.syy += y * y; s.sx += x; s.sxx += x * x; s.sxy += x * y;
        }
        block_sums[b] = s;
    };

    unsigned threads_used = 1;
#ifdef PRICER_HAS_THREADS
    unsigned want = cfg.threads ? cfg.threads : std::max(1u, std::thread::hardware_concurrency());
    want = static_cast<unsigned>(std::min<std::uint64_t>(want, n_blocks));
    if (want > 1) {
        std::atomic<std::uint64_t> next{0};
        std::vector<std::thread> pool;
        for (unsigned t = 0; t < want; ++t) {
            pool.emplace_back([&] {
                for (std::uint64_t b; (b = next.fetch_add(1)) < n_blocks;) do_block(b);
            });
        }
        for (auto& th : pool) th.join();
        threads_used = want;
    } else
#endif
    {
        for (std::uint64_t b = 0; b < n_blocks; ++b) do_block(b);
    }

    // Reduce in block order so the answer is bit-identical for any thread count.
    Sums t;
    for (const auto& s : block_sums) t.add(s);

    const double n = t.n;
    const double my = t.sy / n, mx = t.sx / n;
    const double vy = (t.syy - n * my * my) / (n - 1);
    const double vx = (t.sxx - n * mx * mx) / (n - 1);
    const double cxy = (t.sxy - n * mx * my) / (n - 1);

    McResult r;
    double est = my, var_unit = vy;
    if (cfg.control_variate && vx > 1e-300) {
        r.cv_beta = cxy / vx;
        est = my - r.cv_beta * (mx - control_mean);
        var_unit = std::max(0.0, vy - cxy * cxy / vx);
    }
    r.samples = n;
    r.payoff_mean = my;
    r.payoff_var = vy;
    r.control_sample_mean = mx;
    r.control_mean = control_mean;
    r.control_var = vx;
    r.covariance = cxy;
    r.price = est;
    r.std_error = std::sqrt(var_unit / n);
    r.ci_low = est - 1.959963984540054 * r.std_error;
    r.ci_high = est + 1.959963984540054 * r.std_error;
    r.paths = anti ? 2 * units : units;

    const double mr = t.sr / t.nr;
    const double vr = (t.srr - t.nr * mr * mr) / (t.nr - 1);
    const double se2 = r.std_error * r.std_error;
    r.variance_reduction = se2 > 0 ? (vr / t.nr) / se2 : 1.0;
    r.threads_used = threads_used;
    r.elapsed_ms =
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    return r;
}

}  // namespace

McResult mc_european(OptionType type, const MarketParams& p, const McConfig& cfg) {
    p.validate();
    const double drift = (p.rate - p.dividend - 0.5 * p.vol * p.vol) * p.expiry;
    const double vol_t = p.vol * std::sqrt(p.expiry);
    const double df = std::exp(-p.rate * p.expiry);
    const double s0 = p.spot, k = p.strike;
    const double control_mean = s0 * std::exp(-p.dividend * p.expiry);

    // A European payoff depends only on S_T, which GBM samples exactly in one step.
    return run_mc(cfg, 1, control_mean, [=](const std::vector<double>& z, double sign) {
        const double st = s0 * std::exp(drift + vol_t * sign * z[0]);
        return std::pair<double, double>{df * payoff(type, st, k), df * st};
    });
}

double geometric_asian_price(OptionType type, const MarketParams& p, int fixings) {
    p.validate();
    if (fixings < 1) throw std::invalid_argument("fixings must be >= 1");
    const double n = fixings, t = p.expiry;
    // ln G is normal: mean and variance of the average of ln S at t_i = i T / n.
    const double mu = std::log(p.spot) + (p.rate - p.dividend - 0.5 * p.vol * p.vol) * t * (n + 1) / (2 * n);
    const double var = p.vol * p.vol * t * (n + 1) * (2 * n + 1) / (6 * n * n);
    const double df = std::exp(-p.rate * t);
    const double fwd = std::exp(mu + 0.5 * var);  // E[G]
    if (var <= 1e-24) return df * payoff(type, fwd, p.strike);
    const double sd = std::sqrt(var);
    const double d1 = (mu - std::log(p.strike) + var) / sd;
    const double d2 = d1 - sd;
    if (type == OptionType::Call) return df * (fwd * norm_cdf(d1) - p.strike * norm_cdf(d2));
    return df * (p.strike * norm_cdf(-d2) - fwd * norm_cdf(-d1));
}

McResult mc_asian_arithmetic(OptionType type, const MarketParams& p, const McConfig& cfg) {
    p.validate();
    const int n = std::max(1, cfg.steps);
    const double dt = p.expiry / n;
    const double drift = (p.rate - p.dividend - 0.5 * p.vol * p.vol) * dt;
    const double vol_dt = p.vol * std::sqrt(dt);
    const double df = std::exp(-p.rate * p.expiry);
    const double log_s0 = std::log(p.spot), k = p.strike;
    const double control_mean = geometric_asian_price(type, p, n);

    return run_mc(cfg, n, control_mean, [=](const std::vector<double>& z, double sign) {
        double log_s = log_s0, sum = 0.0, sum_log = 0.0;
        for (int i = 0; i < n; ++i) {
            log_s += drift + vol_dt * sign * z[i];
            sum += std::exp(log_s);
            sum_log += log_s;
        }
        const double arith = sum / n;
        const double geo = std::exp(sum_log / n);
        return std::pair<double, double>{df * payoff(type, arith, k), df * payoff(type, geo, k)};
    });
}

std::vector<double> simulate_paths(const MarketParams& p, int steps, int n_paths,
                                   std::uint64_t seed) {
    p.validate();
    steps = std::max(1, steps);
    n_paths = std::max(0, n_paths);
    const double dt = p.expiry / steps;
    const double drift = (p.rate - p.dividend - 0.5 * p.vol * p.vol) * dt;
    const double vol_dt = p.vol * std::sqrt(dt);
    std::vector<double> out(static_cast<std::size_t>(n_paths) * (steps + 1));
    NormalGen gen(seed);
    for (int j = 0; j < n_paths; ++j) {
        double* row = &out[static_cast<std::size_t>(j) * (steps + 1)];
        row[0] = p.spot;
        for (int i = 1; i <= steps; ++i) row[i] = row[i - 1] * std::exp(drift + vol_dt * gen());
    }
    return out;
}

}  // namespace pricer
