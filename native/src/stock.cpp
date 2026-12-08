#include "bo/stock.hpp"
#include "cuda_stock.hpp"
#include "dmu75_math.hpp"
#include "fixed_axis_math.hpp"
#include "host_timing.hpp"

#include <algorithm>
#include <atomic>
#include <bit>
#include <cmath>
#include <limits>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <sstream>
#include <stdexcept>
#include <type_traits>

namespace bo {
namespace {

constexpr std::size_t header_bytes = 48;
constexpr std::size_t pose_values = 20;
constexpr std::size_t pose_bytes = pose_values * sizeof(double);
constexpr std::size_t max_samples = 16384;
constexpr std::uint64_t max_candidates = 128'000'000;
constexpr std::size_t max_initial_words = 64 * 1024 * 1024;
std::atomic<std::uint64_t> next_transaction{1};

template<class T>
T little_integer(const char* bytes) {
    T value = 0;
    for (std::size_t index = 0; index < sizeof(T); ++index) {
        value |= static_cast<T>(static_cast<unsigned char>(bytes[index])) << (index * 8);
    }
    return value;
}

double little_double(const char* bytes) {
    return std::bit_cast<double>(little_integer<std::uint64_t>(bytes));
}

void check_grid(const Grid& grid) {
    if (grid.side != 8 && grid.side != 16 && grid.side != 32) throw std::invalid_argument("invalid chunk size");
    if (!std::isfinite(grid.step) || grid.step <= 0 || grid.step > 4) throw std::invalid_argument("invalid voxel step");
    for (int axis = 0; axis < 3; ++axis) {
        if (!grid.size[axis] || grid.size[axis] > 8192 || !std::isfinite(grid.origin[axis]) ||
            !std::isfinite(grid.origin[axis] + grid.size[axis] * grid.step)) {
            throw std::invalid_argument("invalid voxel grid");
        }
    }
}

std::uint32_t local_bit(std::uint32_t x, std::uint32_t y, std::uint32_t z, std::uint32_t side) {
    return ((z % side * side + y % side) * side) + x % side;
}

using detail::Pose;

std::vector<Pose> decode_poses(std::span<const char> packet, const Grid& grid) {
    if ((packet.size() - header_bytes) % pose_bytes || packet.size() > header_bytes + max_samples * pose_bytes) {
        throw std::invalid_argument("invalid pose packet length");
    }
    std::vector<Pose> result;
    result.reserve((packet.size() - header_bytes) / pose_bytes);
    std::uint64_t all_candidates = 0;
    for (std::size_t offset = header_bytes; offset < packet.size(); offset += pose_bytes) {
        Pose pose{};
        auto& p = pose.values;
        for (std::size_t index = 0; index < p.size(); ++index) {
            p[index] = little_double(packet.data() + offset + index * sizeof(double));
            if (!std::isfinite(p[index])) throw std::invalid_argument("non-finite cutter pose");
        }
        const double unit_error = std::abs(p[3] * p[3] + p[4] * p[4] + p[5] * p[5] - 1);
        if (unit_error > 1e-8 || p[6] < 0 || p[6] > 3 || std::floor(p[6]) != p[6] ||
            p[7] <= 0 || p[8] <= 0 || p[9] < 0 || p[10] < 0 || p[11] <= 0 || p[12] != p[11] || p[13] != 0 ||
            p[14] <= 0 || p[15] <= 0 || p[16] < 0 || p[17] < 0 || p[18] < 0 || p[19] < 0) {
            throw std::invalid_argument("invalid cutter profile");
        }
        std::uint64_t count = 1;
        for (int axis = 0; axis < 3; ++axis) {
            const double end = p[axis] + p[3 + axis] * p[12];
            const double lower = (std::min(p[axis], end) - p[7] - grid.origin[axis]) / grid.step;
            const double upper = (std::max(p[axis], end) + p[7] - grid.origin[axis]) / grid.step;
            if (!std::isfinite(lower) || !std::isfinite(upper)) throw std::invalid_argument("cutter bounds overflow");
            if (upper < 0 || lower > grid.size[axis]) {
                count = 0;
                break;
            }
            const double last = grid.size[axis] - 1;
            pose.lower[axis] = static_cast<int>(std::floor(std::clamp(lower, 0.0, last)));
            pose.upper[axis] = static_cast<int>(std::ceil(std::clamp(upper, 0.0, last)));
            count *= 1 + pose.upper[axis] - pose.lower[axis];
        }
        if (!count) continue;
        all_candidates += count;
        if (all_candidates > max_candidates) throw std::invalid_argument("candidate voxel budget exceeded");
        result.push_back(pose);
    }
    return result;
}

bool contains(const double* p, double dx, double dy, double dz) {
    const int shape = static_cast<int>(p[6]);
    const double axial = dx * p[3] + dy * p[4] + dz * p[5];
    if ((shape == 1 && axial <= p[8]) || (shape == 3 && axial <= p[18])) {
        const double sx = dx - p[3] * p[8];
        const double sy = dy - p[4] * p[8];
        const double sz = dz - p[5] * p[8];
        return sx * sx + sy * sy + sz * sz <= p[15];
    }
    if (axial < -p[13] || axial > p[11] + p[13]) return false;
    const double radial_squared = dx * dx + dy * dy + dz * dz - axial * axial;
    if (shape == 2 && axial < p[9]) {
        const double distance = p[9] - axial;
        const double radius = p[17] + std::sqrt(std::max(0.0, p[16] - distance * distance));
        return radial_squared <= radius * radius;
    }
    if (shape == 3) {
        const double radius = p[19] + p[10] * (axial - p[18]) + p[13];
        return radial_squared <= radius * radius;
    }
    return radial_squared <= (shape == 1 ? p[15] : p[14]);
}

} // namespace

Grid read_pose_grid(std::span<const char> packet) {
    if (packet.size() < header_bytes) throw std::invalid_argument("truncated pose header");
    Grid grid{};
    for (int axis = 0; axis < 3; ++axis) {
        grid.size[axis] = little_integer<std::uint32_t>(packet.data() + axis * 4);
        grid.origin[axis] = little_double(packet.data() + 16 + axis * 8);
    }
    grid.side = little_integer<std::uint32_t>(packet.data() + 12);
    grid.step = little_double(packet.data() + 40);
    check_grid(grid);
    return grid;
}

Words read_words(std::span<const char> packet) {
    if (packet.size() % 4 || packet.size() / 4 > max_initial_words) throw std::invalid_argument("invalid word packet length");
    Words result(packet.size() / 4);
    for (std::size_t i = 0; i < result.size(); ++i) result[i] = little_integer<std::uint32_t>(packet.data() + i * 4);
    return result;
}

std::vector<char> write_words(std::span<const std::uint32_t> words) {
    std::vector<char> result(words.size() * 4);
    for (std::size_t i = 0; i < words.size(); ++i) {
        for (int byte = 0; byte < 4; ++byte) result[i * 4 + byte] = static_cast<char>((words[i] >> (byte * 8)) & 255);
    }
    return result;
}

std::string cuda_device_name() {
#ifdef BO_ENABLE_CUDA
    try {
        return detail::cuda_device_name();
    } catch (const std::exception&) {
        return {};
    }
#else
    return {};
#endif
}

struct Stock::State {
    struct Block {
        Chunk chunk;
        Words base;
        Words current;
        std::size_t device_offset = 0;
    };

