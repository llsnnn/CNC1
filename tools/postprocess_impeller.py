"""把已提取的 AP238 叶轮刀路后处理为本项目 DMU75 的 XYZAC 仿真程序。

日期：2026-11-19；执行者：Codex。源数据不覆盖，实际机床参数与碰撞尚未认证。
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_TOP = -38.148899254016
HEIGHT = 92.0
STOCK_WIDTH = 161
STOCK_ASSET = "assets/programs/impeller-blank.json"
TOLERANCE = 0.01
ANGLE_TOLERANCE = 0.02
STAGES = {"roughing": "ROUGH", "semi-finishing": "SEMI", "finishing": "FINISH"}
ASSEMBLY = json.loads((ROOT / "assets/machines/dmg75/assembly.json").read_text(encoding="utf-8"))


def pivot(key):
    delta = [v-w for v, w in zip(ASSEMBLY[key], ASSEMBLY["workAnchorCadMm"])]
    x, y, z = [sum(v*w for v, w in zip(delta, ASSEMBLY["axesCad"][axis])) for axis in "xyz"]
    return x, y, z-HEIGHT


A_PIVOT = pivot("aPivotCadMm")
C_PIVOT = pivot("cPivotCadMm")


def forward(tcp, ac):
    """先绕 C 中心旋转，再绕独立的 A 中心旋转，单位毫米。"""
    a, c = map(math.radians, ac)
    cx, cy, _ = C_PIVOT
    _, ay, az = A_PIVOT
    x, y, z = tcp
    mx = cx+(x-cx)*math.cos(c)-(y-cy)*math.sin(c)
    py = cy+(x-cx)*math.sin(c)+(y-cy)*math.cos(c)-ay
    return [mx, ay+py*math.cos(a)-(z-az)*math.sin(a), az+py*math.sin(a)+(z-az)*math.cos(a)]


def inverse(machine, ac):
    a, c = map(math.radians, ac)
    cx, cy, _ = C_PIVOT
    _, ay, az = A_PIVOT
    x, y, z = machine
    py = ay+(y-ay)*math.cos(a)+(z-az)*math.sin(a)
    pz = az-(y-ay)*math.sin(a)+(z-az)*math.cos(a)
    return [cx+(x-cx)*math.cos(c)+(py-cy)*math.sin(c), cy-(x-cx)*math.sin(c)+(py-cy)*math.cos(c), pz]


def direction(ac):
    a, c = map(math.radians, ac)
    return [math.sin(a)*math.sin(c), math.sin(a)*math.cos(c), math.cos(a)]


def ik(vector, previous):
    dx, dy, dz = vector
    a = math.degrees(math.atan2(math.hypot(dx, dy), dz))
    if a > 110+1e-8:
        raise ValueError(f"A 轴超出当前显示范围：{a}")
    if math.hypot(dx, dy) < 1e-10:
        return [a, previous[1]]
    base = math.degrees(math.atan2(dx, dy))
    candidates = []
    for signed_a, c in [(a, base), (-a, base+180)]:
        c += 360*round((previous[1]-c)/360)
        candidates.append([signed_a, c])
    return min(candidates, key=lambda v: (v[0]-previous[0])**2+(v[1]-previous[1])**2)


def mix(left, right, t):
    return [x+(y-x)*t for x, y in zip(left, right)]


def slerp(left, right, t):
    dot = max(-1.0, min(1.0, sum(a*b for a, b in zip(left, right))))
    angle = math.acos(dot)
    if angle < 1e-8:
        return left[:]
    if angle > math.pi-1e-6:
        raise ValueError("相邻刀轴方向反向，不能推定中间姿态")
    s = math.sin(angle)
    return [(a*math.sin((1-t)*angle)+b*math.sin(t*angle))/s for a, b in zip(left, right)]


def angular_error(left, right):
    # 弦长形式在方向几乎相同时仍有足够数值精度。
    return math.degrees(2*math.asin(min(1, math.dist(left, right)/2)))


class Program:
    def __init__(self, label, source):
        self.label = label
        self.lines = [f"%_N_DMU75_IMPELLER_{label}_SIM_MPF",
                      "; STEP Tools AP238 impeller_alternate_1.238 / Ti6Al4V / 约160mm",
                      "; 供 BO CNC 当前 DMU75 总装 A/C 联动与三维去料仿真。",
                      "; 工作区使用 AP238 原文件的预车削毛坯 id25329；成品顶面源Z=-38.148899254016归零。",
                      "; G54 XYZ=0，起始A0 C0，仿真刀长增量0；毛坯按源独立基准对齐。",
                      "; XYZAC已离线变换，TRAFOOF；未使用未实现的TRAORI/CYCLE800。",
                      "; 全量124个切削工步，分阶段文件按其工步；不执行784测量及10探针移动工步。",
                      "; 源CL按仿真刀尖解释，原CAM参考点未确认，不另加减球半径。",
                      "; 源F按轴端点长度/TCP长度换算，S负值按仿真约定映射M4，原转向定义未确认。",
                      "; 回转限速会增加时间；输出XYZAC使用当前仿真装配参数。",
                      "; 工步间源未给出的连接采用停主轴、Z300抬刀和重定位。",
                      "; 配套工作区使用稀疏体素去料，结果分辨率以实际体素尺寸为准。",
                      "G17 G90 G94 G40 G710 TRAFOOF", "G54", "M5 M9", "G0 Z300", "G0 A0 C0"]
        self.tool = None
        self.old_tcp = None
        self.old_machine = None
        self.old_ac = None
        self.source = source
        self.steps = []
        self.source_points = 0
        self.added_points = 0
        self.max_endpoint = 0.0
        self.max_axis = 0.0
        self.max_interpolated = 0.0
        self.max_interpolated_axis = 0.0
        self.bounds = [[math.inf, -math.inf] for _ in range(5)]

    def append(self, tcp, ac, rapid, feed, source_endpoint=True):
        machine = forward(tcp, ac)
        values = [round(v, 6) for v in machine+ac]
        for axis, value in enumerate(values):
            self.bounds[axis] = [min(self.bounds[axis][0], value), max(self.bounds[axis][1], value)]
        self.max_endpoint = max(self.max_endpoint, math.dist(inverse(values[:3], values[3:]), tcp))
        self.max_axis = max(self.max_axis, angular_error(direction(values[3:]), direction(ac)))
        f = feed
        if not rapid and self.old_tcp is not None:
            distance = math.dist(self.old_tcp, tcp)
            if distance > 1e-10:
                f = feed*math.dist(self.old_machine, machine)/distance
        line = ("G0 " if rapid else "G1 ")+" ".join(f"{axis}{value:.6f}" for axis, value in zip("XYZAC", values))
        if not rapid:
            line += f" F{max(.001, f):.5f}"
        self.lines.append(line)
        self.old_tcp, self.old_machine, self.old_ac = tcp, machine, ac
        if source_endpoint:
            self.source_points += 1
        else:
            self.added_points += 1

    def segment(self, left, right, rapid, feed, depth=0):
        p0, d0, ac0 = left
        p1, d1, ac1 = right
        m0, m1 = forward(p0, ac0), forward(p1, ac1)
        position_error = angle_error = 0.0
        for t in [.25, .5, .75]:
            actual_ac = mix(ac0, ac1, t)
            position_error = max(position_error, math.dist(inverse(mix(m0, m1, t), actual_ac), mix(p0, p1, t)))
            angle_error = max(angle_error, angular_error(direction(actual_ac), slerp(d0, d1, t)))
        # 只细分，不删减任何源端点；直线轴插补与TCP直线的偏差受采样容差约束。
        if position_error > TOLERANCE or angle_error > ANGLE_TOLERANCE:
            if depth >= 18:
                raise ValueError("细分达到上限，未满足插补误差要求")
            pm, dm = mix(p0, p1, .5), slerp(d0, d1, .5)
            middle = (pm, dm, ik(dm, mix(ac0, ac1, .5)))
            self.segment(left, middle, rapid, feed, depth+1)
            self.append(middle[0], middle[2], rapid, feed, False)
            self.segment(middle, right, rapid, feed, depth+1)
        else:
            self.max_interpolated = max(self.max_interpolated, position_error)
            self.max_interpolated_axis = max(self.max_interpolated_axis, angle_error)

    def step(self, step):
        endpoints = [(p, d) for path in step["paths"] for p, d in zip(path["positions"], path["directions"])]
        first_direction = next((d for _, d in endpoints if math.hypot(*d[:2]) > 1e-10), [0, 0, 1])
        old_ac = ik(first_direction, [0, 0])
        poses = []
        for p, d in endpoints:
            old_ac = ik(d, old_ac)
            poses.append(([p[0], p[1], p[2]-SOURCE_TOP], d, old_ac))
        low, high = min(p[2][1] for p in poses), max(p[2][1] for p in poses)
        offsets = [360*k for k in range(-8, 9) if low+360*k >= -360 and high+360*k <= 360]
        if not offsets:
            raise ValueError(f"工步 {step['id']} 无法在C±360内连续展开：{low}…{high}")
        offset = min(offsets, key=lambda x: max(abs(low+x), abs(high+x)))
        poses = [(p, d, [ac[0], ac[1]+offset]) for p, d, ac in poses]
        start_line = len(self.lines)+1
        self.lines += [f"; WS {step['sequence']} {step['id']} {step['name']} / {step['operation']['id']}", "M5 M9", "G0 Z300", "G0 A0 C0"]
        if step["tool"] != self.tool:
            self.lines += [f"T{step['tool']}", "M6"]
            self.tool = step["tool"]
        m = forward(poses[0][0], poses[0][2])
        self.lines += [f"G0 X{m[0]:.6f} Y{m[1]:.6f} A{poses[0][2][0]:.6f} C{poses[0][2][1]:.6f}",
                       f"G0 Z{m[2]:.6f}"]
        self.old_tcp = self.old_machine = self.old_ac = None
        cursor = 0
        previous = None
        for path in step["paths"]:
            self.lines.append(f"; PATH {path['id']} F_source={path['feed']} S_source={path['rpm']}")
            rpm = path["rpm"]
            self.lines.append(f"S{abs(rpm):g} "+("M4" if rpm < 0 else "M3" if rpm > 0 else "M5"))
            coolant = "off" not in (path.get("functions") or {}).get("coolant", "coolant off").lower()
            self.lines.append("M8" if coolant else "M9")
            for _ in path["positions"]:
                pose = poses[cursor]
                if previous is not None:
                    self.segment(previous, pose, path["rapid"], path["feed"])
                self.append(pose[0], pose[2], path["rapid"], path["feed"])
                previous = pose
                cursor += 1
        self.steps.append({"sequence": step["sequence"], "source": step["id"], "operation": step["operation"]["id"], "stage": step["stage"], "tool": step["tool"], "firstLine": start_line, "lastLine": len(self.lines), "sourcePoints": len(poses), "cRange": [low+offset, high+offset]})

    def write(self):
        self.lines += ["M5 M9", "G0 Z300", "G0 A0 C0", "M30"]
        text = "\n".join(self.lines)+"\n"
        name = f"DMU75_IMPELLER_{self.label}_SIM"
        target = ROOT / f"demo/{name}.MPF"
        target.write_text(text, encoding="utf-8", newline="\n")
        tools = {}
        for t in self.source["tools"]:
            n = t["number"]
            if n == 1:
                continue
            p = {key: value["value"] for key, value in t["parameters"].items()}
            ball = n in [8, 10]
            tools[str(n)] = {"name": f"AP238 T{n} "+("锥球刀" if ball else "圆角立铣刀"),
                             "shape": "taper-ball" if ball else "bull", "radius": p["effective cutting diameter"]/2,
                             "cornerRadius": p["corner radius"], "ballRadius": p["corner radius"] if ball else 0,
                             "taperAngle": p["taper angle"], "cuttingLength": 35, "physicalLength": 0,
                             "length": 0, "lengthWear": 0, "radiusWear": 0,
                             "sourceEntity": t["id"], "note": "仿真挂点增量为 0，参与体积去料的刃长假设为 35 mm。"}
        workspace = {"format": "bo-cnc-workspace", "version": 4, "system": "five-axis",
                     "program": {"name": target.name, "text": text},
                     "machineModels": {"five-axis": "dmg75-sinumerik-5x"},
                     "settings": {"stock": [STOCK_WIDTH, STOCK_WIDTH, HEIGHT], "stockShape": "impeller-preform", "sweepOnly": False,
                                  "voxelMode": "sparse", "voxelResolutionMm": 1, "voxelChunkSize": 16,
                                  "voxelMaxUpdates": 40000, "material": "Ti6Al4V", "tool": 1},
                     "controller": {"tools": tools, "workOffsets": {"54": [0, 0, 0]}},
                     "source": self.source["source"], "simulationNote": "使用源 AP238 预车削毛坯 id25329。源 CL 按刀尖解释，刃长采用仿真假设。"}
        (ROOT / f"demo/{name}.bo-cnc.json").write_text(json.dumps(workspace, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return {"file": target.name, "bytes": target.stat().st_size, "sha256": hashlib.sha256(text.encode()).hexdigest(), "steps": self.steps,
                "sourceEndpoints": self.source_points, "insertedInterpolationPoints": self.added_points, "axisBoundsXYZAC": self.bounds,
                "maxRoundedEndpointErrorMm": self.max_endpoint, "maxRoundedAxisErrorDeg": self.max_axis,
                "maxSampledInterpolationErrorMm": self.max_interpolated, "maxSampledInterpolationAxisErrorDeg": self.max_interpolated_axis}


def main():
    source = json.loads((ROOT / "demo/impeller-toolpaths.json").read_text(encoding="utf-8"))
    steps = [step for step in source["steps"] if not step["noCut"]]
    if len(steps) != 124:
        raise ValueError("工步数量变化，需要重新审计")
    results = []
    for stage, label in [(None, "FULL"), *STAGES.items()]:
        program = Program(label, source)
        for step in steps:
            if stage is None or step["stage"] == stage:
                program.step(step)
        results.append(program.write())
        print(label, results[-1]["sourceEndpoints"], results[-1]["insertedInterpolationPoints"], flush=True)
    report = {"date": "2026-11-19", "executor": "Codex", "source": source["source"], "stock": {"shape": "impeller-preform", "asset": STOCK_ASSET, "boundsXYMm": [STOCK_WIDTH, STOCK_WIDTH], "heightMm": HEIGHT, "sourceTopZ": SOURCE_TOP, "sourceToStockTranslation": [0, 0, -SOURCE_TOP], "basis": "AP238 preform id25329 in its native frame; datum id25918 aligns the finished BREP and CL"},
              "aPivotInStockMm": pivot("aPivotCadMm"), "cPivotInStockMm": pivot("cPivotCadMm"),
              "interpolationCheck": "quarter/mid/three-quarter samples, recursive subdivision; not a formal continuous error bound",
              "unsupportedInspection": {"probingSteps": len(source["inspection"]), "probeTravelSteps": sum(s["noCut"] for s in source["steps"])}, "programs": results}
    (ROOT / ".codex/impeller-postprocess-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
