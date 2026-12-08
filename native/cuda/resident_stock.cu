#include "../src/cuda_stock.hpp"
#include "../src/dmu75_math.hpp"
#include "../src/fixed_axis_math.hpp"
#include "../src/host_timing.hpp"

#include <cuda_runtime.h>
#include <cub/block/block_reduce.cuh>
#include <nvtx3/nvToolsExt.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <stdexcept>
#include <type_traits>
#include <unordered_map>
#include <utility>

// 沿用 CuPy 路径的刀具包络谓词，两条路径都以 FP64 且禁用 FMA 编译。
#include "../../voxel_sweep.cu"

namespace bo::detail {
namespace {

constexpr int threads = 128;
constexpr int lanes = 32;
// 每个 CTA 的四个 warp 各写一个字，长列表不再把后续字串在同一 CTA。
constexpr int tile_words = threads / lanes;
constexpr unsigned full_warp = 0xffffffffU;

void cuda_check(cudaError_t status, const char* operation) {
    if (status != cudaSuccess) {
        throw std::runtime_error(std::string(operation) + ": " + cudaGetErrorName(status) + " " + cudaGetErrorString(status));
    }
}

int select_device() {
    int count = 0;
    cuda_check(cudaGetDeviceCount(&count), "cudaGetDeviceCount");
    if (count == 0) throw std::runtime_error("No CUDA device is visible");
    cuda_check(cudaSetDevice(0), "cudaSetDevice");
    return 0;
}

class Stream {
public:
    Stream() { cuda_check(cudaStreamCreateWithFlags(&value, cudaStreamNonBlocking), "cudaStreamCreateWithFlags"); }
    ~Stream() { cudaStreamDestroy(value); }
    Stream(const Stream&) = delete;
    Stream& operator=(const Stream&) = delete;
    cudaStream_t value{};
};

class Event {
public:
    explicit Event(unsigned flags = cudaEventDisableTiming) {
        cuda_check(cudaEventCreateWithFlags(&value, flags), "cudaEventCreateWithFlags");
    }
    ~Event() { cudaEventDestroy(value); }
    Event(const Event&) = delete;
    Event& operator=(const Event&) = delete;
    cudaEvent_t value{};
};

class DeviceTiming {
public:
    enum Marker { begin, uploaded, cleared, prepared, compacted, read };

    void mark(Marker marker, cudaStream_t stream) const {
        cuda_check(cudaEventRecord(events_[marker].value, stream), "cudaEventRecord (timing)");
    }

    double ms(Marker start, Marker end) const {
        float duration = 0;
        cuda_check(cudaEventElapsedTime(&duration, events_[start].value, events_[end].value), "cudaEventElapsedTime");
        return duration;
    }

private:
    // 常规 stock 不分配这些计时事件，继续使用原有完成事件。
    const Event events_[6]{Event(cudaEventDefault), Event(cudaEventDefault), Event(cudaEventDefault),
        Event(cudaEventDefault), Event(cudaEventDefault), Event(cudaEventDefault)};
};

class NvtxRange {
public:
    NvtxRange(const char* label, const TransactionTiming* timing) : enabled_(timing != nullptr) {
        if (!enabled_) return;
        nvtxEventAttributes_t attributes{};
        attributes.version = NVTX_VERSION;
        attributes.size = NVTX_EVENT_ATTRIB_STRUCT_SIZE;
        attributes.messageType = NVTX_MESSAGE_TYPE_ASCII;
        attributes.message.ascii = label;
        attributes.payloadType = NVTX_PAYLOAD_TYPE_UNSIGNED_INT64;
        attributes.payload.ullValue = timing->transaction_id;
        nvtxRangePushEx(&attributes);
    }
    ~NvtxRange() { if (enabled_) nvtxRangePop(); }
    NvtxRange(const NvtxRange&) = delete;
    NvtxRange& operator=(const NvtxRange&) = delete;

private:
    bool enabled_;
};

template <typename T>
class DeviceBuffer {
public:
    DeviceBuffer() = default;
    ~DeviceBuffer() { if (pointer_) cudaFree(pointer_); }
    DeviceBuffer(const DeviceBuffer&) = delete;
    DeviceBuffer& operator=(const DeviceBuffer&) = delete;

    void reserve(std::size_t count) {
        if (count <= capacity_) return;
        if (count > std::numeric_limits<std::size_t>::max() / sizeof(T)) throw std::length_error("CUDA buffer size overflow");
        DeviceBuffer replacement;
        cuda_check(cudaMalloc(&replacement.pointer_, count * sizeof(T)), "cudaMalloc");
        replacement.capacity_ = count;
        swap(replacement);
    }

    void swap(DeviceBuffer& other) noexcept {
        std::swap(pointer_, other.pointer_);
        std::swap(capacity_, other.capacity_);
    }

