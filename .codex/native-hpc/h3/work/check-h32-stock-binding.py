"""从本地构建验证四刀型严格连续事务和 Python 表面。"""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys


def stock_bytes(side, points):
    chunks = {}
    for x, y, z in points:
        chunk = x // side, y // side, z // side
        words = chunks.setdefault(chunk, [0] * (side**3 // 32))
        bit = ((z % side) * side + y % side) * side + x % side
        words[bit // 32] |= 1 << (bit % 32)
    data = [n for c, ws in sorted(chunks.items(), key=lambda row: tuple(reversed(row[0]))) for n in (*c, *ws)]
    return struct.pack(f'<{len(data)}I', *data)


def signature(snapshot):
    return snapshot.version, snapshot.remaining, snapshot.removed, snapshot.base_signature


def rejected(call, text):
    try:
        call()
    except (RuntimeError, ValueError) as error:
        assert text in str(error), error
    else:
        raise AssertionError(f'expected failure: {text}')


def fixture(bo, backend, side):
    length = side + 2
    points = [(side - 1, 0, 0), (side, 0, 0), (side + 1, 0, 0)]
    stock = bo.Stock(bo.Grid([length, 2, 2], side, [-side, 0, 0], 1), stock_bytes(side, points), backend, timings=True)
    zero = bo.FixedSweep([0, .5, 0], [0, 0, 0], [0, 0, 1])
    axis = [0, 0, 1]
    # 三个占用中心在刀轴径向上的距离是 .5, .5, 1.5 mm。
    # 球头和锥球在该高度采用有限球冠；圆角刀在轴向 .5 是柱段。
    budget = bo.SweepBudget()
    profiles = [bo.FixedTool(bo.FixedShape.flat, 1, .6), bo.FixedTool(bo.FixedShape.ball, 1, .7),
                bo.FixedTool(bo.FixedShape.bull, 1, .65, .25),
                bo.FixedTool(bo.FixedShape.taper_ball, 2, .75, 0, .3, .6, .75)]
    original = stock.snapshot()
    entries = []
    for tool in profiles:
        version = stock.version
        start = signature(stock.snapshot())
        rejected(lambda: stock.prepare_fixed(zero, tool, budget, version + 1), 'version conflict')
        pending = stock.prepare_fixed(zero, tool, budget, version)
        assert signature(stock.snapshot()) == start
        rejected(lambda: stock.prepare_fixed(zero, tool, budget, version), 'already pending')
        assert stock.discard(pending) and not stock.discard(pending)
        token = stock.prepare_fixed(zero, tool, budget, version)
        delta = stock.commit(token, version)
        assert delta.version == version + 1 and delta.removed == 2 and delta.records
        assert stock.snapshot().removed == delta.records and stock.remaining == 1
        assert all(not stock.solid_at(p, stock.version) for p in points[:2])
        assert stock.solid_at(points[2], stock.version)
        assert stock.commit(token, version).records == delta.records
        assert [0, 0, 0] in delta.dirty and [1, 0, 0] in delta.dirty
        assert delta.timing['transactionId'] == token
        entries.append((side, tool.shape.name, delta.removed, delta.records))
        stock.restore(original, stock.version)
        assert stock.remaining == 3 and not stock.snapshot().removed

    # R=.5 的相切精确落在占用中心；严格事务必须拒绝该未决而不污染已确认回执。
    version = stock.version
    far = bo.FixedSweep([0, 9.5, 0], [0, 0, 0], axis)
    token = stock.prepare_fixed(far, profiles[0], budget, version)
    confirmed = stock.commit(token, version)
    assert confirmed.removed == 0
    start = signature(stock.snapshot())
    rejected(lambda: stock.prepare_fixed(zero, bo.FixedTool(bo.FixedShape.flat, 1, .5), budget, stock.version), 'unresolved')
    assert signature(stock.snapshot()) == start
    assert stock.commit(token, version).records == confirmed.records
    retry_version = stock.version
    assert stock.commit(stock.prepare_fixed(zero, profiles[0], budget, retry_version), retry_version).removed == 2
    return entries


def failure_cases(bo, backend):
    axis = [0, 0, 1]
    motion = bo.FixedSweep([-9, 0, 0], [18, 0, .4], axis)
    tool = bo.FixedTool(bo.FixedShape.bull, 4, 2, 1)
    # (7.5, 1.7, .8) 是独立参照所使用的受限圆角区间案例。
    grid = bo.Grid([1, 1, 1], 8, [7, 1.2, .3], 1)
    stock = bo.Stock(grid, stock_bytes(8, [(0, 0, 0)]), backend)
    start = signature(stock.snapshot())
    rejected(lambda: stock.prepare_fixed(motion, tool, bo.SweepBudget(nodes=1), 0), 'unresolved')
    assert signature(stock.snapshot()) == start
    bad = bo.Stock(bo.Grid([2, 2, 2], 8, [999999, 0, 0], 1), b'', backend)
    rejected(lambda: bad.prepare_fixed(motion, tool, bo.SweepBudget(), 0), 'domain')
    assert bad.version == 0 and bad.remaining == 0


def bridge_and_partition(bo, backend):
    grid = bo.Grid([13, 2, 1], 8, [-4.25, -.25, 0], .5)
    points = [(4, 0, 0), (8, 0, 0), (12, 0, 0), (8, 1, 0)]
    base = stock_bytes(8, points)
    cutter = bo.FixedTool(bo.FixedShape.flat, 1, .24)
    budget = bo.SweepBudget()
    tip0, travel, axis = [-2, 0, 0], [4, 0, 0], [0, 0, 1]

    def run(windows):
        stock = bo.Stock(grid, base, backend)
        counts = []
        for version, (a, b) in enumerate(windows):
            motion = bo.FixedSweep(tip0, travel, axis, a, b)
            delta = stock.commit(stock.prepare_fixed(motion, cutter, budget, version), version)
            counts.append(delta.removed)
        return stock, counts

    complete, counts = run([(0, 1)])
    assert counts == [3] and complete.remaining == 1
    partition, counts = run([(0, .375), (.375, 1)])
    assert counts == [1, 2] and partition.snapshot().removed == complete.snapshot().removed
    endpoints, counts = run([(0, 0), (1, 1)])
    assert counts == [1, 1] and endpoints.solid_at(points[1], 2)
    assert not complete.solid_at(points[1], 1) and complete.solid_at(points[3], 1)
    return complete.snapshot().removed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('module', type=Path)
    parser.add_argument('backends', nargs='+')
    args = parser.parse_args()
    sys.path.insert(0, str(args.module.resolve()))
    import bo_native_hpc as bo
    results = {}
    bridges = {}
    for backend in args.backends:
        results[backend] = [row for side in (8, 16, 32) for row in fixture(bo, backend, side)]
        failure_cases(bo, backend)
        bridges[backend] = bridge_and_partition(bo, backend)
    assert all(entries == next(iter(results.values())) for entries in results.values())
    assert all(mask == next(iter(bridges.values())) for mask in bridges.values())
    report = {backend: [dict(side=side, shape=shape, removed=removed, sha256=sha256(delta).hexdigest())
                        for side, shape, removed, delta in entries] +
                       [dict(case='bridge-and-partition', removed=3, endpointRemoved=2, splitRemoved=[1, 2],
                             sha256=sha256(bridges[backend]).hexdigest())] for backend, entries in results.items()}
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
