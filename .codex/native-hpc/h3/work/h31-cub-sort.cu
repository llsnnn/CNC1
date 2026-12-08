#include <cub/device/device_radix_sort.cuh>
#include <cub/version.cuh>
#include <cuda_runtime.h>

#include <algorithm>
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace {
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;
using U = unsigned;
struct Pair { U pose, slot; };
struct Grid { std::array<U, 3> size; U side; std::array<double, 3> origin; double step; };
struct Batch { std::vector<Pair> pairs; U slots; int bits; std::size_t scratch = 0; };
static_assert(std::endian::native == std::endian::little && sizeof(U) == 4 && sizeof(Grid) == 48 && sizeof(Pair) == 8);

void checked(cudaError_t e) {
    if (e != cudaSuccess) throw std::runtime_error(std::string(cudaGetErrorName(e)) + ": " + cudaGetErrorString(e));
}

std::vector<char> load(const fs::path& path) {
    std::ifstream file(path, std::ios::binary | std::ios::ate);
    if (!file) throw std::runtime_error("cannot open " + path.string());
    std::vector<char> bytes(static_cast<std::size_t>(file.tellg()));
    file.seekg(0);
    if (!file.read(bytes.data(), static_cast<std::streamsize>(bytes.size()))) throw std::runtime_error("cannot read " + path.string());
    return bytes;
}

template<class T> T decode(const char* at) { T v; std::memcpy(&v, at, sizeof(T)); return v; }

std::vector<Batch> frozen_batches(const fs::path& dir) {
    std::vector<fs::path> files;
    for (const auto& f : fs::directory_iterator(dir)) if (f.path().extension() == ".pose") files.push_back(f.path());
    std::sort(files.begin(), files.end());
    if (files.size() != 32) throw std::runtime_error("requires 32 frozen full T7 batches");
    auto header = load(files.front());
    if (header.size() < sizeof(Grid)) throw std::runtime_error("truncated frozen grid");
    const auto g = decode<Grid>(header.data());
    if (g.side != 16 || std::min({g.size[0], g.size[1], g.size[2]}) == 0 || !(g.step > 0)) throw std::runtime_error("unexpected frozen grid");
    const int side = static_cast<int>(g.side);
    const U gx = (g.size[0] + g.side - 1) / g.side;
    const U gy = (g.size[1] + g.side - 1) / g.side;
    const auto key = [&](U x, U y, U z) { return (std::uint64_t{z} * gy + y) * gx + x; };
    const auto base = load(dir / "base.u32");
    const auto stride = (g.side * g.side * g.side / 32 + 3) * sizeof(U);
    if (base.size() % stride != 0) throw std::runtime_error("invalid frozen base");
    std::unordered_set<std::uint64_t> resident;
    for (std::size_t i = 0; i < base.size(); i += stride) {
        const auto q = decode<std::array<U, 3>>(base.data() + i);
        resident.insert(key(q[0], q[1], q[2]));
    }
    std::vector<Batch> batches;
    std::size_t all_pairs = 0, all_slots = 0;
    for (const auto& path : files) {
        const auto packet = load(path);
        using Pose = std::array<double, 20>;
        if (packet.size() < sizeof(Grid) || (packet.size() - sizeof(Grid)) % sizeof(Pose) != 0 ||
            std::memcmp(packet.data(), header.data(), sizeof(Grid)) != 0) throw std::runtime_error("invalid frozen pose packet");
        Batch b{};
        std::unordered_map<std::uint64_t, U> slots;
        U pose_id = 0;
        // 复现 Stock::decode_poses 与 CUDA prepare 的稠密候选槽编号。
        for (std::size_t i = sizeof(Grid); i < packet.size(); i += sizeof(Pose)) {
            const auto p = decode<Pose>(packet.data() + i);
            int lo[3], hi[3];
            bool outside = false;
            for (int a = 0; a < 3; ++a) {
                const auto end = p[a] + p[a + 3] * p[12];
                const auto lower = (std::min(p[a], end) - p[7] - g.origin[a]) / g.step;
                const auto upper = (std::max(p[a], end) + p[7] - g.origin[a]) / g.step;
                if (upper < 0 || lower > g.size[a]) { outside = true; break; }
                lo[a] = static_cast<int>(std::floor(std::clamp(lower, 0.0, static_cast<double>(g.size[a] - 1))));
                hi[a] = static_cast<int>(std::ceil(std::clamp(upper, 0.0, static_cast<double>(g.size[a] - 1))));
            }
            if (outside) continue;
            for (int z = lo[2] / side; z <= hi[2] / side; ++z) {
                for (int y = lo[1] / side; y <= hi[1] / side; ++y) {
                    for (int x = lo[0] / side; x <= hi[0] / side; ++x) {
                        const auto k = key(x, y, z);
                        if (!resident.contains(k)) continue;
                        auto slot = slots.try_emplace(k, static_cast<U>(slots.size())).first;
                        b.pairs.push_back({pose_id, slot->second});
                    }
                }
            }
            ++pose_id;
        }
        b.slots = static_cast<U>(slots.size());
        if (b.slots == 0) throw std::runtime_error("unexpected empty frozen batch");
        b.bits = std::max(1, std::bit_width(b.slots - 1));
        all_slots += b.slots;
        all_pairs += b.pairs.size();
        batches.push_back(std::move(b));
    }
    if (all_pairs != 366629 || all_slots != 2477) throw std::runtime_error("frozen pair or slot counts changed");
    return batches;
}

struct Csr { std::vector<U> offsets, ids; };
Csr group_dense(const Batch& b) {
    Csr grouped{std::vector<U>(b.slots + 1), std::vector<U>(b.pairs.size())};
    for (const auto& p : b.pairs) ++grouped.offsets[p.slot + 1];
    std::partial_sum(grouped.offsets.begin(), grouped.offsets.end(), grouped.offsets.begin());
    auto next = grouped.offsets;
    for (const auto& p : b.pairs) grouped.ids[next[p.slot]++] = p.pose;
    return grouped;
}

__global__ void unzip(const Pair* pairs, U* keys, U* values, U count) {
    const U i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < count) { keys[i] = pairs[i].slot; values[i] = pairs[i].pose; }
}