    T* get() const { return pointer_; }

private:
    T* pointer_ = nullptr;
    std::size_t capacity_ = 0;
};

struct KernelPose {
    double values[20];
    int lower[3];
    int upper[3];
};

struct Pair {
    unsigned pose;
    unsigned candidate;
};

struct Counters {
    unsigned rows;
    unsigned unresolved;
    unsigned long long removed;
};

struct KernelGrid {
    double ox;
    double oy;
    double oz;
    double step;
    int side;
    int words;
};

template <typename T>
void upload(T* destination, std::span<const T> source, cudaStream_t stream) {
    if (!source.empty()) {
        cuda_check(cudaMemcpyAsync(destination, source.data(), source.size_bytes(), cudaMemcpyHostToDevice, stream), "CUDA host to device");
    }
}

template <typename T>
void readback(std::span<T> destination, const T* source, cudaStream_t stream) {
    if (!destination.empty()) {
        cuda_check(cudaMemcpyAsync(destination.data(), source, destination.size_bytes(), cudaMemcpyDeviceToHost, stream), "CUDA device to host");
    }
}

__global__ void prepare_masks(KernelGrid grid, const KernelPose* poses, const Pair* pairs, const unsigned* candidates,
    const uint3* chunks, const unsigned* current, unsigned* staged) {
    const auto pair = pairs[blockIdx.x];
    const auto resident_id = candidates[pair.candidate];
    const auto& pose = poses[pair.pose];
    const auto chunk = chunks[resident_id];
    const int bx = static_cast<int>(chunk.x) * grid.side;
    const int by = static_cast<int>(chunk.y) * grid.side;
    const int bz = static_cast<int>(chunk.z) * grid.side;
    const int lower_z = max(pose.lower[2] - bz, 0);
    const int upper_z = min(pose.upper[2] - bz, grid.side - 1);
    const int lower_y_word = max(pose.lower[1] - by, 0) * grid.side / lanes;
    const int upper_y_word = min(pose.upper[1] - by, grid.side - 1) * grid.side / lanes;
    const int row_words = upper_y_word - lower_y_word + 1;
    const int plane_words = grid.side * grid.side / lanes;
    const int work_words = (upper_z - lower_z + 1) * row_words;
    const auto* occupancy = current + static_cast<std::size_t>(resident_id) * grid.words;
    auto* output = staged + static_cast<std::size_t>(pair.candidate) * grid.words;
    const int lane = threadIdx.x % lanes;

    // 一个 warp 对应一个真实占用字，跳过空字并按当前占用约束求差。
    for (int work = threadIdx.x / lanes; work < work_words; work += threads / lanes) {
        const int word = (lower_z + work / row_words) * plane_words + lower_y_word + work % row_words;
        const unsigned bits = __shfl_sync(full_warp, lane == 0 ? occupancy[word] : 0U, 0);
        if (!bits) continue;
        const int cell = word * lanes + lane;
        const int x = bx + cell % grid.side;
        const int y = by + cell / grid.side % grid.side;
        const int z = bz + cell / (grid.side * grid.side);
        bool cut = false;
        if ((bits & (1U << lane)) && x >= pose.lower[0] && x <= pose.upper[0] && y >= pose.lower[1] && y <= pose.upper[1]) {
            const double dx = grid.ox + (x + .5) * grid.step - pose.values[0];
            const double dy = grid.oy + (y + .5) * grid.step - pose.values[1];
            const double dz = grid.oz + (z + .5) * grid.step - pose.values[2];
            cut = contains(pose.values, dx, dy, dz);
        }
        const unsigned votes = __ballot_sync(full_warp, cut);
        if (lane == 0 && votes) atomicOr(output + word, votes);
    }
}

template <int Side>
__global__ void prepare_masks_by_block(KernelGrid grid, const KernelPose* poses, const unsigned* offsets,
    const unsigned* pose_ids, const unsigned* candidates, const uint3* chunks, const unsigned* current, unsigned* staged) {
    constexpr int words = Side * Side * Side / lanes;
    constexpr int plane_words = Side * Side / lanes;
    constexpr int tiles = (words + tile_words - 1) / tile_words;
    const auto slot = blockIdx.x / tiles;
    const int tile = blockIdx.x % tiles;
    const auto resident_id = candidates[slot];
    const auto chunk = chunks[resident_id];
    const auto* occupancy = current + static_cast<std::size_t>(resident_id) * grid.words;
    auto* output = staged + static_cast<std::size_t>(slot) * grid.words;
    const int lane = threadIdx.x % lanes;
    const unsigned lane_bit = 1U << lane;
    const int end_word = min((tile + 1) * tile_words, words);
    const unsigned begin = offsets[slot], end = offsets[slot + 1];
    for (int word = tile * tile_words + threadIdx.x / lanes; word < end_word; word += threads / lanes) {
        const unsigned original = __shfl_sync(full_warp, lane == 0 ? occupancy[word] : 0U, 0);
        if (!original) {
            if (lane == 0) output[word] = 0;
            continue;
        }
        const int cell = word * lanes + lane;
        const int by = static_cast<int>(chunk.y) * Side;
        const int x = static_cast<int>(chunk.x) * Side + cell % Side;
        const int y = by + cell / Side % Side;
        const int z = static_cast<int>(chunk.z) * Side + word / plane_words;
        const int word_y0 = by + (word % plane_words) * (lanes / Side);
        const int word_y1 = word_y0 + lanes / Side - 1;
        const double cx = grid.ox + (x + .5) * grid.step;
        const double cy = grid.oy + (y + .5) * grid.step;
        const double cz = grid.oz + (z + .5) * grid.step;
        // 同批只求集合并：各 lane 命中即退出，收敛后每字投票一次。
        bool cut = false;
        if (original & lane_bit) {
            for (unsigned i = begin; i < end; ++i) {
                const auto& pose = poses[pose_ids[i]];
                if (z < pose.lower[2] || z > pose.upper[2] || word_y1 < pose.lower[1] || word_y0 > pose.upper[1]) continue;
                if (x >= pose.lower[0] && x <= pose.upper[0] && y >= pose.lower[1] && y <= pose.upper[1] &&
                    contains(pose.values, cx - pose.values[0], cy - pose.values[1], cz - pose.values[2])) {
                    cut = true;
                    break;
                }
            }
        }
        const unsigned votes = __ballot_sync(full_warp, cut);
        if (lane == 0) output[word] = votes;
    }
}

template <typename Motion>
__global__ void prepare_continuous_masks(KernelGrid grid, Motion motion, experiment::FixedTool tool,
    experiment::SweepBudget budget, const unsigned* candidates, const uint3* chunks, const unsigned* current,
    unsigned* staged, Counters* counters) {
    const int tiles = (grid.words + tile_words - 1) / tile_words;
    const auto slot = blockIdx.x / tiles;
    const int word = (blockIdx.x % tiles) * tile_words + threadIdx.x / lanes;
    if (word >= grid.words) return;

    const auto id = candidates[slot];
    const int lane = threadIdx.x % lanes;
    const auto index = static_cast<std::size_t>(id) * grid.words + word;
    const unsigned bits = __shfl_sync(full_warp, lane == 0 ? current[index] : 0U, 0);
    auto classification = experiment::PointClass::retained;
    if (bits & (1U << lane)) {
        const auto chunk = chunks[id];
        const int cell = word * lanes + lane;
        const int x = static_cast<int>(chunk.x) * grid.side + cell % grid.side;
        const int y = static_cast<int>(chunk.y) * grid.side + cell / grid.side % grid.side;
        const int z = static_cast<int>(chunk.z) * grid.side + cell / (grid.side * grid.side);
        const experiment::Point center{grid.ox + (x + .5) * grid.step, grid.oy + (y + .5) * grid.step,
            grid.oz + (z + .5) * grid.step};
        if constexpr (std::is_same_v<Motion, experiment::FixedSweep>) {
            classification = experiment::detail::classify_fixed_unchecked(motion, tool, center, budget).classification;
        } else {
            classification = experiment::detail::classify_dmu75_unchecked(motion, tool, center, budget).classification;
        }
    }
    const auto removed = __ballot_sync(full_warp, classification == experiment::PointClass::removed);
    const auto unresolved = __any_sync(full_warp, classification == experiment::PointClass::uncertain);
    if (lane == 0) {
        staged[static_cast<std::size_t>(slot) * grid.words + word] = removed;
        if (unresolved) atomicExch(&counters->unresolved, 1U);
    }
}

__global__ void compact_masks(int words, const unsigned* candidates, const unsigned* staged,
    unsigned* compacted, Counters* counters) {
    const auto* mask = staged + static_cast<std::size_t>(blockIdx.x) * words;
    using Reduce = cub::BlockReduce<unsigned, threads>;
    __shared__ typename Reduce::TempStorage storage;
    __shared__ unsigned result_row;
    unsigned local = 0;
    for (int word = threadIdx.x; word < words; word += threads) local += __popc(mask[word]);
    const auto removed = Reduce(storage).Sum(local);
    if (threadIdx.x == 0) {
        result_row = removed ? atomicAdd(&counters->rows, 1U) : full_warp;
        if (removed) atomicAdd(&counters->removed, static_cast<unsigned long long>(removed));
    }
    __syncthreads();
    if (result_row == full_warp) return;
    auto* row = compacted + static_cast<std::size_t>(result_row) * (words + 1);
    if (threadIdx.x == 0) row[0] = candidates[blockIdx.x];
    for (int word = threadIdx.x; word < words; word += threads) row[word + 1] = mask[word];
}

__global__ void apply_masks(int words, const unsigned* candidates, const unsigned* staged, unsigned* current) {
    auto* occupancy = current + static_cast<std::size_t>(candidates[blockIdx.x]) * words;
    const auto* mask = staged + static_cast<std::size_t>(blockIdx.x) * words;
    for (int word = threadIdx.x; word < words; word += threads) {
        if (mask[word]) occupancy[word] &= ~mask[word];
    }
}

} // namespace

struct CudaStock::Device {
    int index;
    Grid grid;
    int words;
    std::size_t total_words;
    Chunk grid_chunks;
    std::vector<Chunk> directory;
    std::unordered_map<std::uint64_t, unsigned> resident;
    Stream stream;
    Event done;
    std::unique_ptr<DeviceTiming> timing_events;
    DeviceBuffer<uint3> device_chunks;
    DeviceBuffer<unsigned> current;
    DeviceBuffer<KernelPose> poses;
    DeviceBuffer<Pair> pairs;
    DeviceBuffer<unsigned> csr_offsets;
    DeviceBuffer<unsigned> csr_pose_ids;
    DeviceBuffer<unsigned> candidates;
    DeviceBuffer<unsigned> staged;
    DeviceBuffer<unsigned> compacted;
    DeviceBuffer<Counters> counters;
    unsigned pending_chunks = 0;
    bool pending = false;
    bool poisoned = false;
    bool by_block;

