"""把提供的两份 R50 TCP 轨迹转换为本项目 DMU 75 的直线轴和 A/C 转台位置。"""
from pathlib import Path
import json
import math
import re

ROOT = Path(__file__).resolve().parents[1]
ASSEMBLY = json.loads((ROOT / "assets/machines/dmg75/assembly.json").read_text(encoding="utf-8"))
STOCK_HEIGHT = 30.0


def pivot(key):
    displacement = [x - y for x, y in zip(ASSEMBLY[key], ASSEMBLY["workAnchorCadMm"])]
    x, y, z = (sum(v * w for v, w in zip(displacement, ASSEMBLY["axesCad"][axis])) for axis in "xyz")
    return x, y, z - STOCK_HEIGHT


def axes(point, direction):
    dx, dy, dz = direction
    if abs(math.hypot(dx, dy, dz) - 1) > 1e-5 or dx <= 0:
        raise ValueError("刀轴超出这两份 R50 程序连续使用的正 A 分支")
    a = math.atan2(math.hypot(dx, dy), dz)
    c = math.atan2(dx, dy)
    x, y, z = point
    cx, cy, _ = pivot("cPivotCadMm")
    _, ay, az = pivot("aPivotCadMm")
    # 工件绕 C 盘中心旋转后，随摇篮绕不同位置的 A 轴倾斜。
    mx = cx + (x-cx)*math.cos(c) - (y-cy)*math.sin(c)
    py = cy + (x-cx)*math.sin(c) + (y-cy)*math.cos(c) - ay
    my = ay + py*math.cos(a) - (z-az)*math.sin(a)
    mz = az + py*math.sin(a) + (z-az)*math.cos(a)
    return mx, my, mz, math.degrees(a), math.degrees(c)


def convert(variant):
    name = f"DMU75_R50_{variant}"
    source = (ROOT / f"demo/{name}.MPF").read_text(encoding="utf-8-sig")
    destination = ROOT / f"demo/{name}_SIM.MPF"
    lines = [f"%_N_{name}_SIM_MPF", f"; 来源 {name}.MPF · 当前 DMU 75 装配仿真专用",
             "; G54 XYZ 偏置均为 0，毛坯高 30 mm，T2 球头铣刀半径 3 mm，起始 A0 C0。",
             "; XYZ 为刀尖在零姿态基准中的直线轴位置。A/C 按 NX 总装回转中心换算。",
             "; 空运行：扫描点沿工件 Z 抬高 30 mm。" if variant == "AIR" else "; 精加工：按原球面扫描，程序要求预成形毛坯。",
             "N10 G17 G90 G94 G40 G710", "N30 G54", "N40 T2", "N50 M6",
             "N70 S3000 M3", "N80 G0 Z100", "N85 G0 A0 C0"]
    count = 0
    old_tcp = old_machine = None
    feed = None
    for raw in source.splitlines():
        if raw.startswith("; LANE"):
            lines.append(raw)
        if "A3=" not in raw or raw.lstrip().startswith(";"):
            continue
        m = re.fullmatch(r"N(\d+) G1 X([\d.+-]+) Y([\d.+-]+) Z([\d.+-]+) A3=([\d.+-]+) B3=([\d.+-]+) C3=([\d.+-]+)(?: F([\d.]+))?", raw.strip())
        if not m:
            raise ValueError(raw)
        n, *words = m.groups()
        tcp = tuple(map(float, words[:3]))
        machine = axes(tcp, tuple(map(float, words[3:6])))
        if words[6]:
            feed = float(words[6])
        # 从轨迹第二点开始，按轴端点距离比换算 F，使直线段沿原 TCP 的用时保持一致。
        distance = math.dist(old_tcp, tcp) if old_tcp else 0
        command = feed * math.dist(old_machine[:3], machine[:3]) / distance if distance > 1e-9 else feed
        lines.append(f"N{n} G1 " + " ".join(f"{axis}{v:.6f}" for axis, v in zip("XYZAC", machine)) + f" F{command:.4f}")
        old_tcp, old_machine = tcp, machine
        count += 1
    if count != 1764:
        raise ValueError(f"原轨迹点数变化，请重新核对：{count}")
    lines.extend(["N17790 M5", "N17800 M30"])
    destination.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(destination.name, count)


if __name__ == "__main__":
    for variant in ("AIR", "FIN"):
        convert(variant)
