#pragma once

#include <array>
#include <cstddef>

namespace bo::experiment {

using Point = std::array<double, 3>;

enum class FixedShape { flat, ball, bull, taper_ball };

struct FixedTool {
    FixedShape shape;
    double length;
    double radius;
    double corner_radius = 0;
    double tangent_height = 0;
    double tangent_radius = 0;
    double taper = 0;
};

struct FixedSweep {
    Point tip0;
    Point travel;
    Point axis;
    // 分片只修改原始参数区间，不重插值端点。
    double begin = 0;
    double end = 1;
};

struct SweepBudget {
    std::size_t nodes = 4096;
    unsigned depth = 48;
    double min_width = 1e-12;
};

enum class PointClass { removed, retained, uncertain };
enum class Uncertainty { none, boundary, budget };

struct SweepClassification {
    PointClass classification;
    Uncertainty uncertainty;
    // 对未决给出剩余可能命中的参数区间外包；对去除给出同一见证参数。
    std::array<double, 2> parameter;
    std::size_t interval_nodes;
};

// 固定刀轴直线的体素中心分类实验。非法输入抛出 std::invalid_argument。
void validate_fixed_sweep(const FixedSweep& motion, const FixedTool& tool, const Point& point, SweepBudget budget = {});
[[nodiscard]] SweepClassification classify_fixed_sweep(const FixedSweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget = {});

} // namespace bo::experiment