    struct Transaction {
        std::uint64_t id;
        std::uint64_t before;
        Delta delta;
        std::shared_ptr<TransactionTiming> timing;
    };

    Grid grid;
    std::uint32_t side;
    std::size_t words;
    Chunk grid_chunks;
    std::map<std::uint64_t, Block> blocks;
    std::string signature;
    std::uint64_t base_count = 0;
    std::uint64_t count = 0;
    std::uint64_t version = 0;
    const bool timings;
    std::optional<Transaction> pending;
    std::optional<Transaction> confirmed;
    mutable std::mutex lock;
#ifdef BO_ENABLE_CUDA
    std::unique_ptr<detail::CudaStock> device;
#endif

    explicit State(Grid g, bool measure) : grid(g), side(g.side), words(side * side * side / 32),
        grid_chunks{(g.size[0] + side - 1) / side, (g.size[1] + side - 1) / side, (g.size[2] + side - 1) / side},
        timings(measure) {}

    bool valid(Chunk chunk) const {
        return chunk[0] < grid_chunks[0] && chunk[1] < grid_chunks[1] && chunk[2] < grid_chunks[2];
    }

    std::uint64_t key(Chunk chunk) const {
        return (std::uint64_t{chunk[2]} * grid_chunks[1] + chunk[1]) * grid_chunks[0] + chunk[0];
    }

