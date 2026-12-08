#include <cuda_runtime.h>
#include <cstdio>

__global__ void fp64_product(double* value) {
    *value = (threadIdx.x + 0.125) * 24.0;
}

int main() {
    cudaDeviceProp properties{};
    int runtime{}, driver{};
    double* device{};
    double value{};
    if (cudaGetDeviceProperties(&properties, 0) != cudaSuccess ||
        cudaRuntimeGetVersion(&runtime) != cudaSuccess || cudaDriverGetVersion(&driver) != cudaSuccess ||
        cudaMalloc(&device, sizeof(double)) != cudaSuccess) {
        return 1;
    }
    fp64_product<<<1, 1>>>(device);
    const auto launched = cudaGetLastError();
    const auto copied = cudaMemcpy(&value, device, sizeof(double), cudaMemcpyDeviceToHost);
    const auto released = cudaFree(device);
    std::printf("GPU=%s CC=%d.%d runtime=%d driverAPI=%d C++=%ld FP64=%.6f\n",
        properties.name, properties.major, properties.minor, runtime, driver,
        static_cast<long>(_MSVC_LANG), value);
    return launched == cudaSuccess && copied == cudaSuccess && released == cudaSuccess && value == 3.0 ? 0 : 2;
}
