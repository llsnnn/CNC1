#include <array>
#include <bit>
#include <iostream>
#include <numeric>
#include <span>

int main() {
    constexpr std::array values{3u, 7u, 9u, 15u};
    const std::span input{values};
    const unsigned bits = std::accumulate(input.begin(), input.end(), 0u,
        [](unsigned total, unsigned value) { return total + std::popcount(value); });
    std::cout << "MSVC=" << _MSC_FULL_VER << " C++=" << _MSVC_LANG << " bits=" << bits << '\n';
    return bits == 11 ? 0 : 1;
}