    void expect(std::uint64_t expected) const {
        if (expected != version) throw std::logic_error("stock version conflict");
    }

    void expect_prepare(std::uint64_t expected) const {
        expect(expected);
        if (pending) throw std::logic_error("stock transaction already pending");
        if (version == UINT64_MAX) throw std::overflow_error("stock version exhausted");
    }

    std::string signature_of_base() const {
        std::uint32_t first = 0x811c9dc5, second = 0x9e3779b9;
        const auto add = [&](std::uint32_t value) {
            first = (first ^ value) * 0x01000193U;
            second = (second ^ (value + 1)) * 0x85ebca6bU;
        };
        for (const auto& [id, block] : blocks) {
            for (auto coordinate : block.chunk) {
                for (int byte = 0; byte < 4; ++byte) add((coordinate >> (byte * 8)) & 255);
            }
            const bool full = std::ranges::all_of(block.base, [](auto word) { return word == UINT32_MAX; });
            add(full ? 2 : 3);
            if (!full) for (auto word : block.base) for (int bit = 0; bit < 32; ++bit) add((word >> bit) & 1);
        }
        std::ostringstream value;
        value << "b2-" << blocks.size() << '-' << std::hex << first << '-' << second;
        return value.str();
    }

    void mark_dirty(std::set<Chunk>& dirty, Chunk chunk, unsigned bit) const {
        std::array<unsigned, 3> at{bit % side, bit / side % side, bit / (side * side)};
        const auto minimum = [&](int axis) { return at[axis] == 0 && chunk[axis] > 0 ? -1 : 0; };
        const auto maximum = [&](int axis) { return at[axis] == side - 1 && chunk[axis] + 1 < grid_chunks[axis] ? 1 : 0; };
        for (int z = minimum(2); z <= maximum(2); ++z) {
            for (int y = minimum(1); y <= maximum(1); ++y) {
                for (int x = minimum(0); x <= maximum(0); ++x) dirty.insert({chunk[0] + x, chunk[1] + y, chunk[2] + z});
            }
        }
    }

    void append_record(Words& records, Chunk chunk, const Words& mask) const {
        records.insert(records.end(), chunk.begin(), chunk.end());
        records.insert(records.end(), mask.begin(), mask.end());
    }

    Delta calculate(const std::vector<Pose>& poses, TransactionTiming* timing) const {
        detail::HostSpan compute(timing ? &timing->cpu_calculate_host_ms : nullptr);
        std::map<std::uint64_t, Words> staged;
        const int s = static_cast<int>(side);
        for (const auto& pose : poses) {
            const auto& lo = pose.lower;
            const auto& hi = pose.upper;
            const auto* p = pose.values.data();
            for (int cz = lo[2] / s; cz <= hi[2] / s; ++cz) for (int cy = lo[1] / s; cy <= hi[1] / s; ++cy) {
                for (int cx = lo[0] / s; cx <= hi[0] / s; ++cx) {
                    const auto id = key({static_cast<unsigned>(cx), static_cast<unsigned>(cy), static_cast<unsigned>(cz)});
                    const auto block = blocks.find(id);
                    if (block == blocks.end()) continue;
                    auto mask = staged.find(id);
                    for (int z = std::max(lo[2], cz * s); z <= std::min(hi[2], (cz + 1) * s - 1); ++z) {
                        const double dz = grid.origin[2] + (z + .5) * grid.step - p[2];
                        for (int y = std::max(lo[1], cy * s); y <= std::min(hi[1], (cy + 1) * s - 1); ++y) {
                            const double dy = grid.origin[1] + (y + .5) * grid.step - p[1];
                            for (int x = std::max(lo[0], cx * s); x <= std::min(hi[0], (cx + 1) * s - 1); ++x) {
                                const auto bit = local_bit(x, y, z, side);
                                const auto word = bit / 32;
                                const auto flag = 1U << (bit % 32);
                                if (!(block->second.current[word] & flag) || (mask != staged.end() && (mask->second[word] & flag))) continue;
                                const double dx = grid.origin[0] + (x + .5) * grid.step - p[0];
                                if (!contains(p, dx, dy, dz)) continue;
                                if (mask == staged.end()) mask = staged.try_emplace(id, words).first;
                                mask->second[word] |= flag;
                            }
                        }
                    }
                }
            }
        }
        compute.finish();
        detail::HostSpan pack(timing ? &timing->sort_pack_host_ms : nullptr);
        Words records;
        std::uint64_t removed = 0;
        for (const auto& [id, mask] : staged) {
            append_record(records, blocks.at(id).chunk, mask);
            for (const auto word : mask) removed += std::popcount(word);
        }
        pack.finish();
        return make_delta(std::move(records), removed, timing);
    }

