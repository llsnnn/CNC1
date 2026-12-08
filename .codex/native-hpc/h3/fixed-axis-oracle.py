"""2026-12-07 Codex：用精确有理多项式独立验证固定刀轴连续实验。"""

from collections import Counter, defaultdict
from dataclasses import dataclass
from fractions import Fraction as F
from functools import lru_cache
from hashlib import sha256
from itertools import product
import json
from math import cos, isqrt, radians, sin, tan
from pathlib import Path
import random
import subprocess
import sys


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
TOOLS = [(0, 5, 2, 0, 0, 0, 0), (1, 5, 2, 0, 0, 0, 0),
         (2, 5, 2, 1, 0, 0, 0), (3, 9, 5, 0, 2, 4, .75)]
NAMES = ["flat", "ball", "bull", "taper-ball"]


def trimmed(values):
    values = list(values)
    while len(values) > 1 and not values[-1]:
        values.pop()
    return tuple(values)


def add(a, b):
    return trimmed((a[i] if i < len(a) else 0) + (b[i] if i < len(b) else 0)
                   for i in range(max(len(a), len(b))))


def mult(a, b):
    units = [F(0)] * (len(a) + len(b) - 1)
    for i, x in enumerate(a):
        for j, y in enumerate(b):
            units[i + j] += x * y
    return trimmed(units)


def sub(a, b):
    return add(a, tuple(-x for x in b))


def square(a):
    return mult(a, a)


def value(poly, t):
    accumulator = F(0)
    for coeff in reversed(poly):
        accumulator = accumulator * t + coeff
    return accumulator


def remainder(a, b):
    while len(a) >= len(b) and a != (0,):
        factor = a[-1] / b[-1]
        a = sub(a, (0,) * (len(a) - len(b)) + tuple(factor * x for x in b))
    return a


def covers(poly, lo, hi):
    if value(poly, lo) <= 0 or value(poly, hi) <= 0:
        return True
    if lo == hi or len(poly) == 1:
        return False
    if len(poly) == 2:
        return False
    # 两端均正。Sturm 计数找闭段内部的任一实根，含偶重相切根。
    chain = [poly, tuple(poly[i] * i for i in range(1, len(poly)))]
    while (rest := remainder(*chain[-2:])) != (0,):
        chain.append(tuple(-x for x in rest))

    def variations(t):
        signs = [(x > 0) for p in chain if (x := value(p, t))]
        return sum(a != b for a, b in zip(signs, signs[1:]))

    return variations(lo) > variations(hi)


def clip(axial, levels, domain):
    a, b = axial[0], axial[1] if len(axial) > 1 else F(0)
    if not b:
        return domain if levels[0] <= a <= levels[1] else None
    x, y = sorted((level - a) / b for level in levels)
    lo, hi = max(domain[0], x), min(domain[1], y)
    return (lo, hi) if lo <= hi else None


@dataclass(frozen=True)
class Case:
    tool: tuple
    origin: tuple
    travel: tuple
    axis: tuple
    point: tuple
    window: tuple = (0, 1)
    nodes: int = 4096

    def packet(self):
        return " ".join(map(str, (*self.tool, *self.origin, *self.travel, *self.axis,
                                    *self.point, *self.window, self.nodes))) + "\n"


@lru_cache(maxsize=16384)
def reference_pieces(case):
    tool, origin, travel, axis, point = case.tool, case.origin, case.travel, case.axis, case.point
    shape, length, radius, corner, tangent_height, tangent_radius, taper = map(F, tool)
    radius2 = radius * radius
    axis2 = sum(F(x)**2 for x in axis)
    norm = F(isqrt(axis2.numerator), isqrt(axis2.denominator))
    assert norm**2 == axis2, "oracle input must have a rational unit axis"
    u = [F(x) / norm for x in axis]
    pos = tuple((F(p) - F(o), -F(v)) for p, o, v in zip(point, origin, travel))
    axial = (sum(x * a for x, (a, _) in zip(u, pos)), sum(x * b for x, (_, b) in zip(u, pos)))
    radial = sub(sum_poly(square(v) for v in pos), square(axial))
    circle = sub(radial, (radius2,))
    if shape == 0:
        parts = [((F(0), length), circle)]
    elif shape == 1:
        parts = [((F(0), radius), add(circle, square(sub(axial, (radius,))))), ((radius, length), circle)]
    elif shape == 2:
        a, b = axial
        shoulder = radius - corner
        radicand = sub((corner**2,), square((a - corner, b)))
        difference = sub(sub(radial, (shoulder**2,)), radicand)
        # 在 0 <= a(t) <= Rc 上，原式等价于 P<=0 或 P²-4·肩半径²·T<=0。
        parts = [((F(0), corner), difference),
                 ((F(0), corner), sub(square(difference), mult((4 * shoulder**2,), radicand))),
                 ((corner, length), circle)]
    else:
        cone = add((tangent_radius,), mult((taper,), sub(axial, (tangent_height,))))
        parts = [((F(0), tangent_height), add(circle, square(sub(axial, (radius,))))),
                 ((tangent_height, length), sub(radial, square(cone)))]
    return axial, parts


