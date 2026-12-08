#pragma once

#include "bo/dmu75_sweep.hpp"
#include "bo/fixed_axis_sweep.hpp"
#include "bo/stock_timing.hpp"

#include <array>
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <vector>

namespace bo {

struct Grid {
    std::array<std::uint32_t, 3> size;
    std::uint32_t side;
    std::array<double, 3> origin;
    double step;
    bool operator==(const Grid&) const = default;
};

using Words = std::vector<std::uint32_t>;
using Chunk = std::array<std::uint32_t, 3>;

struct Delta {
    std::uint64_t version;
    std::uint64_t removed;
    std::shared_ptr<const Words> records;
    std::shared_ptr<const std::vector<Chunk>> dirty;
    // 空指针表示未启用诊断；已提交或幂等读取得到同一份记录。
    std::shared_ptr<const TransactionTiming> timing;
};

struct Snapshot {
    Grid grid;
    std::string base_signature;
    std::uint64_t version;
    std::uint64_t remaining;
    Words removed;
};

Grid read_pose_grid(std::span<const char> packet);
Words read_words(std::span<const char> packet);
std::vector<char> write_words(std::span<const std::uint32_t> words);
enum class Backend { cpu, cuda, cuda_block };
std::string cuda_device_name();

class Stock {
public:
    // 位图由现有毛坯体素化生成。坐标及每块 x 最快的占用位序与旧协议一致。
    Stock(Grid grid, std::span<const std::uint32_t> initial, Backend backend = Backend::cpu, bool timings = false);
    ~Stock();
    Stock(const Stock&) = delete;
    Stock& operator=(const Stock&) = delete;

    std::uint64_t version() const;
    std::uint64_t remaining() const;
    std::string base_signature() const;
    bool solid_at(std::array<int, 3> index, std::uint64_t expected_version) const;
    std::uint64_t prepare(std::span<const char> packet, std::uint64_t expected_version);
    // 独立于姿态包的连续中心判定；有未决占用中心时拒绝整笔事务。
    std::uint64_t prepare_fixed(const experiment::FixedSweep& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, std::uint64_t expected_version);
    std::uint64_t prepare_dmu75(const experiment::Dmu75Sweep& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, std::uint64_t expected_version);
    Delta commit(std::uint64_t transaction, std::uint64_t expected_version);
    bool discard(std::uint64_t transaction);
    Snapshot snapshot() const;
    void restore(const Snapshot& snapshot, std::uint64_t expected_version);

private:
    struct State;
    std::unique_ptr<State> state_;
};

} // namespace bo
