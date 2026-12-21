// Validate the pricer against a real option chain.
//
//   pricer_chain quotes.csv [--band 0.10]
//
// The CSV has optional "# key: value" metadata lines (spot, quote_date, expiry, style),
// then a header with at least: type (C/P), strike, bid, ask.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "pricer/binomial.hpp"
#include "pricer/black_scholes.hpp"
#include "pricer/market.hpp"

using namespace pricer;

namespace {

struct Quote {
    char type;
    double strike, bid, ask;
    double mid() const { return 0.5 * (bid + ask); }
};

std::string trim(std::string s) {
    s.erase(0, s.find_first_not_of(" \t\r"));
    s.erase(s.find_last_not_of(" \t\r") + 1);
    return s;
}

// Days between two ISO dates (YYYY-MM-DD).
double days_between(const std::string& a, const std::string& b) {
    auto parse = [](const std::string& s) {
        std::tm t{};
        t.tm_year = std::stoi(s.substr(0, 4)) - 1900;
        t.tm_mon = std::stoi(s.substr(5, 2)) - 1;
        t.tm_mday = std::stoi(s.substr(8, 2));
        t.tm_hour = 12;
        return std::mktime(&t);
    };
    return std::round(std::difftime(parse(b), parse(a)) / 86400.0);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        std::puts("usage: pricer_chain quotes.csv [--band 0.10]");
        return 1;
    }
    double band = 0.10;
    for (int i = 2; i + 1 < argc; ++i)
        if (std::string(argv[i]) == "--band") band = std::atof(argv[i + 1]);

    std::ifstream in(argv[1]);
    if (!in) { std::perror(argv[1]); return 1; }
    std::map<std::string, std::string> meta;
    std::vector<std::string> header;
    std::vector<Quote> quotes;
    std::string line;
    while (std::getline(in, line)) {
        line = trim(line);
        if (line.empty()) continue;
        if (line[0] == '#') {
            const auto c = line.find(':');
            if (c != std::string::npos) meta[trim(line.substr(1, c - 1))] = trim(line.substr(c + 1));
            continue;
        }
        std::vector<std::string> cells;
        std::stringstream ss(line);
        for (std::string cell; std::getline(ss, cell, ',');) cells.push_back(trim(cell));
        if (header.empty()) { header = cells; continue; }
        auto col = [&](const char* name) {
            const auto it = std::find(header.begin(), header.end(), name);
            return it == header.end() ? std::string() : cells[it - header.begin()];
        };
        Quote q{static_cast<char>(std::toupper(col("type")[0])), std::atof(col("strike").c_str()),
                std::atof(col("bid").c_str()), std::atof(col("ask").c_str())};
        if (q.bid > 0 && q.ask >= q.bid) quotes.push_back(q);
    }

    const double spot = std::atof(meta["spot"].c_str());
    const double days = days_between(meta["quote_date"], meta["expiry"]);
    const double T = days / 365.0;
    const bool american = meta["style"] == "american";
    std::printf("%s  spot %.2f  quotes %s -> expiry %s  (%.0f days, T = %.4f)  %s exercise\n\n",
                meta["underlying"].c_str(), spot, meta["quote_date"].c_str(), meta["expiry"].c_str(),
                days, T, american ? "American" : "European");

    // ---- 1. put-call parity: market-implied discount rate and dividend yield -------------
    std::map<double, Quote> calls, puts;
    for (const auto& q : quotes) (q.type == 'C' ? calls : puts)[q.strike] = q;
    std::vector<double> ks, cmp, wts;
    std::vector<ChainPair> pairs;
    double spread_sum = 0;
    for (const auto& [k, c] : calls) {
        const auto it = puts.find(k);
        if (it == puts.end() || std::abs(k / spot - 1) > band) continue;
        const Quote& pq = it->second;
        ks.push_back(k);
        cmp.push_back(c.mid() - pq.mid());
        const double spread = (c.ask - c.bid) + (pq.ask - pq.bid);
        wts.push_back(1.0 / (spread * spread));
        pairs.push_back({k, c.mid(), pq.mid(), c.ask - c.bid, pq.ask - pq.bid});
        spread_sum += spread;
    }
    if (american) {
        const ParityFit raw = fit_parity(ks, cmp, spot, T, wts);
        std::printf("0. Naive European parity on American quotes (for comparison)\n");
        std::printf("   r = %.3f%%  q = %.3f%%  <- biased by the early-exercise premium\n\n",
                    raw.rate * 100, raw.dividend * 100);
    }
    const ParityFit f = american ? fit_parity_american(pairs, spot, T) : fit_parity(ks, cmp, spot, T, wts);
    std::printf("1. Put-call parity fit on %d strikes within %.0f%% of spot%s\n", f.n, band * 100,
                american ? ", early-exercise premium removed" : "");
    std::printf("   implied rate r = %.2f%% (+/- %.2f)   dividend yield q = %.2f%%   forward F = %.2f (+/- %.2f)\n",
                f.rate * 100, f.rate_se * 100, f.dividend * 100, f.forward, f.forward_se);
    std::printf("   R^2 = %.6f   residual RMSE = %.3f  vs  mean (call + put) spread %.3f\n\n", f.r2,
                f.rmse, spread_sum / ks.size());

