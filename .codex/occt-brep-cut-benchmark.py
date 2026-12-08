"""离线测量 OCCT B-Rep 逐刀位 Cut 的开销，不接入前端运行时。

日期：2026-11-21；执行者：Codex。
说明：用 AP238 的封闭毛坯和同一批 T7 刀位，构造解析圆柱刀刃，逐段执行
OCCT BRepAlgoAPI_Cut。该基准测的是精确拓扑布尔的 CPU 代价，不代表连续
五轴扫掠已经完成，也不把结果写回仿真材料。
"""
from __future__ import annotations

import gc
import hashlib
import json
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "tools" / "cad_converter" / "vendor"
sys.path.insert(0, str(VENDOR))
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tools" / "cad_converter"))

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

from extract_impeller_blank import BLANK_ID, StepNC, load_solid


def tool_solid(pose, radius=5.0, length=35.0):
    x, y, z = pose["p"]
    ax, ay, az = pose["axis"]
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(ax, ay, az)), radius, length).Shape()


def load_poses():
    source = json.loads((ROOT / "demo" / "impeller-toolpaths.json").read_text(encoding="utf-8"))
    step = next(item for item in source["steps"] if item["id"] == "id113080")
    poses = []
    for path in step["paths"]:
        if path["rapid"] or not path["rpm"]:
            continue
        values = path["positions"]
        directions = path["directions"]
        poses.extend({"p": [p[0], p[1], p[2] + 38.148899254016], "axis": d}
                     for p, d in zip(values, directions))
        if len(poses) >= 97:
            return poses[:97]
    raise ValueError("未找到 97 个 T7 切削姿态")


def volume(shape):
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, props)
    return float(props.Mass())


def main():
    source_path = ROOT / "demo" / "impeller_alternate_1.238"
    source = StepNC(source_path)
    poses = load_poses()
    counts = [1, 4, 16, 32, 64, 96]
    with tempfile.TemporaryDirectory(dir=ROOT / ".codex") as temp_dir:
        blank = load_solid(source, BLANK_ID, temp_dir)
        blank_volume = volume(blank)
        rows = []
        for count in counts:
            current = blank
            started = time.perf_counter()
            per_cut = []
            for pose in poses[:count]:
                cutter = tool_solid(pose)
                cut_started = time.perf_counter()
                operation = BRepAlgoAPI_Cut(current, cutter)
                operation.Build()
                if not operation.IsDone():
                    raise RuntimeError(f"OCCT Cut 未完成，段 {len(per_cut) + 1}")
                current = operation.Shape()
                per_cut.append((time.perf_counter() - cut_started) * 1000)
                del cutter, operation
            elapsed = (time.perf_counter() - started) * 1000
            rows.append({
                "segments": count,
                "elapsedMs": elapsed,
                "meanCutMs": sum(per_cut) / len(per_cut),
                "p95CutMs": sorted(per_cut)[max(0, int(len(per_cut) * .95) - 1)],
                "lastCutMs": per_cut[-1],
                "volumeMm3": volume(current),
                "valid": bool(BRepCheck_Analyzer(current).IsValid()),
            })
            del current
            gc.collect()
    result = {
        "date": "2026-11-21",
        "executor": "Codex",
        "kernel": "OCCT via cadquery-ocp 7.9.3.1.1",
        "source": "demo/impeller_alternate_1.238",
        "sourceSha256": hashlib.sha256(source.raw).hexdigest(),
        "blankSolid": BLANK_ID,
        "blankVolumeMm3": blank_volume,
        "tool": {"shape": "analytic-cylinder", "radiusMm": 5.0, "lengthMm": 35.0},
        "poses": len(poses),
        "counts": rows,
        "limitations": [
            "逐刀位静态圆柱 Cut，不是连续五轴扫掠体",
            "不含 Three.js 网格重建、浏览器传输和 CUDA 掩码",
            "结果只用于估算 OCCT CPU 布尔代价，不改变仿真材料",
        ],
    }
    target = ROOT / ".codex" / "occt-brep-cut-benchmark.json"
    target.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