    Delta make_delta(Words records, std::uint64_t removed, TransactionTiming* timing) const {
        detail::HostSpan dirty_span(timing ? &timing->dirty_host_ms : nullptr);
        std::set<Chunk> dirty;
        for (std::size_t row = 0; row < records.size(); row += words + 3) {
            const Chunk chunk{records[row], records[row + 1], records[row + 2]};
            for (std::size_t word = 0; word < words; ++word) {
                auto bits = records[row + 3 + word];
                while (bits) {
                    mark_dirty(dirty, chunk, static_cast<unsigned>(word * 32 + std::countr_zero(bits)));
                    bits &= bits - 1;
                }
            }
        }
        return {version + 1, removed, std::make_shared<Words>(std::move(records)),
            std::make_shared<std::vector<Chunk>>(dirty.begin(), dirty.end()), {}};
    }

    template <class Motion, class Classify>
    Delta calculate_continuous(const Motion& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, Classify classify, TransactionTiming* timing) const {
        detail::HostSpan compute(timing ? &timing->cpu_calculate_host_ms : nullptr);
        Words records;
        Words mask(words);
        std::uint64_t removed = 0;
        // CPU 参照逐个检查当前仍占用的中心，且只生成事务的局部暂存数据。
        for (const auto& entry : blocks) {
            const auto& block = entry.second;
            std::ranges::fill(mask, 0U);
            bool changed = false;
            for (std::size_t word = 0; word < words; ++word) {
                auto bits = block.current[word];
                while (bits) {
                    const auto lane = std::countr_zero(bits);
                    bits &= bits - 1;
                    const auto cell = static_cast<std::uint32_t>(word * 32 + lane);
                    const auto x = block.chunk[0] * side + cell % side;
                    const auto y = block.chunk[1] * side + cell / side % side;
                    const auto z = block.chunk[2] * side + cell / (side * side);
                    const experiment::Point point{
                        grid.origin[0] + (x + .5) * grid.step,
                        grid.origin[1] + (y + .5) * grid.step,
                        grid.origin[2] + (z + .5) * grid.step,
                    };
                    const auto result = classify(motion, tool, point, budget);
                    if (result.classification == experiment::PointClass::uncertain) {
                        throw std::domain_error("continuous sweep has unresolved occupied centers");
                    }
                    if (result.classification == experiment::PointClass::removed) {
                        mask[word] |= 1U << lane;
                        ++removed;
                        changed = true;
                    }
                }
            }
            if (changed) append_record(records, block.chunk, mask);
        }
        compute.finish();
        return make_delta(std::move(records), removed, timing);
    }

    Delta prepare(const std::vector<Pose>& poses, TransactionTiming* timing) {
#ifdef BO_ENABLE_CUDA
        if (device) {
            try {
                auto result = device->prepare(poses, timing);
                return make_delta(std::move(result.records), result.removed, timing);
            } catch (...) {
                device->discard();
                throw;
            }
        }
#endif
        return calculate(poses, timing);
    }

