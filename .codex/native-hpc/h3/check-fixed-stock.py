"""2026-12-07 Codex：验证固定轴连续扫掠的原生材料事务和独立中心位图。"""

import argparse
from base64 import b64encode
from dataclasses import asdict, dataclass
from fractions import Fraction as F
from functools import lru_cache
from hashlib import sha256
import importlib.util
from itertools import product
import json
from pathlib import Path
from statistics import median
import struct
import sys
from time import perf_counter_ns


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
TOOLS = {
    "flat": (3.75, 1.25),
    "ball": (3.75, 1.25),
    "bull": (3.75, 1.75, .625),
    "taper_ball": (3.75, 1.25, 0., .5, 1., .75),
}
TIP = (-6., -.25, -1.)
TRAVEL = (12., 0., 0.)
AXIS = (0., 0., 1.)
FULL = (0., 1.)
SPLIT = .375


@dataclass(frozen=True)
class Grid:
    size: tuple[int, int, int]
    side: int
    origin: tuple[float, float, float]
    step: float

    def point(self, cell):
        return tuple(o + (i + .5) * self.step for o, i in zip(self.origin, cell))

    def native(self, bo):
        return bo.Grid(self.size, self.side, self.origin, self.step)


def u32_records(grid, cells):
    side = grid.side
    words = side**3 // 32
    rows = {}
    for x, y, z in cells:
        chunk = (x // side, y // side, z // side)
        row = rows.setdefault(chunk, [0] * words)
        bit = ((z % side) * side + y % side) * side + x % side
        row[bit // 32] |= 1 << (bit % 32)
    pack = struct.Struct(f"<{3 + words}I").pack
    return b"".join(pack(*chunk, *rows[chunk]) for chunk in sorted(rows, key=lambda p: p[::-1]))


def expected_dirty(grid, cells):
    side = grid.side
    touched = set()
    for cell in cells:
        axes = []
        for n, size in zip(cell, grid.size):
            chunk = n // side
            indices = [chunk]
            if n % side == 0 and chunk:
                indices.append(chunk - 1)
            if n % side == side - 1 and (chunk + 1) * side < size:
                indices.append(chunk + 1)
            axes.append(indices)
        touched.update(product(*axes))
    return sorted(touched)


@lru_cache(None)
def exact_slice(name, h, d2):
    # 横向扫描在各轴向高度上是圆盘扫过线段；只比较有理量，不查询原生分类器。
    length, radius, *parameters = map(F, TOOLS[name])
    if not 0 <= h <= length:
        return False
    if name == "bull" and h < parameters[0]:
        corner = parameters[0]
        shoulder = radius - corner
        radicand = h * (2 * corner - h)
        difference = d2 - shoulder**2 - radicand
        return difference <= 0 or difference**2 <= 4 * shoulder**2 * radicand
    if name == "ball" and h <= radius:
        return d2 <= h * (2 * radius - h)
    if name == "taper_ball":
        _, join, join_radius, slope = parameters
        if h <= join and d2 <= h * (2 * radius - h):
            return True
        return h >= join and d2 <= (join_radius + slope * (h - join))**2
    return d2 <= radius**2


def exact_slot(grid, cells, name, window):
    lo, hi = (F(TIP[0]) + F(t) * F(TRAVEL[0]) for t in window)
    xx, yy, zz = (tuple(F(o) + F(2 * i + 1, 2) * F(grid.step) for i in range(n))
                  for o, n in zip(grid.origin, grid.size))
    x2 = [max(lo - x, x - hi, F(0))**2 for x in xx]
    y2 = [(y - F(TIP[1]))**2 for y in yy]
    h = [z - F(TIP[2]) for z in zz]
    d2 = [[dx + dy for dy in y2] for dx in x2]
    return {(x, y, z) for x, y, z in cells if exact_slice(name, h[z], d2[x][y])}


def receipt(delta):
    return (delta.version, delta.removed, delta.records, [tuple(p) for p in delta.dirty])


def snapshot_state(stock):
    snap = stock.snapshot()
    return (snap.version, snap.remaining, snap.removed, snap.base_signature)


def sha(raw):
    return sha256(raw).hexdigest()


def rejected(exc_type, phrase, call):
    try:
        call()
    except exc_type as exc:
        assert phrase in str(exc), (phrase, str(exc))
        return str(exc)
    raise AssertionError(f"expected rejection: {phrase}")


def commit_expected(stock, version, token, grid, cells):
    expected = (version + 1, len(cells), u32_records(grid, cells), expected_dirty(grid, cells))
    delta = stock.commit(token, version)
    assert receipt(delta) == expected, (grid.side, version, delta.removed, len(cells))
    assert receipt(stock.commit(token, version)) == expected, "idempotent receipt changed"
    assert stock.version == version + 1
    records, timing = delta.profiled_records()
    assert records == expected[2] and timing is not None
    return {"version": delta.version, "removed": delta.removed, "removedSha256": sha(records),
            "dirtyChunks": expected[3], "timing": dict(timing)}


def slot_fixture(bo, modes, grid, cells, initial, name):
    tool = bo.FixedTool(getattr(bo.FixedShape, name), *TOOLS[name])
    budget = bo.SweepBudget()
    sweep = bo.FixedSweep(TIP, TRAVEL, AXIS, *FULL)
    early = bo.FixedSweep(TIP, TRAVEL, AXIS, 0., SPLIT)
    late = bo.FixedSweep(TIP, TRAVEL, AXIS, SPLIT, 1.)
    hits = exact_slot(grid, cells, name, FULL)
    first = exact_slot(grid, cells, name, (0., SPLIT))
    last = exact_slot(grid, cells, name, (SPLIT, 1.))
    assert hits == first | last and first & last and first - last and last - first
    assert 0 < len(hits) < len(cells)
    mask = u32_records(grid, hits)
    output = {"expectedRemoved": len(hits), "expectedMaskSha256": sha(mask),
              "expectedSplitRemoved": [len(first), len(last - first)], "backends": {}}
    for backend in modes:
        stock = bo.Stock(grid.native(bo), initial, backend, timings=True)
        initial_snapshot = stock.snapshot()
        token = stock.prepare_fixed(sweep, tool, budget, 0)
        assert snapshot_state(stock) == (0, len(cells), b"", initial_snapshot.base_signature)
        assert all(stock.solid_at(p, 0) == occupied for p, occupied in
                   ((next(iter(hits)), True), (next(iter(cells - hits)), True), ((-1, 0, 0), False)))
        whole_result = commit_expected(stock, 0, token, grid, hits)
        snap = stock.snapshot()
        assert (snap.removed, snap.remaining) == (mask, len(cells) - len(hits))
        assert not stock.solid_at(next(iter(hits)), 1) and stock.solid_at(next(iter(cells - hits)), 1)

        split_stock = bo.Stock(grid.native(bo), initial, backend, timings=True)
        split_results = []
        for index, motion, expected in ((0, early, first), (1, late, last - first)):
            token = split_stock.prepare_fixed(motion, tool, budget, index)
            split_results.append(commit_expected(split_stock, index, token, grid, expected))
        assert snapshot_state(split_stock) == (2, snap.remaining, mask, snap.base_signature)
        split_stock.restore(initial_snapshot, 2)
        assert snapshot_state(split_stock) == (3, len(cells), b"", snap.base_signature)
        replay = bo.Snapshot(grid.native(bo), snap.base_signature, snap.version, snap.remaining, snap.removed)
        split_stock.restore(replay, 3)
        assert snapshot_state(split_stock) == (4, snap.remaining, mask, snap.base_signature)
        rejected(RuntimeError, "version conflict", lambda: split_stock.prepare_fixed(sweep, tool, budget, 3))
        no_repeat = split_stock.prepare_fixed(sweep, tool, budget, 4)
        repeat_result = commit_expected(split_stock, 4, no_repeat, grid, set())
        assert snapshot_state(split_stock) == (5, snap.remaining, mask, snap.base_signature)

        output["backends"][backend] = {"whole": whole_result, "split": split_results,
                                       "restoredReplay": repeat_result, "initialSignature": snap.base_signature}
    return output


def oracle_module():
    spec = importlib.util.spec_from_file_location("fixed_axis_oracle", HERE / "fixed-axis-oracle.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def strict_fixture(bo, modes):
    # 在只含两个中心的毛坯中放入一个可证命中点和一个单节点预算耗尽的命中点。
    grid = Grid((1, 3, 1), 8, (7.25, .45, .55), .5)
    cells = {(0, 0, 0), (0, 2, 0)}
    initial = u32_records(grid, cells)
    tip, travel = (0., 0., 0.), (18., 0., .4)
    oracle = oracle_module()
    exact = {p for p in cells if oracle.reference(oracle.Case(oracle.TOOLS[2], tip, travel, AXIS, grid.point(p)))}
    assert exact == cells
    tool = bo.FixedTool(bo.FixedShape.bull, *oracle.TOOLS[2][1:])
    motion = bo.FixedSweep(tip, travel, AXIS)
    default = bo.SweepBudget()
    short = bo.SweepBudget(nodes=1)
    off = bo.FixedSweep((100., 100., 100.), (1., 1., 1.), AXIS)
    result = {"grid": asdict(grid), "initialBase64": b64encode(initial).decode("ascii"), "tip": tip, "travel": travel,
              "axis": AXIS, "window": FULL, "tool": oracle.TOOLS[2], "limitedNodes": 1, "exactHits": sorted(exact),
              "offStockTip": (100., 100., 100.), "offStockTravel": (1., 1., 1.), "backends": {}}
    for backend in modes:
        stock = bo.Stock(grid.native(bo), initial, backend, timings=True)
        off_id = stock.prepare_fixed(off, tool, default, 0)
        off_receipt = stock.commit(off_id, 0)
        assert receipt(off_receipt) == (1, 0, b"", [])
        before = snapshot_state(stock)
        assert before[:3] == (1, len(cells), b"")
        message = rejected(ValueError, "unresolved occupied centers", lambda: stock.prepare_fixed(motion, tool, short, 1))
        assert snapshot_state(stock) == before and all(stock.solid_at(p, 1) for p in cells)
        assert receipt(stock.commit(off_id, 0)) == receipt(off_receipt)
        retry = stock.prepare_fixed(motion, tool, default, 1)
        assert stock.discard(retry) and not stock.discard(retry)
        assert snapshot_state(stock) == before
        rejected(RuntimeError, "unknown stock transaction", lambda: stock.commit(retry, 1))
        retried = stock.prepare_fixed(motion, tool, default, 1)
        final = commit_expected(stock, 1, retried, grid, exact)
        assert snapshot_state(stock)[:3] == (2, 0, u32_records(grid, exact))
        result["backends"][backend] = {"offStock": dict(off_receipt.timing), "rejection": message,
                                      "beforeRetryVersion": before[0], "discardKeepsOccupancy": True, "retry": final}
    return result


def benchmark(bo, modes, grid, initial, warm, fixtures):
    # 提交计时不含建库、内部计时埋点、快照、字节打包及预期位图运算。
    results = {}
    for name, args in TOOLS.items():
        tool = bo.FixedTool(getattr(bo.FixedShape, name), *args)
        sweep = bo.FixedSweep(TIP, TRAVEL, AXIS)
        budget = bo.SweepBudget()
        samples = {backend: [] for backend in modes}
        for rep in range(warm + 1):
            for backend in (modes if rep % 2 == 0 else modes[::-1]):
                stock = bo.Stock(grid.native(bo), initial, backend)
                start = perf_counter_ns()
                token = stock.prepare_fixed(sweep, tool, budget, 0)
                prepared = perf_counter_ns()
                delta = stock.commit(token, 0)
                done = perf_counter_ns()
                assert delta.timing is None and delta.removed == fixtures[name]["expectedRemoved"]
                assert sha(delta.records) == fixtures[name]["expectedMaskSha256"]
                samples[backend].append({"prepareMs": (prepared - start) / 1e6, "commitMs": (done - prepared) / 1e6,
                                         "prepareCommitMs": (done - start) / 1e6})
        results[name] = {backend: {"samples": rows, "warmMedianMs": median(row["prepareCommitMs"] for row in rows[1:])}
                         for backend, rows in samples.items()}
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("module_dir", type=lambda p: Path(p).resolve())
    parser.add_argument("output", type=lambda p: Path(p).resolve())
    parser.add_argument("--cuda", action="store_true", help="明确启用 CUDA；运行前独占 GPU 测量时段")
    parser.add_argument("--warm", type=int, default=5)
    args = parser.parse_args()
    if (not __debug__ or Path.cwd().resolve() != ROOT or not args.module_dir.is_relative_to(HERE / "build")
            or not args.output.is_relative_to(HERE / "raw") or args.output.exists() or args.warm < 1):
        parser.error("需开启断言、在工作区运行、选用 H3 build 和新 raw 路径，且 warm >= 1")
    sys.path.insert(0, str(args.module_dir))
    import bo_native_hpc as bo
    module = Path(bo.__file__).resolve()
    assert module.parent == args.module_dir
    modes = ["native-cpu", "native-cuda", "native-cuda-block"] if args.cuda else ["native-cpu"]
    size = (41, 19, 17)
    cells = {(x, y, z) for x, y, z in product(*(range(n) for n in size))
             if (x + 3 * y + 7 * z) % 11 != 0 and not (13 <= x < 23 and 7 <= y < 12 and 5 <= z < 9)}
    output = {"modes": modes, "module": str(module), "moduleSha256": sha(module.read_bytes()),
              "runnerSha256": sha(Path(__file__).read_bytes()), "hardware": bo.capabilities() if args.cuda else None,
              "tip": TIP, "travel": TRAVEL, "axis": AXIS, "window": FULL, "split": SPLIT, "tools": TOOLS,
              "sweepBudget": dict(nodes=bo.SweepBudget().nodes, depth=bo.SweepBudget().depth,
                                  minWidth=bo.SweepBudget().min_width), "grids": {}}
    if args.cuda:
        assert output["hardware"]["cuda"]
    for side in (8, 16, 32):
        grid = Grid(size, side, (-10.125, -4.875, -3.875), .5)
        initial = u32_records(grid, cells)
        fixtures = {name: slot_fixture(bo, modes, grid, cells, initial, name) for name in TOOLS}
        output["grids"][side] = {"grid": asdict(grid), "initialCells": len(cells), "initialSha256": sha(initial),
                                  "initialBase64": b64encode(initial).decode("ascii"), "fixtures": fixtures}
        if side == 16:
            output["isolatedTiming"] = {"side": side, "warm": args.warm,
                                        "results": benchmark(bo, modes, grid, initial, args.warm, fixtures)}
        print(f"side={side}: {len(cells)} initial, expected hits " +
              str({name: fixture["expectedRemoved"] for name, fixture in fixtures.items()}), flush=True)
    output["strictUncertainty"] = strict_fixture(bo, modes)
    with args.output.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(output, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(f"Verified {len(modes)} backends, 4 cutters, 3 brick sides and strict recovery: {args.output}")


if __name__ == "__main__":
    main()