__global__ void write_offsets(const U* sorted_keys, U* offsets, U count, U slots) {
    const U i = blockIdx.x * blockDim.x + threadIdx.x;
    // 稠密槽每项至少出现一次；每个槽的首个已排序元素唯一写入偏移。
    if (i == 0) { offsets[0] = 0; offsets[slots] = count; }
    else if (i < count && sorted_keys[i] != sorted_keys[i - 1]) offsets[sorted_keys[i]] = i;
}

template<class T> struct DeviceBuffer {
    explicit DeviceBuffer(std::size_t n) { checked(cudaMalloc(&data, std::max<std::size_t>(1, n) * sizeof(T))); }
    ~DeviceBuffer() { cudaFree(data); }
    DeviceBuffer(const DeviceBuffer&) = delete;
    T* data{};
};
struct Stream {
    Stream() { checked(cudaStreamCreateWithFlags(&value, cudaStreamNonBlocking)); }
    ~Stream() { cudaStreamDestroy(value); }
    cudaStream_t value{};
};
struct Event {
    Event() { checked(cudaEventCreate(&value)); }
    ~Event() { cudaEventDestroy(value); }
    void mark(cudaStream_t stream) { checked(cudaEventRecord(value, stream)); }
    void wait() { checked(cudaEventSynchronize(value)); }
    float until(const Event& end) const { float ms; checked(cudaEventElapsedTime(&ms, value, end.value)); return ms; }
    cudaEvent_t value{};
};