    template <class Motion, class Validate, class Classify>
    std::uint64_t prepare_continuous(const Motion& motion, const experiment::FixedTool& tool,
        experiment::SweepBudget budget, std::uint64_t expected_version, Validate validate, Classify classify) {
        auto timing = timings ? std::make_shared<TransactionTiming>() : nullptr;
        detail::HostSpan prepare_span(timing ? &timing->prepare_host_ms : nullptr);
        std::scoped_lock guard(lock);
        expect_prepare(expected_version);

        // 正步长使极端中心覆盖整个网格；这也对空毛坯检查连续求解的输入域。
        experiment::Point first{}, last{};
        for (std::size_t axis = 0; axis < 3; ++axis) {
            first[axis] = grid.origin[axis] + .5 * grid.step;
            last[axis] = grid.origin[axis] + (grid.size[axis] - .5) * grid.step;
        }
        validate(motion, tool, first, budget);
        validate(motion, tool, last, budget);

        const auto id = next_transaction.fetch_add(1, std::memory_order_relaxed);
        if (timing) timing->transaction_id = id;
        Delta delta{};
#ifdef BO_ENABLE_CUDA
        if (device) {
            try {
                const auto prepare_device = [&] {
                    if constexpr (std::is_same_v<Motion, experiment::FixedSweep>) {
                        return device->prepare_fixed(motion, tool, budget, timing.get());
                    } else {
                        return device->prepare_dmu75(motion, tool, budget, timing.get());
                    }
                };
                auto result = prepare_device();
                delta = make_delta(std::move(result.records), result.removed, timing.get());
            } catch (...) {
                device->discard();
                throw;
            }
        } else
#endif
        {
            delta = calculate_continuous(motion, tool, budget, classify, timing.get());
        }
        prepare_span.finish();
        pending = Transaction{id, expected_version, std::move(delta), std::move(timing)};
        return id;
    }
};

Stock::Stock(Grid grid, std::span<const std::uint32_t> initial, Backend backend, bool timings) {
    check_grid(grid);
    auto state = std::make_unique<State>(grid, timings);
    const auto stride = state->words + 3;
    if (initial.size() % stride || initial.size() > max_initial_words) throw std::invalid_argument("invalid initial bitmap length");
    for (std::size_t row = 0; row < initial.size(); row += stride) {
        const Chunk chunk{initial[row], initial[row + 1], initial[row + 2]};
        if (!state->valid(chunk)) throw std::invalid_argument("initial bitmap outside the grid");
        const auto source = initial.subspan(row + 3, state->words);
        std::uint64_t count = 0;
        const auto side = state->side;
        const bool boundary = (chunk[0] + 1) * side > grid.size[0] || (chunk[1] + 1) * side > grid.size[1] || (chunk[2] + 1) * side > grid.size[2];
        for (std::size_t word = 0; word < source.size(); ++word) {
            auto bits = source[word];
            count += std::popcount(bits);
            while (boundary && bits) {
                const auto local = word * 32 + std::countr_zero(bits);
                if (chunk[0] * side + local % side >= grid.size[0] || chunk[1] * side + local / side % side >= grid.size[1] ||
                    chunk[2] * side + local / (side * side) >= grid.size[2]) throw std::invalid_argument("occupied voxel outside the grid");
                bits &= bits - 1;
            }
        }
        if (!count || !state->blocks.try_emplace(state->key(chunk), State::Block{chunk,
            Words(source.begin(), source.end()), backend == Backend::cpu ? Words(source.begin(), source.end()) : Words{}}).second) {
            throw std::invalid_argument("empty or duplicate initial chunk");
        }
        state->base_count += count;
    }
    state->count = state->base_count;
    state->signature = state->signature_of_base();
    if (backend != Backend::cpu) {
#ifdef BO_ENABLE_CUDA
        std::vector<Chunk> directory;
        Words base;
        directory.reserve(state->blocks.size());
        base.reserve(state->blocks.size() * state->words);
        for (auto& [id, block] : state->blocks) {
            directory.push_back(block.chunk);
            block.device_offset = base.size();
            base.insert(base.end(), block.base.begin(), block.base.end());
        }
        state->device = std::make_unique<detail::CudaStock>(grid, directory, base, timings, backend == Backend::cuda_block);
#else
        throw std::runtime_error("CUDA backend was not built");
#endif
    }
    state_ = std::move(state);
}

Stock::~Stock() = default;

std::uint64_t Stock::version() const {
    std::scoped_lock guard(state_->lock);
    return state_->version;
}

std::uint64_t Stock::remaining() const {
    std::scoped_lock guard(state_->lock);
    return state_->count;
}

std::string Stock::base_signature() const { return state_->signature; }

bool Stock::solid_at(std::array<int, 3> index, std::uint64_t expected_version) const {
    auto& state = *state_;
    std::scoped_lock guard(state.lock);
    state.expect(expected_version);
    for (int axis = 0; axis < 3; ++axis) if (index[axis] < 0 || static_cast<unsigned>(index[axis]) >= state.grid.size[axis]) return false;
    const auto side = state.side;
    const auto found = state.blocks.find(state.key({index[0] / side, index[1] / side, index[2] / side}));
    if (found == state.blocks.end()) return false;
    const auto bit = local_bit(index[0], index[1], index[2], side);
#ifdef BO_ENABLE_CUDA
    if (state.device) return (state.device->word(found->second.device_offset + bit / 32) & (1U << (bit % 32))) != 0;
#endif
    return (found->second.current[bit / 32] & (1U << (bit % 32))) != 0;
}

std::uint64_t Stock::prepare(std::span<const char> packet, std::uint64_t expected_version) {
    auto& state = *state_;
    auto timing = state.timings ? std::make_shared<TransactionTiming>() : nullptr;
    detail::HostSpan prepare_span(timing ? &timing->prepare_host_ms : nullptr);
    detail::HostSpan decode_span(timing ? &timing->decode_host_ms : nullptr);
    if (read_pose_grid(packet) != state.grid) throw std::invalid_argument("pose grid mismatch");
    decode_span.finish();
    std::scoped_lock guard(state.lock);
    state.expect_prepare(expected_version);
    const auto id = next_transaction.fetch_add(1, std::memory_order_relaxed);
    detail::HostSpan poses_span(timing ? &timing->decode_host_ms : nullptr);
    const auto poses = decode_poses(packet, state.grid);
    poses_span.finish();
    if (timing) {
        timing->transaction_id = id;
        timing->pose_count = poses.size();
    }
    auto delta = state.prepare(poses, timing.get());
    prepare_span.finish();
    state.pending = State::Transaction{id, expected_version, std::move(delta), std::move(timing)};
    return id;
}

std::uint64_t Stock::prepare_fixed(const experiment::FixedSweep& motion, const experiment::FixedTool& tool,
    experiment::SweepBudget budget, std::uint64_t expected_version) {
    return state_->prepare_continuous(motion, tool, budget, expected_version,
        experiment::validate_fixed_sweep, experiment::detail::classify_fixed_unchecked);
}

std::uint64_t Stock::prepare_dmu75(const experiment::Dmu75Sweep& motion, const experiment::FixedTool& tool,
    experiment::SweepBudget budget, std::uint64_t expected_version) {
    return state_->prepare_continuous(motion, tool, budget, expected_version,
        experiment::validate_dmu75_sweep, experiment::detail::classify_dmu75_unchecked);
}

Delta Stock::commit(std::uint64_t transaction, std::uint64_t expected_version) {
    auto& state = *state_;
    const auto started = state.timings ? detail::HostClock::now() : detail::HostClock::time_point{};
    std::scoped_lock guard(state.lock);
    if (state.confirmed && state.confirmed->id == transaction && state.confirmed->before == expected_version) return state.confirmed->delta;
    state.expect(expected_version);
    if (!state.pending || state.pending->id != transaction) throw std::logic_error("unknown stock transaction");
    auto& delta = state.pending->delta;
    auto* timing = state.pending->timing.get();
#ifdef BO_ENABLE_CUDA
    if (state.device) {
        state.device->commit(timing);
    } else
#endif
    {
        const auto& records = *delta.records;
        for (std::size_t row = 0; row < records.size(); row += state.words + 3) {
            auto& block = state.blocks.at(state.key({records[row], records[row + 1], records[row + 2]}));
            for (std::size_t w = 0; w < state.words; ++w) block.current[w] &= ~records[row + 3 + w];
        }
    }
    state.count -= delta.removed;
    state.version = delta.version;
    if (timing) {
        timing->commit_host_ms = detail::elapsed_ms(started);
        delta.timing = std::move(state.pending->timing);
    }
    state.confirmed = std::move(state.pending);
    state.pending.reset();
    return state.confirmed->delta;
}

bool Stock::discard(std::uint64_t transaction) {
    std::scoped_lock guard(state_->lock);
    if (!state_->pending || state_->pending->id != transaction) return false;
#ifdef BO_ENABLE_CUDA
    if (state_->device) state_->device->discard();
#endif
    state_->pending.reset();
    return true;
}

Snapshot Stock::snapshot() const {
    auto& state = *state_;
    std::scoped_lock guard(state.lock);
    Snapshot result{state.grid, state.signature, state.version, state.count, {}};
    Words difference(state.words);
#ifdef BO_ENABLE_CUDA
    const Words full = state.device ? state.device->download() : Words{};
#endif
    for (const auto& [id, block] : state.blocks) {
        bool removed = false;
        const auto* current = block.current.data();
#ifdef BO_ENABLE_CUDA
        if (state.device) current = full.data() + block.device_offset;
#endif
        for (std::size_t w = 0; w < state.words; ++w) {
            difference[w] = block.base[w] & ~current[w];
            removed |= difference[w] != 0;
        }
        if (removed) state.append_record(result.removed, block.chunk, difference);
    }
    return result;
}

void Stock::restore(const Snapshot& snapshot, std::uint64_t expected_version) {
    auto& state = *state_;
    std::scoped_lock guard(state.lock);
    state.expect(expected_version);
    if (state.version == UINT64_MAX) throw std::overflow_error("stock version exhausted");
    const auto stride = state.words + 3;
    if (snapshot.grid != state.grid || snapshot.base_signature != state.signature || snapshot.removed.size() % stride ||
        snapshot.removed.size() / stride > state.blocks.size()) throw std::invalid_argument("incompatible stock snapshot");
    const auto& records = snapshot.removed;
    std::map<std::uint64_t, std::size_t> positions;
    std::uint64_t count = 0;
    for (std::size_t row = 0; row < records.size(); row += stride) {
        const Chunk chunk{records[row], records[row + 1], records[row + 2]};
        if (!state.valid(chunk)) throw std::invalid_argument("snapshot chunk outside the grid");
        const auto id = state.key(chunk);
        const auto block = state.blocks.find(id);
        if (block == state.blocks.end() || !positions.emplace(id, row + 3).second) throw std::invalid_argument("invalid snapshot chunk");
        auto before = count;
        for (std::size_t w = 0; w < state.words; ++w) {
            const auto removed = records[row + 3 + w];
            if (removed & ~block->second.base[w]) throw std::invalid_argument("snapshot removes a voxel outside initial stock");
            count += std::popcount(removed);
        }
        if (before == count) throw std::invalid_argument("empty snapshot chunk");
    }
    if (snapshot.remaining != state.base_count - count) throw std::invalid_argument("snapshot voxel count mismatch");
#ifdef BO_ENABLE_CUDA
    Words full;
    if (state.device) full.resize(state.blocks.size() * state.words);
#endif
    for (auto& [id, block] : state.blocks) {
        const auto found = positions.find(id);
        auto* current = block.current.data();
#ifdef BO_ENABLE_CUDA
        if (state.device) current = full.data() + block.device_offset;
#endif
        for (std::size_t w = 0; w < state.words; ++w) {
            current[w] = found == positions.end() ? block.base[w] : block.base[w] & ~records[found->second + w];
        }
    }
#ifdef BO_ENABLE_CUDA
    if (state.device) state.device->restore(full);
#endif
    state.count = snapshot.remaining;
    ++state.version;
    state.pending.reset();
    state.confirmed.reset();
}

} // namespace bo
