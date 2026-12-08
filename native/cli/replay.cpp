#include "bo/stock.hpp"

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string_view>

namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

double elapsed_ms(Clock::time_point first, Clock::time_point last) {
    return std::chrono::duration<double, std::milli>(last - first).count();
}

std::vector<char> read_binary(const fs::path& path) {
    const auto length = fs::file_size(path);
    if (length > static_cast<std::uintmax_t>(std::numeric_limits<std::streamsize>::max())) {
        throw std::length_error("Binary input exceeds stream limits: " + path.string());
    }
    std::ifstream file(path, std::ios::binary);
    std::vector<char> bytes(static_cast<std::size_t>(length));
    if (!file.read(bytes.data(), static_cast<std::streamsize>(length))) {
        throw std::runtime_error("Cannot read binary input: " + path.string());
    }
    return bytes;
}

void write_binary(const fs::path& path, std::span<const char> bytes) {
    if (fs::exists(fs::symlink_status(path))) {
        throw std::invalid_argument("Refusing to replace an existing output: " + path.string());
    }
    std::ofstream file(path, std::ios::binary);
    file.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    file.close();
    if (!file) {
        throw std::runtime_error("Cannot write replay result: " + path.string());
    }
}

using ChunkWords = std::map<bo::Chunk, std::span<const std::uint32_t>>;

ChunkWords group_words(std::span<const std::uint32_t> words, std::size_t stride) {
    if (words.size() % stride != 0) {
        throw std::invalid_argument("Malformed removal record length");
    }
    ChunkWords chunks;
    for (std::size_t offset = 0; offset < words.size(); offset += stride) {
        const bo::Chunk key{words[offset], words[offset + 1], words[offset + 2]};
        if (!chunks.emplace(key, words.subspan(offset + 3, stride - 3)).second) {
            throw std::invalid_argument("Duplicate removal record coordinates");
        }
    }
    return chunks;
}

std::string coordinates(const bo::Chunk& chunk) {
    return "(" + std::to_string(chunk[0]) + "," + std::to_string(chunk[1]) + "," + std::to_string(chunk[2]) + ")";
}

void compare_removal(const bo::Grid& grid, const bo::Words& actual, const bo::Words& expected) {
    // 不依赖块目录遍历顺序，每块逐词核对，不以体积相同代替几何相同。
    const auto stride = 3 + static_cast<std::size_t>(grid.side) * grid.side * grid.side / 32;
    const auto actual_chunks = group_words(actual, stride);
    const auto expected_chunks = group_words(expected, stride);
    for (const auto& [key, reference] : expected_chunks) {
        const auto actual_chunk = actual_chunks.find(key);
        if (actual_chunk == actual_chunks.end()) {
            throw std::runtime_error("Missing removal chunk " + coordinates(key));
        }
        const auto [actual_word, reference_word] = std::ranges::mismatch(actual_chunk->second, reference);
        if (reference_word != reference.end()) {
            const auto offset = reference_word - reference.begin();
            throw std::runtime_error("Removal mismatch for chunk " + coordinates(key) + " word " +
                std::to_string(offset) + ": expected " + std::to_string(*reference_word) +
                ", got " + std::to_string(*actual_word));
        }
    }
    if (expected_chunks.size() != actual_chunks.size()) {
        for (const auto& [key, words] : actual_chunks) {
            if (!expected_chunks.contains(key)) {
                throw std::runtime_error("Unexpected removal chunk " + coordinates(key));
            }
        }
    }
}

