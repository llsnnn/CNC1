#pragma once

#include "bo/dmu75_sweep.hpp"
#include "fixed_axis_math.hpp"

#if defined(__CUDACC__)
#define BO_DMU_HD __host__ __device__
#else
#define BO_DMU_HD
#endif

namespace bo::experiment::detail {

struct Dmu75Relative { Interval x, y, z; };
struct Dmu75Trig { Interval s, c; };

BO_DMU_HD inline Interval dmu75_scale_rad(Interval degrees) {
    // 这两个相邻方向的 binary64 值包围真实 pi/180。
    constexpr double rad_per_degree = 0x1.1df46a2529d39p-6;
    return mul(degrees, {down(rad_per_degree), up(rad_per_degree)});
}

BO_DMU_HD inline Interval dmu75_div_positive(Interval a, double b) {
    return {div_endpoint(a.lo, b, false), div_endpoint(a.hi, b, true)};
}

BO_DMU_HD inline Dmu75Trig dmu75_trig_point(double degrees) {
    // 整数象限约简只改变表示；保留 C 轴未折叠的插补路径。
    const int quarter = static_cast<int>(degrees / 90 + (degrees < 0 ? -.5 : .5));
    const auto rad = dmu75_scale_rad(sub(exact(degrees), exact(90. * quarter)));
    if (rad.lo < -.8 || rad.hi > .8) return {{-1, 1}, {-1, 1}};
    Dmu75Trig v{exact(0), exact(1)};
    if (rad.lo != 0 || rad.hi != 0) {
        const auto x2 = square(rad);
        Interval s = exact(1), c = exact(1);
        for (int k = 9; k >= 1; --k) {
            s = sub(exact(1), dmu75_div_positive(mul(x2, s), (2 * k) * (2 * k + 1)));
        }
        for (int k = 10; k >= 1; --k) {
            c = sub(exact(1), dmu75_div_positive(mul(x2, c), (2 * k) * (2 * k - 1)));
        }
        // |x| <= 0.8，19/20 阶 Taylor 的余项分别不超过 0.8^20/20! 和 0.8^21/21!。
        constexpr Interval remainder{-1e-20, 1e-20};
        v = {add(mul(rad, s), remainder), add(c, remainder)};
    }
    switch ((quarter % 4 + 4) % 4) {
    case 1: return {v.c, negative(v.s)};
    case 2: return {negative(v.s), negative(v.c)};
    case 3: return {negative(v.c), v.s};
    default: return v;
    }
}

BO_DMU_HD inline Dmu75Trig dmu75_trig(Interval degrees) {
    const auto center = mid(degrees);
    const auto radius = upper(sub(exact(center), exact(degrees.lo)).hi,
        sub(exact(degrees.hi), exact(center)).hi);
    const auto radians = dmu75_scale_rad(exact(radius)).hi;
    if (radians >= 2) return {{-1, 1}, {-1, 1}};
    const auto v = dmu75_trig_point(center);
    const Interval variation{-radians, radians}, unit{-1, 1};
    // sin、cos 对弧度的 Lipschitz 常数为 1，包络覆盖整个时间段。
    return {intersect(add(v.s, variation), unit), intersect(add(v.c, variation), unit)};
}

BO_DMU_HD inline Interval dmu75_fraction(const Dmu75Sweep& m, Interval time) {
    const auto duration = m.motion_seconds > 0 && m.motion_seconds < m.duration ? m.motion_seconds : m.duration;
    if (duration == 0) return exact(0);
    const auto divide_time = [&](double t, bool high) {
        if (t <= 0) return 0.;
        if (t >= duration) return 1.;
        return clamp(div_endpoint(t, duration, high), 0., 1.);
    };
    return {divide_time(time.lo, false), divide_time(time.hi, true)};
}

BO_DMU_HD inline Interval dmu75_lerp(double from, double to, Interval f) {
    if (f.lo == 1) return exact(to);
    if (f.hi == 0) return exact(from);
    return intersect(add(exact(from), mul(sub(exact(to), exact(from)), f)),
        {lower(from, to), upper(from, to)});
}

BO_DMU_HD inline Dmu75Relative dmu75_relative(const Dmu75Sweep& m, const Point& q, Interval time) {
    const auto f = dmu75_fraction(m, time);
    const auto a = dmu75_trig(dmu75_lerp(m.a0, m.a1, f));
    const auto c = dmu75_trig(dmu75_lerp(m.c0, m.c1, f));
    const auto tx = dmu75_lerp(m.tip0[0], m.tip1[0], f);
    const auto ty = dmu75_lerp(m.tip0[1], m.tip1[1], f);
    const auto tz = dmu75_lerp(m.tip0[2], m.tip1[2], f);

    // 台盘 C 为 Rz；其支点沿 Z，故不影响平移。转台 A 为 Rx，其 X 支点同理。
    // TCP 刀尖和材料点同受仿射变换，两个转台的平移项相减为零。
    const bool tcp = m.mode == Dmu75Mode::part_axis_linear;
    const auto x = tcp ? sub(exact(q[0]), tx) : exact(q[0]);
    const auto y = tcp ? sub(exact(q[1]), ty) : exact(q[1]);
    const auto z = tcp ? sub(exact(q[2]), tz) : exact(q[2]);
    const auto yc = add(mul(c.s, x), mul(c.c, y));
    const auto xc = sub(mul(c.c, x), mul(c.s, y));
    if (tcp) {
        return {xc, sub(mul(a.c, yc), mul(a.s, z)), add(mul(a.s, yc), mul(a.c, z))};
    }
    const auto az = sub(exact(70), exact(m.stock_height));
    const auto dy = sub(yc, exact(70)), dz = sub(z, az);
    return {sub(xc, tx),
        sub(add(exact(70), sub(mul(a.c, dy), mul(a.s, dz))), ty),
        sub(add(az, add(mul(a.s, dy), mul(a.c, dz))), tz)};
}

enum class Dmu75BoxClass { out, in, unresolved };

BO_DMU_HD inline Dmu75BoxClass dmu75_profile(Dmu75Relative q, const FixedTool& tool) {
    const auto z = q.z;
    if (z.hi < 0 || z.lo > tool.length) return Dmu75BoxClass::out;
    const auto rho2 = add(square(q.x), square(q.y));
    const auto radius2 = square(exact(tool.radius));
    auto result = Dmu75BoxClass::out;
    const auto check = [&](double low, double high, Interval distance2, Interval r2) {
        if (distance2.lo > r2.hi) return;
        if (z.lo >= low && z.hi <= high && distance2.hi <= r2.lo) {
            result = Dmu75BoxClass::in;
        } else if (result != Dmu75BoxClass::in) {
            result = Dmu75BoxClass::unresolved;
        }
    };
    if (tool.shape == FixedShape::flat) {
        check(0, tool.length, rho2, radius2);
        return result;
    }
    const auto split = tool.shape == FixedShape::bull ? tool.corner_radius
        : tool.shape == FixedShape::ball ? tool.radius : tool.tangent_height;
    const auto crown = intersect(z, {0, split});
    if (!crown.empty()) {
        if (tool.shape == FixedShape::bull) {
            const auto rc = exact(tool.corner_radius);
            const auto delta = sub(square(rc), square(sub(crown, rc)));
            const auto radial = add(sub(exact(tool.radius), rc), sqrt_bounds({upper(0, delta.lo), upper(0, delta.hi)}));
            check(0, split, rho2, square(radial));
        } else {
            check(0, split, add(rho2, square(sub(crown, exact(tool.radius)))), radius2);
        }
    }
    const auto body = intersect(z, {split, tool.length});
    if (result != Dmu75BoxClass::in && !body.empty()) {
        const auto limit = tool.shape == FixedShape::taper_ball
            ? square(add(exact(tool.tangent_radius), mul(exact(tool.taper), sub(body, exact(split)))))
            : radius2;
        check(split, tool.length, rho2, limit);
    }
    return result;
}

BO_DMU_HD inline SweepClassification classify_dmu75_unchecked(const Dmu75Sweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget) {
    const auto classify = [&](Interval time) { return dmu75_profile(dmu75_relative(motion, point, time), tool); };
    struct Node { Interval time; unsigned depth; };
    Node pending[fixed_axis_max_depth + 1];
    pending[0] = {{motion.begin, motion.end}, 0};
    unsigned count = 1;
    Interval uncertain{1, 0};
    auto reason = Uncertainty::boundary;
    std::size_t visits = 0;
    const auto merge = [&](Interval t) {
        if (uncertain.empty()) uncertain = t;
        else uncertain = {lower(uncertain.lo, t.lo), upper(uncertain.hi, t.hi)};
    };
    const bool stationary = motion.a0 == motion.a1 && motion.c0 == motion.c1 &&
        motion.tip0[0] == motion.tip1[0] && motion.tip0[1] == motion.tip1[1] && motion.tip0[2] == motion.tip1[2];
    while (count && visits < budget.nodes) {
        const auto node = pending[--count];
        ++visits;
        const auto result = classify(node.time);
        if (result == Dmu75BoxClass::out) continue;
        const auto center = mid(node.time);
        if (result == Dmu75BoxClass::in) return removed(center, visits);
        // 单姿态只作命中见证；不以抽样结果排除整个区间。
        if (node.time.lo < center && center < node.time.hi && classify(exact(center)) == Dmu75BoxClass::in) {
            return removed(center, visits);
        }
        if (node.depth == 0) {
            const auto first = node.time.lo, last = node.time.hi;
            if (first < last && classify(exact(first)) == Dmu75BoxClass::in) return removed(first, visits);
            if (first < last && classify(exact(last)) == Dmu75BoxClass::in) return removed(last, visits);
        }
        const auto f = dmu75_fraction(motion, node.time);
        if (stationary || f.lo == f.hi || node.time.hi - node.time.lo <= budget.min_width ||
            !(node.time.lo < center && center < node.time.hi)) {
            merge(node.time);
            continue;
        }
        if (node.depth >= budget.depth) {
            reason = Uncertainty::budget;
            merge(node.time);
            continue;
        }
        pending[count++] = {{center, node.time.hi}, node.depth + 1};
        pending[count++] = {{node.time.lo, center}, node.depth + 1};
    }
    if (count) reason = Uncertainty::budget;
    for (unsigned i = 0; i < count; ++i) merge(pending[i].time);
    return uncertain.empty() ? retained(visits) : unresolved(uncertain, reason, visits);
}

} // namespace bo::experiment::detail

#undef BO_DMU_HD