    explicit Device(Grid grid, std::span<const Chunk> chunks, std::span<const unsigned> base, bool timings, bool by_block)
        : index(select_device()), grid(grid), words(grid.side * grid.side * grid.side / lanes), total_words(base.size()),
          grid_chunks{(grid.size[0] + grid.side - 1) / grid.side, (grid.size[1] + grid.side - 1) / grid.side,
              (grid.size[2] + grid.side - 1) / grid.side}, directory(chunks.begin(), chunks.end()),
          timing_events(timings ? std::make_unique<DeviceTiming>() : nullptr), by_block(by_block) {
        if (base.size() != chunks.size() * words || chunks.size() >= full_warp) throw std::invalid_argument("Invalid CUDA stock layout");
        resident.reserve(chunks.size());
        std::vector<uint3> device_directory;
        device_directory.reserve(chunks.size());
        for (const auto& chunk : chunks) {
            resident.emplace(key(chunk), static_cast<unsigned>(device_directory.size()));
            device_directory.push_back(make_uint3(chunk[0], chunk[1], chunk[2]));
        }
        device_chunks.reserve(chunks.size());
        current.reserve(base.size());
        counters.reserve(1);
        try {
            upload(device_chunks.get(), std::span<const uint3>(device_directory), stream.value);
            upload(current.get(), base, stream.value);
            wait();
        } catch (...) {
            drain();
            throw;
        }
    }

