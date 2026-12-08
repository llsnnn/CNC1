#include "fixed_axis_math.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace bo::experiment {
namespace {

bool finite_limit(double value) { return std::isfinite(value) && std::abs(value) <= 1e6; }

} // namespace

void validate_fixed_sweep(const FixedSweep& motion, const FixedTool& tool, const Point& point, SweepBudget budget) {
    if (!std::ranges::all_of(motion.tip0, finite_limit) || !std::ranges::all_of(motion.travel, finite_limit) ||
        !std::ranges::all_of(point, finite_limit) || !std::isfinite(motion.begin) || !std::isfinite(motion.end) ||
        motion.begin < 0 || motion.end > 1 || motion.end < motion.begin ||
        !std::ranges::all_of(motion.axis, [](double x) { return std::isfinite(x) && std::abs(x) <= 1; }) ||
        std::ranges::none_of(motion.axis, [](double x) { return std::abs(x) >= .5; })) {
        throw std::invalid_argument("invalid fixed-axis motion domain");
    }
    if (!finite_limit(tool.radius) || !finite_limit(tool.length) || tool.radius <= 0 || tool.length <= 0 ||
        !std::isfinite(budget.min_width) || budget.min_width < 0 || budget.min_width > 1 || budget.depth > detail::fixed_axis_max_depth || budget.nodes == 0) {
        throw std::invalid_argument("invalid cutter radius, length or subdivision budget");
    }
    switch (tool.shape) {
        case FixedShape::flat: break;
        case FixedShape::ball:
            if (tool.length < tool.radius) throw std::invalid_argument("ball crown exceeds active length");
            break;
        case FixedShape::bull:
            if (!finite_limit(tool.corner_radius) || tool.corner_radius < 0 || tool.corner_radius > std::min(tool.length, tool.radius)) {
                throw std::invalid_argument("invalid corner radius");
            }
            break;
        case FixedShape::taper_ball: {
            const auto h = tool.tangent_height, r = tool.tangent_radius, m = tool.taper;
            const auto height_delta = tool.radius - h;
            if (!finite_limit(h) || !finite_limit(r) || !finite_limit(m) || h <= 0 || h > std::min(tool.radius, tool.length) ||
                r <= 0 || m < 0 || m > 1 || std::abs(std::hypot(r, height_delta) - tool.radius) > 1e-8 ||
                std::abs(m * r - height_delta) > 1e-8 * std::max(1., tool.radius)) {
                throw std::invalid_argument("invalid taper-ball join");
            }
            break;
        }
        default: throw std::invalid_argument("unsupported fixed-axis cutter shape");
    }
}


SweepClassification classify_fixed_sweep(const FixedSweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget) {
    validate_fixed_sweep(motion, tool, point, budget);
    return detail::classify_fixed_unchecked(motion, tool, point, budget);
}

} // namespace bo::experiment
