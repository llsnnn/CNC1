"""2026-12-07 Codex：DMU75 连续材料事务的独立点参照、分片、姿态与 T7 分支复现。"""

import argparse
from decimal import Decimal as D, getcontext
from hashlib import sha256
import json
from pathlib import Path
import struct
import subprocess
import sys
from time import perf_counter_ns


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
NODE_FIXTURE = HERE / "dmu75-motion-fixture.mjs"
getcontext().prec = 80
PI = D("3.141592653589793238462643383279502884197169399375105820974944592307816406286208998628")
EPS = D("1e-68")
ID = (0., 0., 0.)


def fixture(name, mode, p0, p1, a, c, height=30., duration=1., motion_seconds=1.):
    return {"id": name, "mode": mode, "tip0": p0, "tip1": p1, "a0": a[0], "a1": a[1], "c0": c[0], "c1": c[1],
            "stockHeight": height, "duration": duration, "motionSeconds": motion_seconds}


CASES = [
    fixture("c_arc", "machine_linear", (8., 0., 0.), (8., 0., 0.), (0., 0.), (0., 180.)),
    fixture("c_dwell", "machine_linear", (8., 0., 0.), (8., 0., 0.), (0., 0.), (0., 90.), duration=4.),
    fixture("c_wrap", "machine_linear", (8., 0., 0.), (8., 0., 0.), (0., 0.), (350., 370.)),
    fixture("a_offset", "machine_linear", (-15., 78., 40.), (-15., 78., 40.), (-90., 90.), (0., 0.)),
    fixture("mixed_machine", "machine_linear", (40., 13., 5.), (16., -22., 20.), (-32., 67.), (40., -210.), height=141.),
    fixture("part_rotary", "part_axis_linear", (2., 3., .5), (2., 3., .5), (-60., 60.), (30., 30.), height=45.),
    fixture("part_move", "part_axis_linear", (-5., 3., 4.), (9., -4., 12.), (12., 54.), (-120., 30.), height=45.),
    fixture("part_vector_unsupported", "part_tool_vector", (-5., 3., 4.), (9., -4., 12.), (12., 54.), (-120., 30.), height=45.),
]
BY_ID = {case["id"]: case for case in CASES}


def trig_degrees(deg):
    reduced = (deg % 360 + 360) % 360
    if reduced % 90 == 0:
        s, c = ((0, 1), (1, 0), (0, -1), (-1, 0))[int(reduced / 90)]
        return D(s), D(c)
    x = (reduced - (360 if reduced > 180 else 0)) * PI / 180
    sin = ts = x
    cos = tc = D(1)
    for n in range(1, 100):
        ts *= -(x * x) / ((2 * n) * (2 * n + 1))
        tc *= -(x * x) / ((2 * n - 1) * (2 * n))
        sin += ts
        cos += tc
        if max(abs(ts), abs(tc)) < D("1e-76"):
            break
    else:
        raise AssertionError("Taylor terms did not converge")
    return sin, cos


def phase(m, t):
    duration, travel = D(m["duration"]), D(m["motionSeconds"])
    return min(D(1), D(t) * duration / travel) if 0 < travel < duration else D(t)


def angles(m, f):
    return tuple(D(m[k + "0"]) + (D(m[k + "1"]) - D(m[k + "0"])) * f for k in ("a", "c"))


def reference_pose(m, t):
    f = phase(m, t)
    a, c = angles(m, f)
    sa, ca = trig_degrees(a)
    sc, cc = trig_degrees(c)
    point = tuple(D(v0) + (D(v1) - D(v0)) * f for v0, v1 in zip(m["tip0"], m["tip1"]))
    axis = (sa * sc, sa * cc, ca)
    if m["mode"] == "machine_linear":
        # 先绕实际 A 轴支点做 Rx(-A)，再绕 C 轴做 Rz(-C)。
        x, y, z = point
        pivot_a_z = 70 - D(m["stockHeight"])
        y, z = y - 70, z - pivot_a_z
        y, z = y * ca + z * sa + 70, z * ca - y * sa + pivot_a_z
        tip = (x * cc + y * sc, y * cc - x * sc, z)
        machine = point
    else:
        tip = point
        x, y, z = point
        x, y = x * cc - y * sc, y * cc + x * sc
        pivot_a_z = 70 - D(m["stockHeight"])
        y, z = y - 70, z - pivot_a_z
        machine = (x, y * ca - z * sa + 70, y * sa + z * ca + pivot_a_z)
    return f, (a, c), tip, axis, machine