    // ---- 2. implied vols, and do call and put IVs agree strike by strike? --------------
    MarketParams p;
    p.spot = spot; p.rate = f.rate; p.dividend = f.dividend; p.expiry = T;
    auto iv_of = [&](const Quote& q, double price) {
        p.strike = q.strike;
        const OptionType t = q.type == 'C' ? OptionType::Call : OptionType::Put;
        return american ? implied_vol_american(t, price, p, 300) : implied_vol(t, price, p);
    };
    auto price_of = [&](char type, double k, double vol) {
        p.strike = k; p.vol = vol;
        const OptionType t = type == 'C' ? OptionType::Call : OptionType::Put;
        return american ? binomial_price(t, Exercise::American, p, 500) : bs_price(t, p);
    };

    std::printf("2. Implied volatility (%s), out-of-the-money side shown, near the money\n",
                american ? "American, binomial tree" : "Black-Scholes");
    std::printf("   %7s %9s %9s %9s   %s\n", "strike", "call IV", "put IV", "diff", "ITM side's IV bid-ask");
    double atm_iv = NAN, best = 1e9;
    int n_pairs = 0, consistent = 0;
    for (double k : ks) {
        const double ivc = iv_of(calls[k], calls[k].mid());
        const double ivp = iv_of(puts[k], puts[k].mid());
        const Quote& otm = k >= spot ? calls[k] : puts[k];
        const Quote& itm = k >= spot ? puts[k] : calls[k];
        const double otm_iv = k >= spot ? ivc : ivp;
        // The in-the-money quote is wide, so its IV is only known to within its spread.
        double lo = iv_of(itm, itm.bid), hi = iv_of(itm, itm.ask);
        if (!std::isfinite(lo)) lo = 0;  // bid below intrinsic: any low vol is consistent
        if (std::abs(k - spot) < best) { best = std::abs(k - spot); atm_iv = iv_of(otm, otm.mid()); }
        if (!std::isfinite(otm_iv)) continue;
        ++n_pairs;
        const bool ok = otm_iv >= lo - 1e-9 && (!std::isfinite(hi) || otm_iv <= hi + 1e-9);
        consistent += ok;
        if (static_cast<int>(k) % 10 == 0)
            std::printf("   %7.0f %8.2f%% %8.2f%% %8.2f%%   [%5.2f%%, %5.2f%%] %s\n", k, ivc * 100, ivp * 100,
                        (ivc - ivp) * 100, lo * 100, hi * 100, ok ? "ok" : "OUTSIDE");
    }
    std::printf("   %d/%d strikes: out-of-the-money IV lies inside the in-the-money quote's IV bid-ask\n\n",
                consistent, n_pairs);

    // ---- 3. round trip: reprice every quote at its own implied vol ---------------------
    int inside = 0, total = 0;
    double max_err = 0;
    for (const auto& q : quotes) {
        const double iv = iv_of(q, q.mid());
        if (!std::isfinite(iv)) continue;
        const double err = price_of(q.type, q.strike, iv) - q.mid();
        max_err = std::max(max_err, std::abs(err));
        ++total;
        inside += std::abs(err) <= 0.5 * (q.ask - q.bid);
    }
    std::printf("3. Round trip: price -> IV -> price on %d quotes\n", total);
    std::printf("   max |error| = %.2e, %d/%d inside the bid-ask spread\n\n", max_err, inside, total);

    // ---- 4. flat-vol Black-Scholes: how wrong is a single volatility? ------------------
    int in_spread = 0, n = 0;
    double worst = 0, worst_k = 0;
    for (const auto& q : quotes) {
        const bool otm = (q.type == 'C') ? q.strike >= spot : q.strike < spot;
        if (!otm) continue;
        const double model = price_of(q.type, q.strike, atm_iv);
        ++n;
        if (model >= q.bid && model <= q.ask) ++in_spread;
        if (std::abs(model - q.mid()) > std::abs(worst)) { worst = model - q.mid(); worst_k = q.strike; }
    }
    std::printf("4. One flat volatility (ATM IV %.2f%%) on all %d out-of-the-money quotes\n",
                atm_iv * 100, n);
    std::printf("   %d/%d inside the bid-ask; worst miss %.2f at K = %.0f (the volatility smile)\n",
                in_spread, n, worst, worst_k);

    if (american) {
        // ---- 5. early-exercise premium on puts --------------------------------------
        std::printf("\n5. Early-exercise premium, American tree minus Black-Scholes, at ATM IV\n");
        for (double k : {spot * 0.9, spot, spot * 1.1}) {
            const double kk = std::round(k / 5) * 5;
            p.strike = kk; p.vol = atm_iv;
            const double am = binomial_price(OptionType::Put, Exercise::American, p, 1000);
            const double eu = bs_price(OptionType::Put, p);
            std::printf("   put K=%.0f  American %.3f  European %.3f  premium %.3f\n", kk, am, eu, am - eu);
        }
    }
    return 0;
}
