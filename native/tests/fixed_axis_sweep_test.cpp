#include "../src/fixed_axis_math.hpp"

#include <cmath>
#include <iomanip>
#include <iostream>
#include <limits>
#include <numbers>
#include <stdexcept>
#include <string_view>
#include <vector>

namespace {

using namespace bo::experiment;
using bo::experiment::detail::FixedQuery;

void check(bool value, std::string_view message) {
    // Release 下也执行实验断言。
    if (!value) throw std::runtime_error(std::string(message));
}

char encode(PointClass value) {
    if (value == PointClass::removed) return 'R';
    if (value == PointClass::retained) return 'N';
    return 'U';
}

std::vector<SweepClassification> classify_batch(std::span<const FixedQuery> queries) {
    std::vector<SweepClassification> results(queries.size());
#ifdef BO_FIXED_AXIS_TEST_CUDA
    detail::classify_fixed_device(queries, results);
#else
    for (std::size_t i = 0; i < queries.size(); ++i) {
        const auto& q = queries[i];
        results[i] = classify_fixed_sweep(q.motion, q.tool, q.point, q.budget);
    }
#endif
    return results;
}

SweepClassification classify(const FixedSweep& sweep, const FixedTool& tool, const Point& point, SweepBudget budget = {}) {
    const FixedQuery query{sweep, tool, point, budget};
    return classify_batch(std::span(&query, 1)).front();
}

int stream_cases() {
    std::ios::sync_with_stdio(false);
    std::cout << std::setprecision(std::numeric_limits<double>::max_digits10);
    int shape;
    std::vector<FixedQuery> queries;
    while (std::cin >> shape) {
        FixedTool tool{static_cast<FixedShape>(shape), 0, 0};
        FixedSweep sweep{};
        Point point{};
        SweepBudget budget{};
        std::cin >> tool.length >> tool.radius >> tool.corner_radius >> tool.tangent_height >> tool.tangent_radius >> tool.taper;
        for (auto& value : sweep.tip0) std::cin >> value;
        for (auto& value : sweep.travel) std::cin >> value;
        for (auto& value : sweep.axis) std::cin >> value;
        for (auto& value : point) std::cin >> value;
        std::cin >> sweep.begin >> sweep.end >> budget.nodes;
        check(static_cast<bool>(std::cin), "truncated reference fixture");
        queries.push_back({sweep, tool, point, budget});
    }
    if (!std::cin.eof()) return 1;
    for (const auto& result : classify_batch(queries)) {
        std::cout << encode(result.classification) << ' ' << static_cast<int>(result.uncertainty) << ' '
                  << result.parameter[0] << ' ' << result.parameter[1] << ' ' << result.interval_nodes << '\n';
    }
    return 0;
}

int stream_slots() {
    // 与项目独立精度测试相同的初始网格、刀具和整段直槽，无时间采样。
    constexpr double angle = 20 * std::numbers::pi / 180;
    const std::array tools{FixedTool{FixedShape::flat, 5, 2}, FixedTool{FixedShape::ball, 5, 2},
        FixedTool{FixedShape::bull, 5, 2, 1},
        FixedTool{FixedShape::taper_ball, 5, 2, 0, 2 * (1 - std::sin(angle)), 2 * std::cos(angle), std::tan(angle)}};
    const FixedSweep sweep{{-5, 0, -3}, {10, 0, 0}, {0, 0, 1}};
    for (const auto& tool : tools) for (int divisions : {1, 2, 4}) {
        std::cout << static_cast<int>(tool.shape) << ' ' << divisions << ' ';
        std::vector<FixedQuery> queries;
        queries.reserve(6 * 12 * 20 * divisions * divisions * divisions);
        for (int z = 0; z < 6 * divisions; ++z) for (int y = 0; y < 12 * divisions; ++y) {
            for (int x = 0; x < 20 * divisions; ++x) {
                const Point point{-10 + (x + .5) / divisions, -6 + (y + .5) / divisions, -6 + (z + .5) / divisions};
                queries.push_back({sweep, tool, point, {}});
            }
        }
        for (const auto& result : classify_batch(queries)) std::cout << encode(result.classification);
        std::cout << '\n';
    }
    return 0;
}

void smoke() {
    const FixedTool flat{FixedShape::flat, 5, 2};
    const FixedSweep through{{-9, 0, 0}, {18, 0, 0}, {0, 0, 1}};
    check(classify(through, flat, {0, 0, 2}).classification == PointClass::removed, "interior motion missed");
    check(classify(through, flat, {0, 3, 2}).classification == PointClass::retained, "radial exterior intersected");
    const auto fixed = classify(FixedSweep{{}, {}, {0, 0, 1}}, flat, {1, 0, 5});
    check(fixed.classification == PointClass::removed, "closed upper end cap lost exact interior witness");
    const FixedSweep quarter{{-9, 0, 0}, {18, 0, 0}, {0, 0, 1}, 0, .25};
    check(classify(quarter, flat, {0, 0, 2}).classification == PointClass::retained, "outside subwindow falsely included");

    const FixedTool bull{FixedShape::bull, 4, 2, 1};
    const auto bounded = classify(FixedSweep{{-9, 0, 0}, {18, 0, .4}, {0, 0, 1}},
        bull, {-1.5, 1.7, .8}, {1, 4, 0});
    check(bounded.classification == PointClass::uncertain && bounded.uncertainty == Uncertainty::budget &&
          bounded.interval_nodes == 1 && bounded.parameter[0] <= bounded.parameter[1], "node budget uncertainty was lost");
    try {
        static_cast<void>(classify(FixedSweep{{}, {}, {}}, flat, {}));
    } catch (const std::invalid_argument&) {
        return;
    }
    throw std::runtime_error("zero axis accepted");
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 2 && std::string_view(argv[1]) == "--cases") return stream_cases();
        if (argc == 2 && std::string_view(argv[1]) == "--slots") return stream_slots();
        if (argc != 1) return 2;
        smoke();
#ifdef BO_FIXED_AXIS_TEST_CUDA
        std::cout << "Fixed-axis CUDA smoke passed\n";
#else
        std::cout << "Fixed-axis CPU smoke passed\n";
#endif
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