    ~Device() {
        // 请求可以来自不同宿主线程，资源销毁前恢复归属设备并等待在途事件。
        cudaSetDevice(index);
        cudaStreamSynchronize(stream.value);
    }

    std::uint64_t key(const Chunk& block) const {
        return (std::uint64_t{block[2]} * grid_chunks[1] + block[1]) * grid_chunks[0] + block[0];
    }

    void activate() const {
        if (poisoned) throw std::runtime_error("CUDA stock is unavailable after a failed device operation");
        cuda_check(cudaSetDevice(index), "cudaSetDevice");
    }

    void wait(TransactionTiming* timing = nullptr) {
        HostSpan sync(timing ? &timing->sync_host_ms : nullptr);
        cuda_check(cudaEventRecord(done.value, stream.value), "cudaEventRecord");
        cuda_check(cudaEventSynchronize(done.value), "cudaEventSynchronize");
    }

    void drain() noexcept { if (cudaStreamSynchronize(stream.value) != cudaSuccess) poisoned = true; }
    CudaPrepared read_prepared(const Counters& counts, std::size_t candidate_count, TransactionTiming* timing);
    template <typename Motion>
    CudaPrepared prepare_continuous(const Motion& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, std::span<const unsigned> candidates, TransactionTiming* timing);
};

std::string cuda_device_name() {
    cudaDeviceProp properties{};
    cuda_check(cudaGetDeviceProperties(&properties, select_device()), "cudaGetDeviceProperties");
    return properties.name;
}

CudaStock::CudaStock(Grid grid, std::span<const Chunk> chunks, std::span<const std::uint32_t> base, bool timings, bool by_block)
    : device_(std::make_unique<Device>(grid, chunks, base, timings, by_block)) {}

CudaStock::~CudaStock() = default;

CudaPrepared CudaStock::prepare(std::span<const Pose> poses, TransactionTiming* timing) {
    NvtxRange range("BO CUDA prepare", timing);
    auto& device = *device_;
    const auto* events = device.timing_events.get();
    device.activate();
    if (device.pending) throw std::logic_error("CUDA transaction already pending");
    HostSpan pairing(timing ? &timing->pair_host_ms : nullptr);
    const int side = static_cast<int>(device.grid.side);
    std::vector<KernelPose> kernel_poses;
    std::vector<Pair> pairs;
    std::vector<unsigned> candidates;
    std::unordered_map<unsigned, unsigned> slots;
    kernel_poses.reserve(poses.size());

    // CPU 目录只做块候选分配。各姿态针对同一批切前占用生成位掩码。
    for (const auto& pose : poses) {
        const auto pose_index = static_cast<unsigned>(kernel_poses.size());
        KernelPose kernel_pose{};
        std::ranges::copy(pose.values, kernel_pose.values);
        std::ranges::copy(pose.lower, kernel_pose.lower);
        std::ranges::copy(pose.upper, kernel_pose.upper);
        kernel_poses.push_back(kernel_pose);
        for (int z = pose.lower[2] / side; z <= pose.upper[2] / side; ++z) {
            for (int y = pose.lower[1] / side; y <= pose.upper[1] / side; ++y) {
                for (int x = pose.lower[0] / side; x <= pose.upper[0] / side; ++x) {
                    const auto chunk = device.resident.find(device.key({static_cast<unsigned>(x), static_cast<unsigned>(y), static_cast<unsigned>(z)}));
                    if (chunk == device.resident.end()) continue;
                    const auto [slot, inserted] = slots.try_emplace(chunk->second, static_cast<unsigned>(candidates.size()));
                    if (inserted) candidates.push_back(chunk->second);
                    pairs.push_back({pose_index, slot->second});
                }
            }
        }
    }

    pairing.finish();
    if (timing) {
        timing->pair_count = pairs.size();
        timing->candidate_chunk_count = candidates.size();
    }
    if (pairs.empty()) {
        device.pending = true;
        return {{}, 0};
    }
    if (pairs.size() > std::numeric_limits<int>::max()) throw std::length_error("CUDA pair launch exceeds grid size");
    std::vector<unsigned> csr_offsets, csr_pose_ids;
    std::size_t block_tasks = 0;
    if (device.by_block) {
        HostSpan csr_span(timing ? &timing->csr_host_ms : nullptr);
        // 候选槽是密集编号，计数、前缀和与稳定填充直接生成 CSR。
        csr_offsets.resize(candidates.size() + 1);
        for (const auto& pair : pairs) ++csr_offsets[pair.candidate + 1];
        std::partial_sum(csr_offsets.begin(), csr_offsets.end(), csr_offsets.begin());
        auto next = csr_offsets;
        csr_pose_ids.resize(pairs.size());
        for (const auto& pair : pairs) csr_pose_ids[next[pair.candidate]++] = pair.pose;
        block_tasks = candidates.size() * ((device.words + tile_words - 1) / tile_words);
        if (block_tasks > std::numeric_limits<int>::max()) throw std::length_error("CUDA tile launch exceeds grid size");
        if (timing) {
            auto lo = std::numeric_limits<unsigned>::max();
            unsigned hi = 0;
            for (std::size_t i = 1; i < csr_offsets.size(); ++i) {
                const auto length = csr_offsets[i] - csr_offsets[i - 1];
                lo = std::min(lo, length);
                hi = std::max(hi, length);
            }
            timing->min_block_poses = lo;
            timing->max_block_poses = hi;
            timing->block_tasks = block_tasks;
            timing->csr_bytes = (csr_offsets.size() + csr_pose_ids.size()) * sizeof(unsigned);
        }
    }
    const auto word_count = candidates.size() * device.words;
    const auto stride = static_cast<std::size_t>(device.words) + 1;
    const auto stream = device.stream.value;
    HostSpan reserve(timing ? &timing->reserve_host_ms : nullptr);
    device.poses.reserve(kernel_poses.size());
    if (device.by_block) {
        device.csr_offsets.reserve(csr_offsets.size());
        device.csr_pose_ids.reserve(csr_pose_ids.size());
    } else {
        device.pairs.reserve(pairs.size());
    }
    device.candidates.reserve(candidates.size());
    device.staged.reserve(word_count);
    device.compacted.reserve(candidates.size() * stride);
    reserve.finish();
    Counters counters{};
    try {
        if (events) events->mark(DeviceTiming::begin, stream);
        HostSpan upload_span(timing ? &timing->h2d_submit_host_ms : nullptr);
        upload(device.poses.get(), std::span<const KernelPose>(kernel_poses), stream);
        if (device.by_block) {
            upload(device.csr_offsets.get(), std::span<const unsigned>(csr_offsets), stream);
            upload(device.csr_pose_ids.get(), std::span<const unsigned>(csr_pose_ids), stream);
        } else {
            upload(device.pairs.get(), std::span<const Pair>(pairs), stream);
        }
        upload(device.candidates.get(), std::span<const unsigned>(candidates), stream);
        upload_span.finish();
        if (events) events->mark(DeviceTiming::uploaded, stream);
        if (!device.by_block) cuda_check(cudaMemsetAsync(device.staged.get(), 0, word_count * sizeof(unsigned), stream), "Clear staged masks");
        cuda_check(cudaMemsetAsync(device.counters.get(), 0, sizeof(Counters), stream), "Clear staged counters");
        if (events) events->mark(DeviceTiming::cleared, stream);
        const auto& grid = device.grid;
        const KernelGrid geometry{grid.origin[0], grid.origin[1], grid.origin[2], grid.step, side, device.words};
        if (device.by_block) {
            const auto launch = [&]<int Side>() {
                prepare_masks_by_block<Side><<<static_cast<unsigned>(block_tasks), threads, 0, stream>>>(geometry,
                    device.poses.get(), device.csr_offsets.get(), device.csr_pose_ids.get(), device.candidates.get(),
                    device.device_chunks.get(), device.current.get(), device.staged.get());
            };
            switch (side) {
            case 8: launch.template operator()<8>(); break;
            case 16: launch.template operator()<16>(); break;
            case 32: launch.template operator()<32>(); break;
            default: throw std::logic_error("Unsupported CUDA block side");
            }
        } else {
            prepare_masks<<<static_cast<unsigned>(pairs.size()), threads, 0, stream>>>(geometry, device.poses.get(),
                device.pairs.get(), device.candidates.get(), device.device_chunks.get(), device.current.get(), device.staged.get());
        }
        cuda_check(cudaGetLastError(), "Prepare material masks");
        if (events) events->mark(DeviceTiming::prepared, stream);
        compact_masks<<<static_cast<unsigned>(candidates.size()), threads, 0, stream>>>(device.words,
            device.candidates.get(), device.staged.get(), device.compacted.get(), device.counters.get());
        cuda_check(cudaGetLastError(), "compact_masks launch");
        if (events) events->mark(DeviceTiming::compacted, stream);
        HostSpan readback_span(timing ? &timing->d2h_submit_host_ms : nullptr);
        readback(std::span(&counters, 1), device.counters.get(), stream);
        readback_span.finish();
        if (events) events->mark(DeviceTiming::read, stream);
        device.wait(timing);
        if (timing) {
            timing->h2d_bytes = kernel_poses.size() * sizeof(KernelPose) + candidates.size() * sizeof(unsigned)
                + (device.by_block ? timing->csr_bytes : pairs.size() * sizeof(Pair));
            timing->d2h_bytes = sizeof(counters);
            timing->h2d_device_ms = events->ms(DeviceTiming::begin, DeviceTiming::uploaded);
            timing->clear_device_ms = events->ms(DeviceTiming::uploaded, DeviceTiming::cleared);
            timing->prepare_device_ms = events->ms(DeviceTiming::cleared, DeviceTiming::prepared);
            timing->compact_device_ms = events->ms(DeviceTiming::prepared, DeviceTiming::compacted);
            timing->d2h_device_ms = events->ms(DeviceTiming::compacted, DeviceTiming::read);
        }
    } catch (...) {
        device.drain();
        throw;
    }

    return device.read_prepared(counters, candidates.size(), timing);
}

CudaPrepared CudaStock::prepare_fixed(const experiment::FixedSweep& motion, const experiment::FixedTool& tool,
    experiment::SweepBudget budget, TransactionTiming* timing) {
    NvtxRange range("BO CUDA fixed prepare", timing);
    auto& device = *device_;
    device.activate();
    if (device.pending) throw std::logic_error("CUDA transaction already pending");

    HostSpan pairing(timing ? &timing->pair_host_ms : nullptr);
    // 刀尖线段的外包盒加上轴向长度与最大截面半径；不依赖采样姿态。
    constexpr auto infinity = std::numeric_limits<double>::infinity();
    const auto down = [](double x) { return std::nextafter(x, -infinity); };
    const auto up = [](double x) { return std::nextafter(x, infinity); };
    double radius = tool.radius;
    if (tool.shape == experiment::FixedShape::taper_ball) {
        radius = std::max(radius, up(tool.tangent_radius + up(tool.taper * up(tool.length - tool.tangent_height))));
    }
    const auto reach = up(tool.length + radius);
    experiment::Point lo{}, hi{};
    for (std::size_t dim = 0; dim < 3; ++dim) {
        const auto velocity = motion.travel[dim];
        const auto a = (velocity < 0 ? motion.end : motion.begin) * velocity;
        const auto b = (velocity < 0 ? motion.begin : motion.end) * velocity;
        lo[dim] = down(down(motion.tip0[dim] + down(a)) - reach);
        hi[dim] = up(up(motion.tip0[dim] + up(b)) + reach);
    }
    const auto& grid = device.grid;
    std::vector<unsigned> candidate_ids;
    for (std::size_t id = 0; id < device.directory.size(); ++id) {
        const auto& chunk = device.directory[id];
        bool overlaps = true;
        for (std::size_t dim = 0; dim < 3; ++dim) {
            const auto first = chunk[dim] * grid.side;
            const auto last = std::min(grid.size[dim], first + grid.side) - 1;
            const auto axis_lo = down(grid.origin[dim] + down((first + .5) * grid.step));
            const auto axis_hi = up(grid.origin[dim] + up((last + .5) * grid.step));
            overlaps = overlaps && axis_lo <= hi[dim] && axis_hi >= lo[dim];
        }
        if (overlaps) candidate_ids.push_back(static_cast<unsigned>(id));
    }
    pairing.finish();
    return device.prepare_continuous(motion, tool, budget, candidate_ids, timing);
}

CudaPrepared CudaStock::prepare_dmu75(const experiment::Dmu75Sweep& motion, const experiment::FixedTool& tool,
    experiment::SweepBudget budget, TransactionTiming* timing) {
    NvtxRange range("BO CUDA DMU75 prepare", timing);
    auto& device = *device_;
    device.activate();
    if (device.pending) throw std::logic_error("CUDA transaction already pending");
    HostSpan pairing(timing ? &timing->pair_host_ms : nullptr);
    // 保守原型遍历整个驻留目录；旋转时不能用端点盒排除块。
    std::vector<unsigned> candidate_ids(device.directory.size());
    std::iota(candidate_ids.begin(), candidate_ids.end(), 0U);
    pairing.finish();
    return device.prepare_continuous(motion, tool, budget, candidate_ids, timing);
}

template <typename Motion>
CudaPrepared CudaStock::Device::prepare_continuous(const Motion& motion, const experiment::FixedTool& tool,
    experiment::SweepBudget budget, std::span<const unsigned> candidate_ids, TransactionTiming* timing) {
    auto& device = *this;
    const auto* events = timing_events.get();
    if (timing) timing->candidate_chunk_count = candidate_ids.size();
    if (candidate_ids.empty()) {
        device.pending = true;
        return {{}, 0};
    }
    const auto tiles = (device.words + tile_words - 1) / tile_words;
    const auto jobs = candidate_ids.size() * tiles;
    if (jobs > std::numeric_limits<int>::max()) throw std::length_error("CUDA fixed sweep exceeds grid size");
    HostSpan reserve(timing ? &timing->reserve_host_ms : nullptr);
    device.candidates.reserve(candidate_ids.size());
    device.staged.reserve(candidate_ids.size() * device.words);
    device.compacted.reserve(candidate_ids.size() * (device.words + 1));
    reserve.finish();

    const auto stream = device.stream.value;
    Counters counts{};
    try {
        if (events) events->mark(DeviceTiming::begin, stream);
        HostSpan upload_span(timing ? &timing->h2d_submit_host_ms : nullptr);
        upload(device.candidates.get(), candidate_ids, stream);
        upload_span.finish();
        if (events) events->mark(DeviceTiming::uploaded, stream);
        cuda_check(cudaMemsetAsync(device.counters.get(), 0, sizeof(Counters), stream), "Clear fixed sweep counters");
        if (events) events->mark(DeviceTiming::cleared, stream);
        const KernelGrid geometry{grid.origin[0], grid.origin[1], grid.origin[2], grid.step,
            static_cast<int>(grid.side), device.words};
        prepare_continuous_masks<<<static_cast<unsigned>(jobs), threads, 0, stream>>>(geometry, motion, tool, budget,
            device.candidates.get(), device.device_chunks.get(), device.current.get(), device.staged.get(), device.counters.get());
        cuda_check(cudaGetLastError(), "prepare_continuous_masks launch");
        if (events) events->mark(DeviceTiming::prepared, stream);
        compact_masks<<<static_cast<unsigned>(candidate_ids.size()), threads, 0, stream>>>(device.words,
            device.candidates.get(), device.staged.get(), device.compacted.get(), device.counters.get());
        cuda_check(cudaGetLastError(), "compact fixed masks launch");
        if (events) events->mark(DeviceTiming::compacted, stream);
        HostSpan readback_span(timing ? &timing->d2h_submit_host_ms : nullptr);
        readback(std::span(&counts, 1), device.counters.get(), stream);
        readback_span.finish();
        if (events) events->mark(DeviceTiming::read, stream);
        device.wait(timing);
        if (timing) {
            timing->block_tasks = jobs;
            timing->h2d_bytes = candidate_ids.size() * sizeof(unsigned);
            timing->d2h_bytes = sizeof(Counters);
            timing->h2d_device_ms = events->ms(DeviceTiming::begin, DeviceTiming::uploaded);
            timing->clear_device_ms = events->ms(DeviceTiming::uploaded, DeviceTiming::cleared);
            timing->prepare_device_ms = events->ms(DeviceTiming::cleared, DeviceTiming::prepared);
            timing->compact_device_ms = events->ms(DeviceTiming::prepared, DeviceTiming::compacted);
            timing->d2h_device_ms = events->ms(DeviceTiming::compacted, DeviceTiming::read);
        }
    } catch (...) {
        device.drain();
        throw;
    }
    // 当前占用只受 commit 核修改；未决时不注册可提交事务。
    if (counts.unresolved) throw std::domain_error("continuous sweep has unresolved occupied centers");
    return device.read_prepared(counts, candidate_ids.size(), timing);
}

CudaPrepared CudaStock::Device::read_prepared(const Counters& counts, std::size_t candidate_count, TransactionTiming* timing) {
    const auto stride = static_cast<std::size_t>(words) + 1;
    const auto stream = this->stream.value;
    const auto* events = timing_events.get();
    if (counts.rows > candidate_count) throw std::runtime_error("CUDA compacted row count is invalid");
    Words result(static_cast<std::size_t>(counts.rows) * stride);
    if (!result.empty()) {
        try {
            if (events) events->mark(DeviceTiming::begin, stream);
            HostSpan readback_span(timing ? &timing->d2h_submit_host_ms : nullptr);
            readback(std::span(result), compacted.get(), stream);
            readback_span.finish();
            if (events) events->mark(DeviceTiming::read, stream);
            wait(timing);
            if (timing) {
                timing->d2h_bytes += result.size() * sizeof(Words::value_type);
                timing->d2h_device_ms += events->ms(DeviceTiming::begin, DeviceTiming::read);
            }
        } catch (...) {
            drain();
            throw;
        }
    }

    // GPU 压缩顺序由调度决定，宿主转为基准目录顺序再交付差量字节。
    HostSpan pack(timing ? &timing->sort_pack_host_ms : nullptr);
    std::vector<std::size_t> rows(counts.rows);
    std::iota(rows.begin(), rows.end(), std::size_t{0});
    std::ranges::sort(rows, {}, [&](std::size_t row) { return result[row * stride]; });
    Words records;
    records.reserve(static_cast<std::size_t>(counts.rows) * (words + 3));
    for (const auto row : rows) {
        const auto offset = row * stride;
        const auto& chunk = directory.at(result[offset]);
        records.insert(records.end(), chunk.begin(), chunk.end());
        const auto mask = std::span(result).subspan(offset + 1, words);
        records.insert(records.end(), mask.begin(), mask.end());
    }
    pending_chunks = counts.rows == 0 ? 0 : static_cast<unsigned>(candidate_count);
    pending = true;
    return {std::move(records), counts.removed};
}

void CudaStock::commit(TransactionTiming* timing) {
    NvtxRange range("BO CUDA commit", timing);
    auto& device = *device_;
    const auto* events = device.timing_events.get();
    device.activate();
    if (!device.pending) throw std::logic_error("CUDA transaction is absent");
    if (device.pending_chunks) {
        try {
            if (events) events->mark(DeviceTiming::begin, device.stream.value);
            apply_masks<<<device.pending_chunks, threads, 0, device.stream.value>>>(device.words,
                device.candidates.get(), device.staged.get(), device.current.get());
            cuda_check(cudaGetLastError(), "apply_masks launch");
            if (events) events->mark(DeviceTiming::read, device.stream.value);
            device.wait(timing);
            if (timing) timing->apply_device_ms = events->ms(DeviceTiming::begin, DeviceTiming::read);
        } catch (...) {
            // 一旦提交核函数可能部分执行，实例随事件失败作废，调用方须用最后确认的材料重新创建。
            device.poisoned = true;
            device.drain();
            throw;
        }
    }
    discard();
}

void CudaStock::discard() noexcept {
    // prepare 返回前已经等待事件，取消只丢弃暂存掩码与元数据。
    device_->pending_chunks = 0;
    device_->pending = false;
}

Words CudaStock::download() const {
    auto& device = *device_;
    device.activate();
    Words result(device.total_words);
    try {
        readback(std::span(result), device.current.get(), device.stream.value);
        device.wait();
    } catch (...) {
        device.drain();
        throw;
    }
    return result;
}

void CudaStock::restore(std::span<const std::uint32_t> current) {
    auto& device = *device_;
    device.activate();
    if (current.size() != device.total_words) throw std::invalid_argument("CUDA restore size differs from resident stock");
    DeviceBuffer<unsigned> replacement;
    replacement.reserve(current.size());
    try {
        upload(replacement.get(), current, device.stream.value);
        device.wait();
    } catch (...) {
        device.drain();
        throw;
    }
    device.current.swap(replacement);
    discard();
}

std::uint32_t CudaStock::word(std::size_t index) const {
    auto& device = *device_;
    device.activate();
    if (index >= device.total_words) throw std::out_of_range("CUDA stock word index");
    std::uint32_t result = 0;
    try {
        readback(std::span(&result, 1), device.current.get() + index, device.stream.value);
        device.wait();
    } catch (...) {
        device.drain();
        throw;
    }
    return result;
}

} // namespace bo::detail