void measure(std::vector<Batch>& batches, int warm) {
    checked(cudaSetDevice(0));
    int runtime = 0, driver = 0;
    checked(cudaRuntimeGetVersion(&runtime));
    checked(cudaDriverGetVersion(&driver));
    cudaDeviceProp gpu{};
    checked(cudaGetDeviceProperties(&gpu, 0));
    std::size_t max_pairs = 0, max_slots = 0, max_scratch = 0;
    for (const auto& b : batches) {
        max_pairs = std::max(max_pairs, b.pairs.size());
        max_slots = std::max(max_slots, static_cast<std::size_t>(b.slots));
    }
    Stream stream;
    const auto s = stream.value;
    DeviceBuffer<Pair> pairs(max_pairs);
    DeviceBuffer<U> keys(max_pairs), values(max_pairs), sorted_keys(max_pairs), output_ids(max_pairs), offsets(max_slots + 1);
    for (auto& b : batches) {
        checked(cub::DeviceRadixSort::SortPairs(nullptr, b.scratch, keys.data, sorted_keys.data, values.data,
            output_ids.data, static_cast<int>(b.pairs.size()), 0, b.bits, s));
        max_scratch = std::max(max_scratch, b.scratch);
    }
    DeviceBuffer<char> scratch(max_scratch);
    Event begin, uploaded, unpacked, sorted, ready, read_begin, read_end;
    std::cout << std::fixed << std::setprecision(6)
        << "# gpu=" << gpu.name << " runtime=" << runtime << " driver=" << driver << " CUB_VERSION=" << CUB_VERSION
        << " max_pairs=" << max_pairs << " max_slots=" << max_slots << " max_cub_scratch_bytes=" << max_scratch
        << " cub_device_workspace_bytes=" << max_pairs * (sizeof(Pair) + 4 * sizeof(U)) + (max_slots + 1) * sizeof(U) + max_scratch
        << " cpu_device_workspace_bytes=" << (max_pairs + max_slots + 1) * sizeof(U) << '\n'
        << "rep,batch,mode,pairs,slots,key_bits,h2d_bytes,d2h_bytes,scratch_bytes,group_host_ms,ready_wall_ms,h2d_event_ms,unzip_event_ms,sort_event_ms,offsets_event_ms,d2h_event_ms,d2h_wall_ms,match\n";
    for (int rep = 0; rep <= warm; ++rep) {
        for (std::size_t index = 0; index < batches.size(); ++index) {
            const auto& b = batches[index];
            const auto n = static_cast<U>(b.pairs.size());
            const auto sizes = (b.slots + 1) * sizeof(U);
            const auto ids = n * sizeof(U);
            const auto expected = group_dense(b);
            Csr actual{std::vector<U>(b.slots + 1), std::vector<U>(n)};
            for (int pass = 0; pass < 2; ++pass) {
                const bool device = (rep + static_cast<int>(index) + pass) % 2 != 0;
                const auto started = Clock::now();
                Csr grouped;
                if (!device) grouped = group_dense(b);
                const auto grouped_at = Clock::now();
                begin.mark(s);
                if (device) {
                    checked(cudaMemcpyAsync(pairs.data, b.pairs.data(), n * sizeof(Pair), cudaMemcpyHostToDevice, s));
                    uploaded.mark(s);
                    const U ctas = (n + 255) / 256;
                    unzip<<<ctas, 256, 0, s>>>(pairs.data, keys.data, values.data, n);
                    checked(cudaGetLastError());
                    unpacked.mark(s);
                    std::size_t capacity = max_scratch;
                    checked(cub::DeviceRadixSort::SortPairs(scratch.data, capacity, keys.data, sorted_keys.data, values.data,
                        output_ids.data, static_cast<int>(n), 0, b.bits, s));
                    sorted.mark(s);
                    write_offsets<<<ctas, 256, 0, s>>>(sorted_keys.data, offsets.data, n, b.slots);
                    checked(cudaGetLastError());
                } else {
                    checked(cudaMemcpyAsync(offsets.data, grouped.offsets.data(), sizes, cudaMemcpyHostToDevice, s));
                    checked(cudaMemcpyAsync(output_ids.data, grouped.ids.data(), ids, cudaMemcpyHostToDevice, s));
                    uploaded.mark(s);
                }
                ready.mark(s);
                ready.wait();
                const auto ready_at = Clock::now();
                const auto read_at = Clock::now();
                read_begin.mark(s);
                checked(cudaMemcpyAsync(actual.offsets.data(), offsets.data, sizes, cudaMemcpyDeviceToHost, s));
                checked(cudaMemcpyAsync(actual.ids.data(), output_ids.data, ids, cudaMemcpyDeviceToHost, s));
                read_end.mark(s);
                read_end.wait();
                const auto read_done = Clock::now();
                if (expected.offsets != actual.offsets || expected.ids != actual.ids) throw std::runtime_error("CSR mismatch batch " + std::to_string(index));
                const auto ms = [](auto a, auto z) { return std::chrono::duration<double, std::milli>(z - a).count(); };
                std::cout << rep << ',' << index << ',' << (device ? "cub" : "linear") << ',' << n << ',' << b.slots << ','
                    << b.bits << ',' << (device ? n * sizeof(Pair) : sizes + ids) << ',' << sizes + ids << ',' << (device ? b.scratch : 0)
                    << ',' << (device ? 0 : ms(started, grouped_at)) << ',' << ms(started, ready_at) << ',' << begin.until(uploaded)
                    << ',' << (device ? uploaded.until(unpacked) : 0) << ',' << (device ? unpacked.until(sorted) : 0)
                    << ',' << (device ? sorted.until(ready) : 0) << ',' << read_begin.until(read_end) << ',' << ms(read_at, read_done) << ",1\n";
            }
        }
    }
}
} // namespace

int main(int argc, const char** argv) try {
    if (argc != 3) throw std::runtime_error("usage: h31-cub-sort CASE_DIR WARM_REPETITIONS");
    int warm = std::stoi(argv[2]);
    if (warm < 1 || warm > 100) throw std::runtime_error("warm repetitions must be 1-100");
    auto batches = frozen_batches(fs::path(argv[1]));
    measure(batches, warm);
    return 0;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
