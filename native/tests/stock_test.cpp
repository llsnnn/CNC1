#include "bo/stock.hpp"

#include <algorithm>
#include <bit>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string_view>

namespace {

constexpr bo::Grid grid{{10, 9, 8}, 8, {0, 0, 0}, 1};
constexpr std::size_t record_words = 19;
constexpr std::array left{7, 0, 0};
constexpr std::array right{8, 0, 0};
constexpr std::array untouched{9, 0, 0};

void check(bool result, std::string_view message) {
    // Release 构建同样执行断言。
    if (!result) {
        throw std::runtime_error(std::string(message));
    }
}

template <typename Operation>
void expect_rejection(Operation&& operation, std::string_view message) {
    try {
        operation();
    } catch (const std::exception&) {
        return;
    }
    throw std::runtime_error(std::string(message));
}

bo::Words base_words() {
    bo::Words result(record_words * 2);
    result[3] = 1U << 7;
    result[record_words] = 1;
    result[record_words + 3] = 3;
    return result;
}

std::vector<char> sweep_packet(double tip_x = 8) {
    // 明确组装旧格式小端字，独立验证绑定不依赖主机结构布局。
    bo::Words words{grid.size[0], grid.size[1], grid.size[2], grid.side};
    const auto append = [&](double value) {
        const auto bits = std::bit_cast<std::uint64_t>(value);
        words.push_back(static_cast<std::uint32_t>(bits));
        words.push_back(static_cast<std::uint32_t>(bits >> 32));
    };
    for (const auto origin : grid.origin) {
        append(origin);
    }
    append(grid.step);
    constexpr double radius = .6;
    for (const auto value : std::array{tip_x, .5, 0., 0., 0., 1., 0., radius,
        radius, 0., 0., 1., 1., 0., radius * radius, radius * radius, 0., radius, radius, radius}) {
        append(value);
    }
    return bo::write_words(words);
}

void same_state(const bo::Stock& stock, const bo::Snapshot& expected) {
    const auto actual = stock.snapshot();
    check(actual.grid == expected.grid && actual.base_signature == expected.base_signature &&
        actual.remaining == expected.remaining && actual.version == expected.version &&
        actual.removed == expected.removed, "Operation changed committed stock unexpectedly");
}

void test_transactions(bo::Backend backend) {
    const auto base = base_words();
    const auto packet = sweep_packet();
    check(bo::read_pose_grid(packet) == grid, "Pose header did not round-trip");
    check(bo::read_words(bo::write_words(base)) == base, "Base occupancy words did not round-trip");

    bo::Stock stock(grid, base, backend);
    const auto original = stock.snapshot();
    check(original.remaining == 3 && original.removed.empty(), "Unexpected starting occupancy");
    check(stock.solid_at(left, original.version) && stock.solid_at(right, original.version), "Boundary is not solid");
    check(!stock.solid_at({-1, 0, 0}, original.version), "Outside the stock should be empty");
    auto invalid_base = base;
    invalid_base[record_words + 3] |= 1U << 2;
    expect_rejection([&] { bo::Stock invalid(grid, invalid_base, backend); }, "Base voxel outside the grid was accepted");

    auto malformed = packet;
    malformed.pop_back();
    expect_rejection([&] { stock.prepare(malformed, original.version); }, "Truncated pose was accepted");
    const auto non_finite = sweep_packet(std::numeric_limits<double>::quiet_NaN());
    expect_rejection([&] { stock.prepare(non_finite, original.version); }, "NaN pose was accepted");
    same_state(stock, original);

    const auto discarded = stock.prepare(packet, original.version);
    same_state(stock, original);
    check(stock.solid_at(left, original.version), "Prepared cut became visible before commit");
    check(stock.discard(discarded), "Discard failed for pending transaction");
    check(!stock.discard(discarded), "Discard must be idempotent");
    expect_rejection([&] { stock.commit(discarded, original.version); }, "Discarded transaction was committed");
    same_state(stock, original);

    const auto accepted = stock.prepare(packet, original.version);
    expect_rejection([&] { stock.prepare(packet, original.version); }, "Pending transaction admitted another writer");
    expect_rejection([&] { stock.commit(accepted, original.version + 1); }, "Version conflict committed material");
    bo::Stock other(grid, base, backend);
    const auto other_before = other.snapshot();
    const auto other_pending = other.prepare(packet, other_before.version);
    expect_rejection([&] { other.commit(accepted, other_before.version); }, "Foreign transaction was committed");
    same_state(other, other_before);
    check(other.discard(other_pending), "Foreign rejection expired an unrelated pending cut");
    same_state(stock, original);
    const auto delta = stock.commit(accepted, original.version);
    check(delta.version == original.version + 1 && delta.removed == 2, "Incorrect committed version or removal count");
    const auto duplicate = stock.commit(accepted, original.version);
    check(duplicate.version == delta.version && duplicate.removed == delta.removed &&
        *duplicate.records == *delta.records, "Duplicate commit did not replay its original result");
    check(std::ranges::find(*delta.dirty, bo::Chunk{0, 0, 0}) != delta.dirty->end() &&
        std::ranges::find(*delta.dirty, bo::Chunk{1, 0, 0}) != delta.dirty->end(), "Dirty queue lost a changed chunk");
    check(!stock.solid_at(left, delta.version) && !stock.solid_at(right, delta.version) &&
        stock.solid_at(untouched, delta.version) && stock.remaining() == 1, "Incorrect remaining geometry");
    expect_rejection([&] { stock.solid_at(left, original.version); }, "Stale material query was accepted");
    expect_rejection([&] { stock.prepare(packet, original.version); }, "Stale preparation was accepted");

    const auto repeated = stock.prepare(packet, delta.version);
    const auto no_change = stock.commit(repeated, delta.version);
    check(no_change.removed == 0 && no_change.records->empty() && no_change.dirty->empty() &&
        stock.remaining() == 1, "Repeat sweep reported removal twice");
}

void test_restore(bo::Backend backend) {
    const auto base = base_words();
    const auto packet = sweep_packet();
    bo::Stock stock(grid, base, backend);
    const auto uncut = stock.snapshot();
    const auto pending = stock.prepare(packet, uncut.version);
    stock.commit(pending, uncut.version);
    const auto cut = stock.snapshot();

    bo::Stock restored(grid, base, backend);
    restored.restore(cut, restored.version());
    const auto roundtrip = restored.snapshot();
    check(roundtrip.grid == cut.grid && roundtrip.base_signature == cut.base_signature &&
        roundtrip.remaining == cut.remaining && roundtrip.removed == cut.removed, "Saved material failed to restore");
    check(!restored.solid_at(left, roundtrip.version) && restored.solid_at(untouched, roundtrip.version),
        "Restored queries did not match saved stock");

    auto invalid = cut;
    invalid.removed[3] |= 1U << 6;
    expect_rejection([&] { stock.restore(invalid, cut.version); }, "Snapshot removed stock absent from original geometry");
    invalid = cut;
    invalid.remaining += 1;
    expect_rejection([&] { stock.restore(invalid, cut.version); }, "Snapshot with corrupt remaining count was accepted");
    expect_rejection([&] { stock.restore(uncut, uncut.version); }, "Restore with stale expected version was accepted");
    same_state(stock, cut);

    auto changed_base = base;
    changed_base[record_words + 3] = 2;
    bo::Stock other(grid, changed_base, backend);
    const auto other_before = other.snapshot();
    expect_rejection([&] { other.restore(cut, other_before.version); }, "Snapshot was applied to a different base geometry");
    same_state(other, other_before);

    const auto in_flight = stock.prepare(packet, cut.version);
    stock.restore(uncut, cut.version);
    check(stock.version() == cut.version + 1 && stock.remaining() == 3 &&
        stock.solid_at(left, stock.version()) && stock.solid_at(right, stock.version()),
        "Baseline was not restored");
    expect_rejection([&] { stock.commit(in_flight, cut.version); }, "Restore did not expire the previously prepared cut");
    expect_rejection([&] { stock.commit(pending, uncut.version); }, "Restore did not expire a pre-restore commit token");
}

} // namespace

int main(int argc, char** argv) {
    if (argc > 2) return 2;
    auto backend = bo::Backend::cpu;
    if (argc == 2) {
        const std::string_view mode(argv[1]);
        if (mode == "--cuda") backend = bo::Backend::cuda;
        else if (mode == "--cuda-block") backend = bo::Backend::cuda_block;
        else return 2;
    }
    try {
        test_transactions(backend);
        test_restore(backend);
        std::cout << "Stock transaction, material queries and restore checks passed\n";
        return 0;
    } catch (const std::exception& failure) {
        std::cerr << "Stock verification failed: " << failure.what() << '\n';
        return 1;
    }
}
