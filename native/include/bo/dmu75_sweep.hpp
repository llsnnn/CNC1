#pragma once

#include "bo/fixed_axis_sweep.hpp"

namespace bo::experiment {

enum class Dmu75Mode { machine_linear, part_axis_linear, part_tool_vector };

struct Dmu75Sweep {
    Point tip0{};
    Point tip1{};
    double a0 = 0;
    double a1 = 0;
    double c0 = 0;
    double c1 = 0;
    double stock_height = 0;
    double duration = 0;
    double motion_seconds = 0;
    // 窗口和返回的见证／未决范围均为原始 NC 段内的物理秒数。
    double begin = 0;
    double end = 0;
    Dmu75Mode mode = Dmu75Mode::machine_linear;
};

void validate_dmu75_sweep(const Dmu75Sweep& motion, const FixedTool& tool, const Point& point, SweepBudget budget = {});

[[nodiscard]] SweepClassification classify_dmu75_sweep(const Dmu75Sweep& motion, const FixedTool& tool,
    const Point& point, SweepBudget budget = {});

} // namespace bo::experiment