int replay(const fs::path& directory, const fs::path& output, bo::Backend backend, bool timings) {
    // 把输入读取与盘上校验放在计时区外，计时只含实际材料构建、逐批求差和提交。
    std::vector<fs::path> pose_paths;
    for (const auto& entry : fs::directory_iterator(directory)) {
        if (entry.is_regular_file() && entry.path().extension() == ".pose") {
            pose_paths.push_back(entry.path());
        }
    }
    std::ranges::sort(pose_paths);
    if (pose_paths.empty()) {
        throw std::invalid_argument("Replay directory contains no .pose packets");
    }
    std::vector<std::vector<char>> poses;
    poses.reserve(pose_paths.size());
    for (const auto& path : pose_paths) {
        poses.push_back(read_binary(path));
    }
    const auto grid = bo::read_pose_grid(poses.front());
    const auto base = bo::read_words(read_binary(directory / "base.u32"));

    const auto stock_started = Clock::now();
    bo::Stock stock(grid, base, backend, timings);
    const auto stock_ready = Clock::now();
    const auto initial = stock.remaining();
    std::uint64_t version = stock.version();
    std::uint64_t removed = 0;
    std::size_t dirty_reported = 0;
    double prepare_ms = 0;
    double commit_ms = 0;
    std::vector<std::shared_ptr<const bo::TransactionTiming>> timings_by_batch;
    if (timings) timings_by_batch.reserve(poses.size());
    const auto work_started = Clock::now();
    for (const auto& packet : poses) {
        const auto started = Clock::now();
        const auto transaction = stock.prepare(packet, version);
        const auto prepared = Clock::now();
        const auto delta = stock.commit(transaction, version);
        const auto committed = Clock::now();
        if (timings) timings_by_batch.push_back(delta.timing);
        prepare_ms += elapsed_ms(started, prepared);
        commit_ms += elapsed_ms(prepared, committed);
        version = delta.version;
        removed += delta.removed;
        dirty_reported += delta.dirty->size();
    }
    const auto work_done = Clock::now();
    const auto snapshot = stock.snapshot();
    const auto snapshot_done = Clock::now();
    if (removed > initial || snapshot.remaining != initial - removed || snapshot.version != version) {
        throw std::runtime_error("Committed removal counters disagree with the material snapshot");
    }
    const auto reference = directory / "removed.u32";
    const bool compared = fs::exists(reference);
    if (compared) {
        compare_removal(grid, snapshot.removed, bo::read_words(read_binary(reference)));
    } else if (output.empty()) {
        throw std::invalid_argument("No removed.u32 reference. Supply an output path to capture the result.");
    }
    if (!output.empty()) {
        write_binary(output, bo::write_words(snapshot.removed));
    }

    std::cout << std::fixed << std::setprecision(6)
        << "{\"backend\":\"" << (backend == bo::Backend::cuda_block ? "native-cuda-block" :
            backend == bo::Backend::cuda ? "native-cuda" : "native-cpu")
        << "\",\"batches\":" << poses.size()
        << ",\"stockVersion\":" << version << ",\"removedVoxels\":" << removed
        << ",\"remainingVoxels\":" << snapshot.remaining << ",\"dirtyChunksReported\":" << dirty_reported
        << ",\"removedBytes\":" << snapshot.removed.size() * sizeof(std::uint32_t)
        << ",\"initializeMs\":" << elapsed_ms(stock_started, stock_ready)
        << ",\"computeCommitMs\":" << elapsed_ms(work_started, work_done)
        << ",\"prepareMs\":" << prepare_ms << ",\"commitMs\":" << commit_ms
        << ",\"snapshotMs\":" << elapsed_ms(work_done, snapshot_done)
        << ",\"matchesReference\":" << (compared ? "true" : "null");
    if (timings) {
        // 输出在所有核心计时结束后完成，顺序对应排序后的姿态文件。
        std::cout << ",\"transactionTimings\":[";
        for (std::size_t batch = 0; batch < timings_by_batch.size(); ++batch) {
            const auto& timing = *timings_by_batch[batch];
            if (batch) std::cout << ',';
            std::cout << "{\"batchIndex\":" << batch << ",\"stockVersion\":" << (batch + 1);
            for (const auto& [key, duration] : timing.durations()) std::cout << ",\"" << key << "\":" << duration;
            for (const auto& [key, count] : timing.counts()) std::cout << ",\"" << key << "\":" << count;
            std::cout << '}';
        }
        std::cout << ']';
    }
    std::cout << "}\n";
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    auto backend = bo::Backend::cpu;
    bool timings = false;
    int first = 1;
    while (first < argc) {
        const std::string_view option(argv[first]);
        if (option == "--cuda" && backend == bo::Backend::cpu) backend = bo::Backend::cuda;
        else if (option == "--cuda-block" && backend == bo::Backend::cpu) backend = bo::Backend::cuda_block;
        else if (option == "--timings" && !timings) timings = true;
        else break;
        ++first;
    }
    if (argc - first < 1 || argc - first > 2) {
        std::cerr << "Usage: bo_replay [--cuda | --cuda-block] [--timings] <case-directory> [output.u32]\n";
        return 2;
    }
    try {
        return replay(argv[first], argc - first == 2 ? fs::path(argv[first + 1]) : fs::path{}, backend, timings);
    } catch (const std::exception& error) {
        std::cerr << "Replay failed: " << error.what() << '\n';
        return 1;
    }
}
