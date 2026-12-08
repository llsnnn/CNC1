#pragma once

#include <chrono>

namespace bo::detail {

using HostClock = std::chrono::steady_clock;

inline double elapsed_ms(HostClock::time_point start) {
    return std::chrono::duration<double, std::milli>(HostClock::now() - start).count();
}

class HostSpan {
public:
    explicit HostSpan(double* output)
        : output_(output), start_(output ? HostClock::now() : HostClock::time_point{}) {}
    ~HostSpan() { finish(); }
    HostSpan(const HostSpan&) = delete;
    HostSpan& operator=(const HostSpan&) = delete;

    void finish() {
        if (output_) {
            *output_ += elapsed_ms(start_);
            output_ = nullptr;
        }
    }

private:
    double* output_;
    HostClock::time_point start_;
};

} // namespace bo::detail
