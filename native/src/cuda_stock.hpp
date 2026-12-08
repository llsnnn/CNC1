#pragma once

#include "bo/stock.hpp"
#include "bo/fixed_axis_sweep.hpp"
#include "bo/dmu75_sweep.hpp"

namespace bo::detail {

struct Pose {
    std::array<double, 20> values;
    std::array<int, 3> lower;
    std::array<int, 3> upper;
};

struct CudaPrepared {
    Words records;
    std::uint64_t removed;
};

std::string cuda_device_name();

class CudaStock {
public:
    CudaStock(Grid grid, std::span<const Chunk> chunks, std::span<const std::uint32_t> base, bool timings, bool by_block);
    ~CudaStock();
    CudaStock(const CudaStock&) = delete;
    CudaStock& operator=(const CudaStock&) = delete;

    CudaPrepared prepare(std::span<const Pose> poses, TransactionTiming* timing);
    CudaPrepared prepare_fixed(const experiment::FixedSweep& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, TransactionTiming* timing);
    CudaPrepared prepare_dmu75(const experiment::Dmu75Sweep& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, TransactionTiming* timing);
    void commit(TransactionTiming* timing);
    void discard() noexcept;
    Words download() const;
    void restore(std::span<const std::uint32_t> current);
    std::uint32_t word(std::size_t index) const;

private:
    struct Device;
    std::unique_ptr<Device> device_;
};

} // namespace bo::detail
