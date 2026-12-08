#include "../src/fixed_axis_math.hpp"

#include <cuda_runtime.h>

#include <stdexcept>
#include <string>
#include <type_traits>

namespace bo::experiment::detail {
namespace {

constexpr unsigned threads = 128;

void check_cuda(cudaError_t code, const char* operation) {
    if (code != cudaSuccess) {
        throw std::runtime_error(std::string(operation) + ": " + cudaGetErrorString(code));
    }
}

template<typename T>
class Buffer {
public:
    explicit Buffer(std::size_t count) {
        check_cuda(cudaMalloc(&data, count * sizeof(T)), "fixed-axis test cudaMalloc");
    }
    ~Buffer() { cudaFree(data); }
    Buffer(const Buffer&) = delete;
    Buffer& operator=(const Buffer&) = delete;
    T* data = nullptr;
};

__global__ void classify_queries(const FixedQuery* input, SweepClassification* results, std::size_t size) {
    const auto i = static_cast<std::size_t>(blockIdx.x) * blockDim.x + threadIdx.x;
    if (i < size) {
        const auto& query = input[i];
        results[i] = classify_fixed_unchecked(query.motion, query.tool, query.point, query.budget);
    }
}

} // namespace

void classify_fixed_device(std::span<const FixedQuery> queries, std::span<SweepClassification> results) {
    static_assert(std::is_trivially_copyable_v<FixedQuery>);
    static_assert(std::is_trivially_copyable_v<SweepClassification>);
    if (queries.size() != results.size()) throw std::invalid_argument("fixed-axis test output size mismatch");
    if (queries.empty()) return;
    for (const auto& q : queries) validate_fixed_sweep(q.motion, q.tool, q.point, q.budget);
    Buffer<FixedQuery> input(queries.size());
    Buffer<SweepClassification> output(results.size());
    check_cuda(cudaMemcpy(input.data, queries.data(), queries.size_bytes(), cudaMemcpyHostToDevice),
        "fixed-axis test H2D");
    classify_queries<<<static_cast<unsigned>((queries.size() + threads - 1) / threads), threads>>>(
        input.data, output.data, queries.size());
    check_cuda(cudaGetLastError(), "fixed-axis test classify_queries launch");
    check_cuda(cudaMemcpy(results.data(), output.data, results.size_bytes(), cudaMemcpyDeviceToHost),
        "fixed-axis test D2H");
}

} // namespace bo::experiment::detail
