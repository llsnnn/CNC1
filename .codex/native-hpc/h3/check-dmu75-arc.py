"""2026-12-07 Codex: DMU75 纯 C 扫掠的独立圆弧位图、版本与耗时对照。"""

import argparse
from fractions import Fraction
from hashlib import sha256
from itertools import product
import json
from math import isqrt
from pathlib import Path
import runpy
from statistics import median
import sys
from time import perf_counter_ns


HERE = Path(__file__).resolve().parent
HELPERS = runpy.run_path(str(HERE / "check-fixed-stock.py"))
RADIUS = 3.01
SCALE = 10**48


def arc_distance2(x, y):
    """半圆 `x >= 0`：最近点位于同角度径向或最近端点。"""
    r = Fraction(RADIUS)
    if x < 0:
        d2 = x*x + (abs(y)-r)**2
        return d2, d2
    radial2 = x*x + y*y
    n = isqrt(radial2.numerator * SCALE**2 // radial2.denominator)
    lo, hi = Fraction(n, SCALE)-r, Fraction(n+1, SCALE)-r
    return (min(lo*lo, hi*hi) if lo*hi > 0 else 0), max(lo*lo, hi*hi)


def masks(grid, cells, name):
    expected = set()
    for cell in cells:
        x, y, z = map(Fraction, grid.point(cell))
        lo, hi = arc_distance2(x, y)
        lower = HELPERS["exact_slice"](name, z, lo)
        upper = HELPERS["exact_slice"](name, z, hi)
        assert lower == upper, (name, cell, "independent bound unresolved")
        if upper:
            expected.add(cell)
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("module", type=lambda p: Path(p).resolve())
    parser.add_argument("output", type=lambda p: Path(p).resolve())
    parser.add_argument("--warm", type=int, default=5)
    args = parser.parse_args()
    if Path.cwd() != HERE.parents[2] or args.warm < 1 or args.output.parent != HERE / "raw":
        parser.error("require workspace root, positive warm count, and a raw output file")
    sys.path.insert(0, str(args.module))
    import bo_native_hpc as bo

    grid = HELPERS["Grid"]((29, 29, 14), 16, (-4.15, -4.15, -.30), .29)
    cells = tuple(product(*(range(n) for n in grid.size)))
    initial = HELPERS["u32_records"](grid, cells)
    tip = (RADIUS, 0., 0.)
    duration = 5.
    active = 2.
    modes = ["native-cpu", "native-cuda"]
    assert bo.capabilities()["cuda"]

    def window(a, b):
        return bo.Dmu75Sweep(tip, tip, 0., 0., -90., 90., 30., duration, active,
                            a, b, bo.Dmu75Mode.machine_linear)

    complete = window(0., duration)
    report = {"moduleSha256": sha256(Path(bo.__file__).read_bytes()).hexdigest(),
              "runnerSha256": sha256(Path(__file__).read_bytes()).hexdigest(),
              "fixedOracleHelpersSha256": sha256((HERE / "check-fixed-stock.py").read_bytes()).hexdigest(),
              "capabilities": bo.capabilities(), "centers": len(cells),
              "initialSha256": sha256(initial).hexdigest(), "warm": args.warm,
              "grid": dict(size=grid.size, side=grid.side, origin=grid.origin, step=grid.step),
              "arcRadius": RADIUS, "duration": duration, "motionSeconds": active,
              "anglesDegrees": [-90., 90.], "tools": {}}

    for name, geometry in HELPERS["TOOLS"].items():
        expected = masks(grid, cells, name)
        target = HELPERS["u32_records"](grid, expected)
        tool = bo.FixedTool(getattr(bo.FixedShape, name), *geometry)
        budget = bo.SweepBudget()
        samples = {mode: [] for mode in modes}
        for i in range(args.warm + 1):
            for mode in (modes if i % 2 == 0 else reversed(modes)):
                stock = bo.Stock(grid.native(bo), initial, mode)
                start = perf_counter_ns()
                token = stock.prepare_dmu75(complete, tool, budget, 0)
                prepared = perf_counter_ns()
                delta = stock.commit(token, 0)
                end = perf_counter_ns()
                samples[mode].append({"prepareMs": (prepared-start)/1e6,
                                      "commitMs": (end-prepared)/1e6,
                                      "prepareCommitMs": (end-start)/1e6})
                assert delta.version == 1 and delta.removed == len(expected) and delta.records == target
                assert stock.snapshot().removed == target and stock.remaining == len(cells) - len(expected)

        for mode in modes:
            split = bo.Stock(grid.native(bo), initial, mode)
            total = 0
            for v, span in enumerate(((0., 1.), (1., duration))):
                token = split.prepare_dmu75(window(*span), tool, budget, v)
                total += split.commit(token, v).removed
            assert total == len(expected) and split.snapshot().removed == target
        medians = {mode: median(x["prepareCommitMs"] for x in rows[1:]) for mode, rows in samples.items()}
        report["tools"][name] = dict(geometry=geometry, removed=len(expected),
                                     bitmapSha256=sha256(target).hexdigest(),
                                     samples=samples, warmMedianMs=medians)
        print(name, len(expected), medians, flush=True)

    with args.output.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2)


if __name__ == "__main__":
    main()