def sum_poly(polys):
    result = (F(0),)
    for poly in polys:
        result = add(result, poly)
    return result


def reference(case, window=None):
    axial, parts = reference_pieces(case)
    domain = tuple(map(F, case.window if window is None else window))
    return any(covers(poly, *bounded) for levels, poly in parts if (bounded := clip(axial, levels, domain)))


def make_cases():
    data = []
    rng = random.Random(20261207)
    same = (0, 0, 0)
    z_axis = (0, 0, 1)
    for tool in TOOLS:
        shape, length, radius, corner, tangent_height, tangent_radius, _ = tool
        join = corner if shape == 2 else tangent_height if shape == 3 else radius if shape == 1 else 0
        join_radius = tangent_radius if shape == 3 else radius
        for point in [(0, 0, 0), (0, 0, length), (0, 0, length + .125), (join_radius, 0, join),
                      (join_radius + .125, 0, join), (radius, 0, length), (0, 0, .125)]:
            data.append(("caps-joins-static", Case(tool, same, same, z_axis, point)))
        for travel, point in [((16, 0, 0), (8, radius, length)), ((0, 0, 16), (0, 0, 7)),
                              ((8, 2, 8), (3.125, 1, 4)), ((-.00000011920928955078125, 0, .0625), (0, 0, 0)),
                              ((0, 0, -8), (0, 0, -6))]:
            data.append(("special-motion", Case(tool, same, travel, z_axis, point)))
        for center in [(8, 0, 1), (8, radius + .125, length), (7.5, 0, length + .125)]:
            data.append(("zero-width", Case(tool, same, (16, 0, 0), z_axis, center, (.5, .5))))
        origin = (999_988, -999_988, 900_000)
        for offset in [(7.5, .125, 1.5), (8, radius, length), (8, radius + .125, length + .125)]:
            point = tuple(a + b for a, b in zip(origin, offset))
            data.append(("near-coordinate-limit", Case(tool, origin, (16, 0, 0), z_axis, point)))
        for _ in range(180):
            axis = rng.choice([z_axis, (0, .75, 1), (1, 1, .5), (0, -.75, -1), (-1, 0, 0)])
            origin = tuple(rng.randrange(-16, 16) / 4 for _ in range(3))
            travel = tuple(rng.randrange(-40, 41) / 4 for _ in range(3))
            point = tuple(rng.randrange(-32, 33) / 4 for _ in range(3))
            split = rng.randrange(1, 32) / 32
            data.extend(("random-tilt-split", Case(tool, origin, travel, axis, point, window))
                        for window in [(0, 1), (0, split), (split, 1)])
            reverse_origin = tuple(a + b for a, b in zip(origin, travel))
            data.append(("random-reverse", Case(tool, reverse_origin, tuple(-x for x in travel), axis, point)))
    data.append(("node-budget", Case(TOOLS[2], same, (18, 0, .4), z_axis, (7.5, 1.7, .8), nodes=1)))
    return data


def run_cases(binary, raw):
    data = make_cases()
    cases = "".join(case.packet() for _, case in data)
    (raw / "fixed-axis-cases.txt").write_text(cases, encoding="ascii", newline="\n")
    run = subprocess.run([binary, "--cases"], input=cases, text=True, capture_output=True, check=True, cwd=ROOT)
    (raw / "fixed-axis-case-results.txt").write_text(run.stdout, encoding="ascii", newline="\n")
    lines = run.stdout.splitlines()
    assert len(lines) == len(data), (len(lines), len(data), run.stderr)
    counts = defaultdict(Counter)
    nodes = Counter()
    groups = defaultdict(Counter)
    split = []
    for (group, case), result in zip(data, lines):
        status, reason, lo, hi, visits = result.split()
        category = NAMES[case.tool[0]]
        hit = reference(case)
        assert status in ("R", "N", "U")
        if status == "R":
            assert hit and lo == hi and reference(case, (float(lo), float(hi))), (group, case, result)
        elif status == "N":
            assert not hit, (group, case, result)
        else:
            assert float(case.window[0]) <= float(lo) <= float(hi) <= float(case.window[1]), (case, result)
            assert not hit or reference(case, (float(lo), float(hi))), (group, case, result)
            assert reason in ("1", "2"), (case, result)
            counts[category]["uncertain_hit" if hit else "uncertain_miss"] += 1
        if group == "node-budget":
            assert hit and status == "U" and reason == "2" and visits == "1", (case, result)
        if group in ("random-tilt-split", "random-reverse"):
            split.append((hit, status))
        groups[group][status] += 1
        nodes[category] += int(visits)
        counts[category][status] += 1

    for index in range(0, len(split), 4):
        (full, whole_status), (early, early_status), (late, late_status), (reverse, reversed_status) = split[index:index + 4]
        assert full == (early or late) == reverse
        if 'U' not in (whole_status, early_status, late_status, reversed_status):
            assert (whole_status == 'R') == (early_status == 'R' or late_status == 'R') == (reversed_status == 'R')
    return {"counts": counts, "groups": groups, "intervalNodes": nodes, "splitAndReverseGroups": len(split) // 4,
            "inputHash": sha256(cases.encode("ascii")).hexdigest(), "cases": len(data)}


