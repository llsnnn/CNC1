#pragma once

#include <array>
#include <cstdint>
#include <string_view>
#include <utility>

namespace bo {

// 设备事件与宿主区间使用不同的时钟；字段互有包含，不能相加当墙钟。
struct TransactionTiming {
    double prepare_host_ms{}, decode_host_ms{}, cpu_calculate_host_ms{}, pair_host_ms{}, reserve_host_ms{};
    double h2d_submit_host_ms{}, d2h_submit_host_ms{}, sync_host_ms{}, sort_pack_host_ms{}, dirty_host_ms{}, commit_host_ms{};
    double h2d_device_ms{}, clear_device_ms{}, prepare_device_ms{}, compact_device_ms{}, apply_device_ms{}, d2h_device_ms{};
    std::uint64_t transaction_id{}, pair_count{}, candidate_chunk_count{}, pose_count{}, h2d_bytes{}, d2h_bytes{};
    std::uint64_t min_block_poses{}, max_block_poses{}, block_tasks{}, csr_bytes{};
    double csr_host_ms{};

    auto durations() const {
        return std::array<std::pair<std::string_view, double>, 18>{{
            {"prepareHostMs", prepare_host_ms}, {"decodeHostMs", decode_host_ms},
            {"cpuCalculateHostMs", cpu_calculate_host_ms}, {"pairHostMs", pair_host_ms},
            {"reserveHostMs", reserve_host_ms}, {"hostToDeviceSubmitHostMs", h2d_submit_host_ms},
            {"deviceToHostSubmitHostMs", d2h_submit_host_ms}, {"syncHostMs", sync_host_ms},
            {"sortPackHostMs", sort_pack_host_ms}, {"dirtyHostMs", dirty_host_ms}, {"commitHostMs", commit_host_ms},
            {"h2dDeviceMs", h2d_device_ms}, {"clearDeviceMs", clear_device_ms}, {"prepareDeviceMs", prepare_device_ms},
            {"compactDeviceMs", compact_device_ms}, {"applyDeviceMs", apply_device_ms}, {"d2hDeviceMs", d2h_device_ms},
            {"csrHostMs", csr_host_ms},
        }};
    }

    auto counts() const {
        return std::array<std::pair<std::string_view, std::uint64_t>, 10>{{
            {"transactionId", transaction_id}, {"pairCount", pair_count},
            {"candidateChunkCount", candidate_chunk_count}, {"poseCount", pose_count},
            {"h2dBytes", h2d_bytes}, {"d2hBytes", d2h_bytes},
            {"minBlockPoses", min_block_poses}, {"maxBlockPoses", max_block_poses},
            {"blockTasks", block_tasks}, {"csrBytes", csr_bytes},
        }};
    }
};

} // namespace bo
