"""验证 DMU75 物理时间连续材料事务，不依赖浏览器或姿态采样。"""

import argparse
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from math import sqrt
from pathlib import Path
import sys

helpers_spec = spec_from_file_location('bo_fixed_tests', Path(__file__).with_name('check-h32-stock-binding.py'))
helpers = module_from_spec(helpers_spec)
helpers_spec.loader.exec_module(helpers)


def run_windows(bo, grid, points, backend, tool, make_motion, spans):
    stock = bo.Stock(grid, helpers.stock_bytes(grid.side, points), backend, timings=True)
    counts = []
    for version, (a, b) in enumerate(spans):
        before = helpers.signature(stock.snapshot())
        token = stock.prepare_dmu75(make_motion(a, b), tool, bo.SweepBudget(), version)
        assert helpers.signature(stock.snapshot()) == before
        delta = stock.commit(token, version)
        assert delta.version == version + 1 and delta.timing['transactionId'] == token
        assert stock.commit(token, version).records == delta.records
        counts.append(delta.removed)
    return stock, counts


def check_path(bo, backend, mode, side):
    tool = bo.FixedTool(bo.FixedShape.flat, 4, .24)
    if mode == bo.Dmu75Mode.part_axis_linear:
        grid = bo.Grid([15, 15, 1], side, [-3.75, -3.75, -.25], .5)
        points = [(1, 8, 0), (7, 13, 0), (13, 8, 0), (7, 1, 0)]

        def make_motion(begin, end):
            return bo.Dmu75Sweep([0, 0, 0], [0, 0, 0], 90, 90, -80, 80, 30, 5, 2, begin, end, mode)
    else:
        grid = bo.Grid([15, 15, 1], side, [-3.75, -3.75, .75], .5)
        points = [(7, 13, 0), (13, 7, 0), (7, 1, 0), (1, 7, 0)]

        def make_motion(begin, end):
            # A=0 时机床固定点逆变换只剩绕 C 的反向圆周；轴向仍为 +Z。
            return bo.Dmu75Sweep([3, 0, 0], [3, 0, 0], 0, 0, -90, 90, 30, 5, 2, begin, end, mode)

    def run(spans):
        return run_windows(bo, grid, points, backend, tool, make_motion, spans)

    complete, counts = run([(0, 5)])
    assert counts == [3] and complete.remaining == 1 and complete.solid_at(points[3], 1)
    assert all(not complete.solid_at(p, 1) for p in points[:3])
    split, counts = run([(0, .8), (.8, 5)])
    assert counts == [1, 2] and split.snapshot().removed == complete.snapshot().removed
    ends, counts = run([(0, 0), (5, 5)])
    assert counts == [1, 1] and ends.solid_at(points[1], 2)
    dwell, counts = run([(3, 5)])
    assert counts == [1] and not dwell.solid_at(points[2], 1) and dwell.solid_at(points[1], 1)

    receipt = complete.snapshot()
    invalid = bo.Dmu75Sweep([0, 0, 0], [0, 0, 0], 0, 0, 0, 0, 30, 1, 1, 0, 1, bo.Dmu75Mode.part_tool_vector)
    # 未实现的向量插补不能隐式改用 A/C 线性路径。
    try:
        pending = complete.prepare_dmu75(invalid, tool, bo.SweepBudget(), receipt.version)
    except (RuntimeError, ValueError):
        pass
    else:
        complete.discard(pending)
        raise AssertionError('unsupported vector interpolation accepted')
    assert helpers.signature(complete.snapshot()) == helpers.signature(receipt)
    return receipt.removed


def check_unresolved_retry(bo, backend):
    coord = sqrt(4.5)
    grid = bo.Grid([1, 1, 1], 8, [coord - .25, coord - .25, .75], .5)
    stock = bo.Stock(grid, helpers.stock_bytes(8, [(0, 0, 0)]), backend)
    tool = bo.FixedTool(bo.FixedShape.flat, 3, .24)
    sweep = bo.Dmu75Sweep([3, 0, 0], [3, 0, 0], 0, 0, -90, 90, 30, 2, 2, 0, 2)
    far = bo.Dmu75Sweep([8, 0, 0], [8, 0, 0], 0, 0, 0, 0, 30, 2, 0, 0, 2)
    token = stock.prepare_dmu75(far, tool, bo.SweepBudget(), 0)
    confirmed = stock.commit(token, 0)
    assert confirmed.removed == 0
    snapshot = helpers.signature(stock.snapshot())
    # 体素在四分之一处能被切到，首轮端点和中点均未命中。
    helpers.rejected(lambda: stock.prepare_dmu75(sweep, tool, bo.SweepBudget(nodes=1), 1), 'unresolved')
    assert helpers.signature(stock.snapshot()) == snapshot and stock.commit(token, 0).records == confirmed.records
    retry = stock.prepare_dmu75(sweep, tool, bo.SweepBudget(), 1)
    assert stock.commit(retry, 1).removed == 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('module', type=Path)
    parser.add_argument('backends', nargs='+')
    args = parser.parse_args()
    sys.path.insert(0, str(args.module.resolve()))
    import bo_native_hpc as bo
    results = {}
    for backend in args.backends:
        results[backend] = [(mode.name, side, check_path(bo, backend, mode, side))
                            for mode in (bo.Dmu75Mode.machine_linear, bo.Dmu75Mode.part_axis_linear)
                            for side in (8, 16, 32)]
        check_unresolved_retry(bo, backend)
    assert all(entries == next(iter(results.values())) for entries in results.values())
    print(json.dumps({backend: [dict(mode=mode, side=side, fullRemoved=3, splitRemoved=[1, 2],
                                    endpointRemoved=2, dwellRemoved=1, sha256=sha256(mask).hexdigest())
                                for mode, side, mask in entries] for backend, entries in results.items()}, indent=2))


if __name__ == '__main__':
    main()