def pose_errors(m, poses):
    errs = dict(fraction=0., rotary=0., tip=0., axis=0., machineTip=0.)
    for p in poses:
        f, rotary, tip, axis, machine = reference_pose(m, p["t"])
        exact = dict(fraction=(f,), rotary=rotary, tip=tip, axis=axis, machineTip=machine)
        actual = {**p, "fraction": (p["fraction"],), "rotary": (p["rotary"]["A"], p["rotary"]["C"])}
        for k, target in exact.items():
            errs[k] = max(errs[k], *(float(abs(D(x) - y)) for x, y in zip(actual[k], target)))
    assert errs["fraction"] <= 1e-14 and errs["rotary"] <= 2e-10
    assert errs["tip"] <= 2e-10 and errs["machineTip"] <= 2e-10 and errs["axis"] <= 2e-12, (m["id"], errs)
    return errs


def norm(p):
    return sum(v * v for v in p).sqrt()


def sub(p, q):
    return tuple(x - y for x, y in zip(p, q))


def arc_distance(m, window, point):
    # 在固定 +Z、机器端点相同的纯 C 旋转中，最短水平距离仅可能在弧段径向投影或端点。
    assert m["mode"] == "machine_linear" and m["a0"] == m["a1"] == 0 and m["tip0"] == m["tip1"]
    lo, hi = (reference_pose(m, t) for t in window)
    c0, c1 = lo[1][1], hi[1][1]
    assert 0 <= c1 - c0 <= 180
    p = tuple(map(D, point))[:2]
    start, end = lo[2][:2], hi[2][:2]
    minimum = min(norm(sub(p, start)), norm(sub(p, end)))
    cross = lambda u, v: u[0] * v[1] - u[1] * v[0]
    if c0 != c1 and cross(start, p) <= EPS and cross(p, end) <= EPS:
        minimum = min(minimum, abs(norm(p) - norm(start)))
    return minimum, D(point[2]) - lo[2][2]


def witness(m, t, point, tool):
    _, _, tip, axis, _ = reference_pose(m, t)
    d = sub(tuple(map(D, point)), tip)
    a = sum(x * u for x, u in zip(d, axis))
    r = norm(tuple(x - a * u for x, u in zip(d, axis)))
    if tool[0] == "bull" and a < D(tool[3]):
        raise AssertionError("fixture witnesses are restricted to cylindrical part")
    return {"time": t, "axial": float(a), "radial": float(r), "inside": 0 <= a <= D(tool[1]) and r <= D(tool[2])}