def run_slots(binary, raw):
    run = subprocess.run([binary, "--slots"], capture_output=True, text=True, check=True, cwd=ROOT)
    (raw / "fixed-axis-slot-results.txt").write_text(run.stdout, encoding="ascii", newline="\n")
    tap = ROOT / ".codex/native-hpc/raw/h0-regression-20261207T093637813671Z/node.tap"
    payloads = [json.loads(row[2:]) for row in tap.read_text(encoding="utf-8").splitlines()
                if row.startswith(('# {"tool":', '# {"occt":'))]
    historical = {item["tool"]: item for item in payloads if "tool" in item}
    occt = {item["tool"]: item for item in next(item["occt"] for item in payloads if "occt" in item)}
    slot_tools = [*TOOLS[:3], (3, 5, 2, 0, 2 * (1 - sin(radians(20))), 2 * cos(radians(20)), tan(radians(20)))]
    results = []
    for row in run.stdout.splitlines():
        shape, divisions, classes = row.split()
        shape, divisions = int(shape), int(divisions)
        name = NAMES[shape]
        nx, ny, nz = 20 * divisions, 12 * divisions, 6 * divisions
        assert len(classes) == nx * ny * nz

        @lru_cache(None)
        def exact_horizontal(z, d2):
            # 固定 +Z 水平扫掠独立式：单层二维胶囊，端帽按最近端点的整数距离判断。
            h = F(z, 2 * divisions)
            if h < 0:
                return False
            _, _, radius, corner, tangent_h, tangent_r, slope = map(F, slot_tools[shape])
            dist2 = F(d2, (2 * divisions)**2)
            if shape == 2 and h < corner:
                shoulder = radius - corner
                radicand = h * (2 * corner - h)
                left = dist2 - shoulder**2 - radicand
                return left <= 0 or left**2 <= 4 * shoulder**2 * radicand
            if shape == 1 and h < radius or shape == 3 and h < tangent_h:
                return dist2 <= h * (2 * radius - h)
            if shape == 3:
                radius = tangent_r + slope * (h - tangent_h)
            return dist2 <= radius**2

        counts = Counter()
        for i, (z, y, x) in enumerate(product(range(nz), range(ny), range(nx))):
            z2 = 2 * z + 1 - 6 * divisions
            y2 = 2 * y + 1 - 12 * divisions
            x2 = max(abs(2 * x + 1 - 20 * divisions) - 10 * divisions, 0)
            expected = exact_horizontal(z2, x2 * x2 + y2 * y2)
            status = classes[i]
            assert status in ('R', 'N', 'U')
            assert status == 'U' or (status == 'R') == expected, (name, divisions, (x, y, z), status, expected)
            counts[status] += 1
            counts["exactHits"] += expected
            counts["uncertainHits"] += expected and status == 'U'
        reference_row = next(item for item in historical[name]["rows"] if item["resolution"] == 1 / divisions)
        assert counts["exactHits"] == reference_row["predicted"] == round(reference_row["removedVolumeMm3"] * divisions**3)
        independent = occt[name]
        volume = historical[name]["exactVolumeMm3"]
        assert independent["valid"] and independent["sweptSolids"] == independent["remainingSolids"] == 1
        assert abs(independent["removedVolumeMm3"] - volume) < 1e-5
        results.append({"tool": name, "stepMm": 1 / divisions, "cells": len(classes), "counts": counts,
                        "volumeInnerMm3": counts['R'] / divisions**3,
                        "volumeOuterMm3": (counts['R'] + counts['U']) / divisions**3,
                        "analyticVolumeMm3": volume, "priorOcctVolumeMm3": independent["removedVolumeMm3"]})
    assert len(results) == 12
    return results


def main():
    assert Path.cwd() == ROOT
    binary = Path(sys.argv[1]).resolve()
    raw = Path(sys.argv[2]).resolve()
    assert binary.is_relative_to(ROOT) and raw.is_relative_to(ROOT)
    raw.mkdir(parents=True, exist_ok=True)
    smoke = subprocess.run([binary], check=True, capture_output=True, text=True, cwd=ROOT)
    (raw / 'fixed-axis-smoke.log').write_text(smoke.stdout, encoding='ascii', newline='\n')
    report = {"contractHash": sha256((HERE / "fixed-axis-contract.md").read_bytes()).hexdigest(),
              "binaryHash": sha256(binary.read_bytes()).hexdigest(),
              "smoke": smoke.stdout.strip(), "rationalOracle": run_cases(binary, raw),
              "straightSlot": run_slots(binary, raw), "deterministicMisclassifications": 0}
    (raw / "fixed-axis-oracle.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"rationalOracle": report["rationalOracle"],
                      "slotCells": sum(case["cells"] for case in report["straightSlot"]),
                      "deterministicMisclassifications": 0}))


if __name__ == "__main__":
    main()
