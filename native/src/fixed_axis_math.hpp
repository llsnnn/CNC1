#pragma once

#include "bo/fixed_axis_sweep.hpp"

#include <cmath>
#include <limits>
#include <span>

#if defined(__CUDACC__)
#define BO_FIXED_HD __host__ __device__
#else
#define BO_FIXED_HD
#endif

namespace bo::experiment::detail {

// 独立点查询夹具复用实际设备谓词，不读写驻留材料。
struct FixedQuery {
    FixedSweep motion;
    FixedTool tool;
    Point point;
    SweepBudget budget;
};
void classify_fixed_device(std::span<const FixedQuery> queries, std::span<SweepClassification> results);

inline constexpr unsigned fixed_axis_max_depth = 64;
BO_FIXED_HD inline double lower(double a, double b) { return a <= b ? a : b; }
BO_FIXED_HD inline double upper(double a, double b) { return a >= b ? a : b; }
BO_FIXED_HD inline double lower4(double a, double b, double c, double d) { return lower(lower(a, b), lower(c, d)); }
BO_FIXED_HD inline double upper4(double a, double b, double c, double d) { return upper(upper(a, b), upper(c, d)); }
BO_FIXED_HD inline double clamp(double x, double lo, double hi) { return lower(upper(x, lo), hi); }

constexpr double infinity = std::numeric_limits<double>::infinity();
static_assert(std::numeric_limits<double>::is_iec559);

struct Interval {
    double lo;
    double hi;
    BO_FIXED_HD bool empty() const { return lo > hi; }
};

BO_FIXED_HD inline Interval exact(double value) { return {value, value}; }
BO_FIXED_HD inline double down(double value) { return ::nextafter(value, -infinity); }
BO_FIXED_HD inline double up(double value) { return ::nextafter(value, infinity); }
BO_FIXED_HD inline double enclose(double value, bool high) { return high ? up(value) : down(value); }
BO_FIXED_HD inline double add_endpoint(double a, double b, bool upper) {
    if (a == 0) return b;
    if (b == 0) return a;
    if (a == -b) return 0;
    return enclose(a + b, upper);
}
BO_FIXED_HD inline double mul_endpoint(double a, double b, bool upper) {
    if (a == 0 || b == 0) return 0;
    if (::fabs(a) == 1) return a == 1 ? b : -b;
    if (::fabs(b) == 1) return b == 1 ? a : -a;
    return enclose(a * b, upper);
}
BO_FIXED_HD inline double div_endpoint(double a, double b, bool upper) {
    if (a == 0) return 0;
    if (::fabs(b) == 1) return b == 1 ? a : -a;
    return enclose(a / b, upper);
}

BO_FIXED_HD inline Interval add(Interval a, Interval b) { return {add_endpoint(a.lo, b.lo, false), add_endpoint(a.hi, b.hi, true)}; }
BO_FIXED_HD inline Interval negative(Interval a) { return {-a.hi, -a.lo}; }
BO_FIXED_HD inline Interval sub(Interval a, Interval b) { return add(a, negative(b)); }
BO_FIXED_HD inline Interval mul(Interval a, Interval b) {
    return {lower4(mul_endpoint(a.lo, b.lo, false), mul_endpoint(a.lo, b.hi, false),
                      mul_endpoint(a.hi, b.lo, false), mul_endpoint(a.hi, b.hi, false)),
            upper4(mul_endpoint(a.lo, b.lo, true), mul_endpoint(a.lo, b.hi, true),
                      mul_endpoint(a.hi, b.lo, true), mul_endpoint(a.hi, b.hi, true))};
}
BO_FIXED_HD inline Interval div(Interval a, Interval b) {
    return {lower4(div_endpoint(a.lo, b.lo, false), div_endpoint(a.lo, b.hi, false),
                      div_endpoint(a.hi, b.lo, false), div_endpoint(a.hi, b.hi, false)),
            upper4(div_endpoint(a.lo, b.lo, true), div_endpoint(a.lo, b.hi, true),
                      div_endpoint(a.hi, b.lo, true), div_endpoint(a.hi, b.hi, true))};
}
BO_FIXED_HD inline Interval square(Interval a) {
    const auto near = a.lo <= 0 && a.hi >= 0 ? 0. : lower(::fabs(a.lo), ::fabs(a.hi));
    const auto far = upper(::fabs(a.lo), ::fabs(a.hi));
    return {upper(0., mul_endpoint(near, near, false)), mul_endpoint(far, far, true)};
}
BO_FIXED_HD inline Interval intersect(Interval a, Interval b) { return {upper(a.lo, b.lo), lower(a.hi, b.hi)}; }
BO_FIXED_HD inline Interval sqrt_bounds(Interval a) {
    return {a.lo == 0 || a.lo == 1 ? a.lo : down(::sqrt(a.lo)),
            a.hi == 0 || a.hi == 1 ? a.hi : up(::sqrt(a.hi))};
}

struct Affine {
    Interval at_zero;
    Interval slope;
    BO_FIXED_HD Interval on(Interval time) const { return add(at_zero, mul(slope, time)); }
};

struct Quadratic {
    Interval a;
    Interval b;
    Interval c;
    BO_FIXED_HD Interval on(Interval time) const { return add(add(mul(a, square(time)), mul(b, time)), c); }
};

BO_FIXED_HD inline Quadratic squared(Affine f) {
    return {square(f.slope), add(mul(f.at_zero, f.slope), mul(f.at_zero, f.slope)), square(f.at_zero)};
}
BO_FIXED_HD inline Quadratic sum(Quadratic a, Quadratic b) { return {add(a.a, b.a), add(a.b, b.b), add(a.c, b.c)}; }
BO_FIXED_HD inline Quadratic diff(Quadratic a, Quadratic b) { return {sub(a.a, b.a), sub(a.b, b.b), sub(a.c, b.c)}; }
BO_FIXED_HD inline double mid(Interval a) { return (a.lo + a.hi) / 2; }

BO_FIXED_HD inline double min_lower(Quadratic q, Interval time) {
    // t 非负，系数下界逐项形成不大于真实函数的二次式。
    const Quadratic lower_polynomial{exact(q.a.lo), exact(q.b.lo), exact(q.c.lo)};
    if (q.a.lo <= 0) return lower(lower_polynomial.on(exact(time.lo)).lo, lower_polynomial.on(exact(time.hi)).lo);
    const auto numerator = negative(lower_polynomial.b);
    const auto denominator = add(lower_polynomial.a, lower_polynomial.a);
    // 先比较驻点与端点，避免非常小的正分母产生无穷大的除法结果。
    if (numerator.hi <= mul(denominator, exact(time.lo)).lo) return lower_polynomial.on(exact(time.lo)).lo;
    if (numerator.lo >= mul(denominator, exact(time.hi)).hi) return lower_polynomial.on(exact(time.hi)).lo;
    if (denominator.lo <= 0) return lower_polynomial.on(time).lo;
    const auto root = div(numerator, denominator);
    return lower_polynomial.on({clamp(root.lo, time.lo, time.hi), clamp(root.hi, time.lo, time.hi)}).lo;
}

struct Domains {
    Interval possible;
    Interval guaranteed;
};

BO_FIXED_HD inline Domains axial_domains(Affine axial, Interval time, Interval limits) {
    constexpr Interval empty{1, 0};
    const auto values = axial.on(time);
    if (intersect(values, limits).empty()) return {empty, empty};
    if (values.lo >= limits.lo && values.hi <= limits.hi) return {time, time};
    if (axial.slope.lo <= 0 && axial.slope.hi >= 0) return {time, empty};

    const auto start = axial.slope.lo > 0 ? limits.lo : limits.hi;
    const auto end = axial.slope.lo > 0 ? limits.hi : limits.lo;
    // 截断根分子至可到达范围，避免远离窗口或极小速度导致溢出。
    const auto clip = [&](double boundary, bool early) {
        const auto numerator = sub(exact(boundary), axial.at_zero);
        const auto slope = axial.slope;
        const auto at_lo = mul(slope, exact(time.lo));
        const auto at_hi = mul(slope, exact(time.hi));
        if (slope.lo > 0 ? numerator.hi < at_lo.lo : numerator.lo > at_lo.hi) return exact(early ? time.lo : -infinity);
        if (slope.lo > 0 ? numerator.lo > at_hi.hi : numerator.hi < at_hi.lo) return exact(early ? infinity : time.hi);
        return div(numerator, slope);
    };
    const auto left = clip(start, true);
    const auto right = clip(end, false);
    return {intersect(time, {left.lo, right.hi}), intersect(time, {left.hi, right.lo})};
}

BO_FIXED_HD inline SweepClassification retained(std::size_t visits = 0) {
    return {PointClass::retained, Uncertainty::none, {}, visits};
}
BO_FIXED_HD inline SweepClassification removed(double witness, std::size_t visits = 0) {
    return {PointClass::removed, Uncertainty::none, {witness, witness}, visits};
}
BO_FIXED_HD inline SweepClassification unresolved(Interval time, Uncertainty reason, std::size_t visits = 0) {
    return {PointClass::uncertain, reason, {time.lo, time.hi}, visits};
}

struct Witness { bool found; double time; };

template<typename Eval>
BO_FIXED_HD inline Witness find_witness(Domains time, double stationary, Eval predicate) {
    if (!time.guaranteed.empty()) {
        const auto low = time.guaranteed.lo, high = time.guaranteed.hi;
        const double candidates[]{clamp(stationary, low, high), mid({low, high}), low, high};
        for (const double t : candidates) {
            if (predicate(exact(t))) return {true, t};
        }
    }
    return {false, 0};
}

BO_FIXED_HD inline SweepClassification solve_quadratic(Quadratic q, Domains time) {
    if (time.possible.empty() || min_lower(q, time.possible) > 0) return retained();
    const auto a = mid(q.a), b = mid(q.b);
    const auto stationary = a > 0 && ::fabs(b) < 2 * a ? -b / (2 * a) : mid(time.possible);
    if (const auto witness = find_witness(time, stationary, [&](Interval t) { return q.on(t).hi <= 0; }); witness.found) {
        return removed(witness.time);
    }
    return unresolved(time.possible, Uncertainty::boundary);
}

BO_FIXED_HD inline SweepClassification solve_bull(Affine axial, Quadratic radial, Interval window, FixedTool tool, SweepBudget budget) {
    const auto corner = exact(tool.corner_radius);
    const auto shoulder = sub(exact(tool.radius), corner);
    const auto radius_at = [&](Interval height) {
        const auto radicand = sub(square(corner), square(sub(height, corner)));
        return square(add(shoulder, sqrt_bounds({upper(0., radicand.lo), upper(0., radicand.hi)})));
    };
    struct Node { Interval time; unsigned depth; };
    // 深度优先遍历的在途右支至多等于深度，另加一个当前节点。
    Node pending[fixed_axis_max_depth + 1];
    pending[0] = {window, 0};
    unsigned count = 1;
    Interval unproved{1, 0};
    const auto merge = [&](Interval time) {
        if (unproved.empty()) unproved = time;
        else unproved = {lower(unproved.lo, time.lo), upper(unproved.hi, time.hi)};
    };
    const Interval heights{0, tool.corner_radius};
    auto reason = Uncertainty::boundary;
    std::size_t visits = 0;
    while (count && visits < budget.nodes) {
        const auto node = pending[--count];
        ++visits;
        const auto domains = axial_domains(axial, node.time, heights);
        const auto time = domains.possible;
        if (time.empty()) continue;
        const auto h = intersect(axial.on(time), heights);
        if (h.empty() || min_lower(radial, time) > radius_at(h).hi) continue;
        if (const auto witness = find_witness(domains, mid(time), [&](Interval t) {
                const auto height = intersect(axial.on(t), heights);
                return !height.empty() && radial.on(t).hi <= radius_at(height).lo;
            }); witness.found) return removed(witness.time, visits);
        const auto center = mid(time);
        const bool constant = axial.slope.lo == 0 && axial.slope.hi == 0 && radial.a.lo == 0 && radial.a.hi == 0 &&
            radial.b.lo == 0 && radial.b.hi == 0;
        if (constant || node.depth >= budget.depth || time.hi - time.lo <= budget.min_width || center <= time.lo || center >= time.hi) {
            if (node.depth >= budget.depth) reason = Uncertainty::budget;
            merge(time);
            continue;
        }
        pending[count++] = {{center, time.hi}, node.depth + 1};
        pending[count++] = {{time.lo, center}, node.depth + 1};
    }
    if (count) reason = Uncertainty::budget;
    for (unsigned i = 0; i < count; ++i) merge(pending[i].time);
    return unproved.empty() ? retained(visits) : unresolved(unproved, reason, visits);
}

BO_FIXED_HD inline SweepClassification classify_fixed_unchecked(const FixedSweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget) {
    Interval axis[3];
    Interval norm2 = exact(0);
    for (const auto component : motion.axis) norm2 = add(norm2, square(exact(component)));
    const auto norm = sqrt_bounds(norm2);
    Affine axial{exact(0), exact(0)};
    Affine offset[3];
    for (std::size_t i = 0; i < 3; ++i) {
        axis[i] = div(exact(motion.axis[i]), norm);
        offset[i] = {sub(exact(point[i]), exact(motion.tip0[i])), exact(-motion.travel[i])};
        axial.at_zero = add(axial.at_zero, mul(axis[i], offset[i].at_zero));
        axial.slope = add(axial.slope, mul(axis[i], offset[i].slope));
    }
    Quadratic radial{};
    for (std::size_t i = 0; i < 3; ++i) {
        radial = sum(radial, squared({sub(offset[i].at_zero, mul(axial.at_zero, axis[i])),
                                     sub(offset[i].slope, mul(axial.slope, axis[i]))}));
    }

    const Interval time{motion.begin, motion.end};
    const auto solve = [&](double low, double high, Affine radius) {
        return solve_quadratic(diff(radial, squared(radius)), axial_domains(axial, time, {low, high}));
    };
    const auto constant = Affine{exact(tool.radius), exact(0)};
    if (tool.shape == FixedShape::flat) return solve(0, tool.length, constant);
    SweepClassification cap;
    SweepClassification body;
    if (tool.shape == FixedShape::bull) {
        cap = tool.corner_radius > 0 ? solve_bull(axial, radial, time, tool, budget) : retained();
        if (cap.classification == PointClass::removed) return cap;
        body = solve(tool.corner_radius, tool.length, constant);
    } else {
        const auto join = tool.shape == FixedShape::ball ? tool.radius : tool.tangent_height;
        const auto sphere = sum(radial, squared({sub(axial.at_zero, exact(tool.radius)), axial.slope}));
        cap = solve_quadratic(diff(sphere, squared(constant)), axial_domains(axial, time, {0, join}));
        if (cap.classification == PointClass::removed) return cap;
        auto radius = constant;
        if (tool.shape == FixedShape::taper_ball) {
            const auto taper = exact(tool.taper);
            radius = {add(exact(tool.tangent_radius), mul(taper, sub(axial.at_zero, exact(join)))), mul(taper, axial.slope)};
        }
        body = solve(join, tool.length, radius);
    }
    const auto visits = cap.interval_nodes + body.interval_nodes;
    if (body.classification == PointClass::removed) return removed(body.parameter[0], visits);
    if (cap.classification == PointClass::retained) { body.interval_nodes = visits; return body; }
    if (body.classification == PointClass::retained) { cap.interval_nodes = visits; return cap; }
    return unresolved({lower(cap.parameter[0], body.parameter[0]), upper(cap.parameter[1], body.parameter[1])},
        cap.uncertainty == Uncertainty::budget ? cap.uncertainty : body.uncertainty, visits);
}


} // namespace bo::experiment::detail

#undef BO_FIXED_HD