def independent_probes(t7):
    probes = []
    flat = ("flat", 12., 1.)

    def add(m, label, window, point, expected, proof, tool=flat):
        # 用原生网格公式复算实际 binary64 中心，再做参照。
        origin = tuple(float(x) - .25 for x in point)
        center = tuple(x + .25 for x in origin)
        probes.append(dict(id=label, motion=m, window=window,
                           windowSeconds=[m["duration"] * f for f in window], point=center, origin=origin,
                           tool=tool, expected=expected, proof=proof))
        return center

    arc_cases = [
        ("c_arc", "c_interior_middle", (0., 1.), (0., -8., 4.), "removed"),
        ("c_arc", "c_interior_early", (0., .375), (0., -8., 4.), "retained"),
        ("c_arc", "c_interior_late", (.375, 1.), (0., -8., 4.), "removed"),
        ("c_arc", "c_near_inside", (0., 1.), (0., -8.998046875, 4.), "removed"),
        ("c_arc", "c_near_outside", (0., 1.), (0., -9.001953125, 4.), "retained"),
        ("c_arc", "c_exact_outer_tangent", (0., 1.), (0., -9., 4.), "boundary"),
        ("c_arc", "c_upper_cap_outside", (0., 1.), (0., -8., 12.001953125), "retained"),
        ("c_arc", "c_opposite_half", (0., 1.), (0., 8., 4.), "retained"),
        ("c_dwell", "c_dwell_after_motion", (.5, 1.), (0., -8., 4.), "removed"),
        ("c_dwell", "c_dwell_before_contact", (0., .0625), (0., -8., 4.), "retained"),
        ("c_wrap", "c_crosses_360", (0., 1.), (8., 0., 4.), "removed"),
    ]
    for name, label, window, point, expected in arc_cases:
        m = BY_ID[name]
        proof = {"type": "closed-circle-arc"}
        center = add(m, label, window, point, expected, proof)
        d, z = arc_distance(m, window, center)
        proof.update(minimumRadius=float(d), axial=float(z))
        if expected == "boundary":
            assert d == 1 and 0 < z < 12
        else:
            assert (d < 1 and 0 < z < 12) == (expected == "removed")
    middle, early, late = (p["expected"] for p in probes[:3])
    assert (middle == "removed") == (early == "removed" or late == "removed")

    for name, hit, miss in [("a_offset", (-15., 78., 43.), (-13., 78., 43.)),
                            ("part_rotary", (2., 3., 5.5), (2., 3., 20.5))]:
        m = BY_ID[name]
        for label, window, expected in [("middle", (0., 1.), "removed"), ("start", (0., 0.), "retained"),
                                         ("end", (1., 1.), "retained")]:
            t = sum(window) / 2
            proof = {"type": "explicit-pose"}
            center = add(m, f"{name}_{label}", window, hit, expected, proof)
            check = witness(m, t, center, flat)
            if name == "part_rotary":
                # 缩小半径仅指此独立合成刀具；与起终点比较始终用相同几何参数。
                assert check["radial"] > 1 or expected == "removed"
            assert check["inside"] == (expected == "removed"), (label, m, check)
            proof.update(check)
        proof = {"type": "invariant-machine-x" if name == "a_offset" else "fixed-tip-tool-radius-bound"}
        center = add(m, f"{name}_outside", (0., 1.), miss, "retained", proof)
        if name == "a_offset":
            assert abs(center[0] - m["tip0"][0]) > flat[2]
        else:
            assert norm(sub(tuple(map(D, center)), tuple(map(D, m["tip0"])))) > D(flat[1]) + D(flat[2])
    proof = {"type": "invariant-machine-x-and-midpoint-tangent"}
    tangent = add(BY_ID["a_offset"], "a_offset_tangent", (0., 1.), (-14., 78., 43.), "boundary", proof)
    test = witness(BY_ID["a_offset"], .5, tangent, flat)
    assert test["radial"] == 1 and test["inside"]
    proof.update(test)

    sample = t7["representatives"].get("machine_linear") or t7["representatives"].get("part_axis_linear")
    if sample is not None:
        assert sample["motionRank"] > 0
        m = sample["motion"]
        t7_tool = sample["tool"]
        assert t7_tool["shape"] == "bull"
        tool = ("bull", t7_tool["cuttingLength"], t7_tool["radius"], t7_tool["cornerRadius"])
        window = (.375, .625)
        _, _, tip, axis, _ = reference_pose(m, .5)
        point = tuple(p + 6 * u for p, u in zip(tip, axis))
        proof = {"type": "T7-bull-interior-cylindrical-witness", "sourceLine": sample["sourceLine"]}
        center = add(m, "true_T7_midpoint_interior", window, point, "removed", proof, tool)
        result = witness(m, .5, center, tool)
        assert result["inside"] and result["radial"] < 1e-9
        proof.update(result)
        half_progress = max(abs(phase(m, t) - phase(m, .5)) for t in window)
        m0, m1 = (tuple(map(D, m[k])) for k in ("tip0", "tip1"))
        travel_bound = norm(sub(m1, m0))
        if m["mode"] == "machine_linear":
            pa = (D(-15), D(70), D(70) - D(m["stockHeight"]))
            pc = (D(0), D(0), -D(m["stockHeight"]))
            a_radius = max(norm(sub(p, pa)) for p in (m0, m1))
            c_radius = norm(sub(pa, pc)) + a_radius
            travel_bound += abs(D(m["a1"]) - D(m["a0"])) * PI / 180 * a_radius
            travel_bound += abs(D(m["c1"]) - D(m["c0"])) * PI / 180 * c_radius
        envelope = travel_bound * half_progress + D(tool[1]) + D(tool[2])
        far = (tip[0] + envelope + 4, *tip[1:])
        proof = {"type": "T7-whole-window-pivot-motion-envelope", "sourceLine": sample["sourceLine"], "radiusBound": float(envelope)}
        center = add(m, "true_T7_whole_window_outside", window, far, "retained", proof, tool)
        assert norm(sub(tuple(map(D, center)), tip)) > envelope + 3
    return probes


def serialize(path):
    return sha256(path.read_bytes()).hexdigest()


def native_motion(bo, m, window):
    begin_s, end_s = (m["duration"] * t for t in window)
    return bo.Dmu75Sweep(m["tip0"], m["tip1"], m["a0"], m["a1"], m["c0"], m["c1"], m["stockHeight"],
                        m["duration"], m["motionSeconds"], begin_s, end_s, getattr(bo.Dmu75Mode, m["mode"]))


