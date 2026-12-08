#include "dmu75_math.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace bo::experiment {

void validate_dmu75_sweep(const Dmu75Sweep& motion, const FixedTool& tool, const Point& point, SweepBudget budget) {
    if (motion.mode == Dmu75Mode::part_tool_vector) {
        throw std::invalid_argument("DMU75 tool-vector interpolation is unsupported");
    }
    if (motion.mode != Dmu75Mode::machine_linear && motion.mode != Dmu75Mode::part_axis_linear) {
        throw std::invalid_argument("invalid DMU75 interpolation mode");
    }
    const auto finite_bound = [](double value, double limit) {
        return std::isfinite(value) && std::abs(value) <= limit;
    };
    if (!finite_bound(motion.a0, 110) || !finite_bound(motion.a1, 110) ||
        !finite_bound(motion.c0, 1e6) || !finite_bound(motion.c1, 1e6) ||
        !std::isfinite(motion.stock_height) || motion.stock_height < 0 || motion.stock_height > 500 ||
        !finite_bound(motion.duration, 1e6) || motion.duration < 0 ||
        !finite_bound(motion.motion_seconds, 1e6) || motion.motion_seconds < 0 ||
        !std::isfinite(motion.begin) || !std::isfinite(motion.end) ||
        motion.begin < 0 || motion.end < motion.begin || motion.end > motion.duration ||
        !std::ranges::all_of(motion.tip0, [&](double x) { return finite_bound(x, 1e6); }) ||
        !std::ranges::all_of(motion.tip1, [&](double x) { return finite_bound(x, 1e6); })) {
        throw std::invalid_argument("invalid DMU75 angles, axes, stock height, or timed window");
    }
    if (motion.duration == 0 && (motion.tip0 != motion.tip1 || motion.a0 != motion.a1 || motion.c0 != motion.c1)) {
        throw std::invalid_argument("DMU75 moving window requires positive duration");
    }
    validate_fixed_sweep(FixedSweep{{}, {}, {0, 0, 1}}, tool, point, budget);
}

SweepClassification classify_dmu75_sweep(const Dmu75Sweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget) {
    validate_dmu75_sweep(motion, tool, point, budget);
    return detail::classify_dmu75_unchecked(motion, tool, point, budget);
}

} // namespace bo::experiment