def run_native(module_dir, probes, cuda):
    sys.path.insert(0, str(module_dir))
    import bo_native_hpc as bo
    file = Path(bo.__file__).resolve()
    assert file.parent == module_dir
    initial = struct.pack("<19I", 0, 0, 0, 1, *([0] * 15))
    budget = bo.SweepBudget()
    modes = ["native-cpu", "native-cuda", "native-cuda-block"] if cuda else ["native-cpu"]
    result = {"module": str(file), "sha256": serialize(file), "modes": modes, "boards": {}}
    for mode in modes:
        checked = {}
        for p in probes:
            stock = bo.Stock(bo.Grid((1, 1, 1), 8, p["origin"], .5), initial, mode, timings=True)
            kind, *params = p["tool"]
            tool = bo.FixedTool(getattr(bo.FixedShape, kind), *params)
            motion = native_motion(bo, p["motion"], p["window"])
            start = perf_counter_ns()
            try:
                token = stock.prepare_dmu75(motion, tool, budget, 0)
            except (ValueError, RuntimeError) as exc:
                assert p["expected"] == "boundary" and any(word in str(exc).lower() for word in ("uncertain", "unresolved")), (p, str(exc))
                snap = stock.snapshot()
                assert (snap.version, snap.remaining, snap.removed) == (0, 1, b"")
                checked[p["id"]] = {"classification": "uncertain", "rejection": str(exc)}
                continue
            delta = stock.commit(token, 0)
            done = perf_counter_ns()
            expected = int(p["expected"] in ("removed", "boundary"))
            snap = stock.snapshot()
            assert (delta.version, delta.removed, delta.records) == (1, expected, initial if expected else b""), (p, delta.removed)
            assert (snap.version, snap.remaining, snap.removed) == (1, 1 - expected, delta.records)
            assert stock.commit(token, 0).records == delta.records
            checked[p["id"]] = {"classification": "removed" if expected else "retained", "pythonPrepareCommitMs": (done - start) / 1e6,
                                "timing": dict(delta.timing), "bitmapSha256": sha256(delta.records).hexdigest()}
        vector = BY_ID["part_vector_unsupported"]
        stock = bo.Stock(bo.Grid((1, 1, 1), 8, ID, .5), initial, mode)
        try:
            stock.prepare_dmu75(native_motion(bo, vector, (0., 1.)), bo.FixedTool(bo.FixedShape.flat, 12., 1.), budget, 0)
        except (ValueError, RuntimeError) as exc:
            assert "vector" in str(exc).lower() or "unsupported" in str(exc).lower(), str(exc)
            snap = stock.snapshot()
            assert (snap.version, snap.remaining, snap.removed) == (0, 1, b"")
            checked[vector["id"]] = {"classification": "unsupported", "rejection": str(exc)}
        else:
            raise AssertionError("unsupported interpolation accepted")
        result["boards"][mode] = checked
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=lambda p: Path(p).resolve())
    parser.add_argument("--module-dir", type=lambda p: Path(p).resolve())
    parser.add_argument("--cuda", action="store_true")
    args = parser.parse_args()
    if (not __debug__ or Path.cwd().resolve() != ROOT or not args.output.is_relative_to(HERE / "raw") or args.output.exists()
            or (args.module_dir and not args.module_dir.is_relative_to(HERE / "build")) or (args.cuda and not args.module_dir)):
        parser.error("从工作区运行，选择新 raw 路径，CUDA 必须显式提供 H3 构建")
    node = subprocess.run(["node", str(NODE_FIXTURE)], input=json.dumps(CASES), text=True, encoding="utf-8",
                          capture_output=True, check=True, cwd=ROOT, timeout=90)
    evidence = json.loads(node.stdout)
    evidence["runnerSha256"] = serialize(Path(__file__))
    evidence["nodeFixtureSha256"] = serialize(NODE_FIXTURE)
    evidence["kinematicsSha256"] = serialize(ROOT / "dmg75-kinematics.js")
    evidence["syntheticInputs"] = CASES
    by_id = {row["id"]: row["poses"] for row in evidence["synthetic"]}
    evidence["poseError"] = {case["id"]: pose_errors(case, by_id[case["id"]]) for case in CASES if case["mode"] != "part_tool_vector"}
    for case in evidence["t7"]["representatives"].values():
        if case["motion"]["mode"] != "part_tool_vector":
            evidence["poseError"][case["motion"]["id"]] = pose_errors(case["motion"], case["poses"])
    largest_axis_difference = max(float(norm(sub(tuple(map(D, a["axis"])), tuple(map(D, b["axis"])))))
                                  for a, b in zip(by_id["part_move"], by_id["part_vector_unsupported"]))
    assert largest_axis_difference > .005
    evidence["vectorAxisDifference"] = largest_axis_difference
    evidence["probes"] = independent_probes(evidence["t7"])
    evidence["native"] = run_native(args.module_dir, evidence["probes"], args.cuda) if args.module_dir else None
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(evidence, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(f"{len(evidence['probes'])} independent center probes; T7 branches {evidence['t7']['branchCounts']}; "
          f"native modes {evidence['native']['modes'] if evidence['native'] else []}; {args.output}")


if __name__ == "__main__":
    main()
