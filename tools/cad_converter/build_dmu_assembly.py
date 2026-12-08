"""从 NX 总装实例网格生成带锐边法线和逐刚体清单的 GLB。"""
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import trimesh
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "assets/machines/dmg75"
NX_CACHE = ROOT / ".codex"
GROUPS = ("fixed", "shell", "door", "xSlide", "ySlide", "zSlide", "spindle", "rotor", "aBody", "cPlate")


def classify(i):
    # 序号为 inspect_dmu_nx 记录的总装实例序号，不对应 STEP 的几何体顺序。
    if 3 <= i <= 13:
        return "door"
    if i in (1, 2) or 14 <= i <= 97:
        return "shell"
    if i in (126, 117):
        return "cPlate"
    if i in (114, 115, 127):
        return "aBody"
    if i == 141:
        return "rotor"
    if i in (131, 132, 133, 139):
        return "zSlide"
    if i == 140 or 142 <= i <= 155:
        return "spindle"
    if 98 <= i <= 110 or 135 <= i <= 138 or 156 <= i <= 162:
        return "xSlide"
    if 163 <= i <= 175:
        return "ySlide"
    return "fixed"


def material(occ, role, color):
    # 外壳使用喷漆质感，导轨/回转盘/主轴使用机械加工钢，视窗独立透明。
    if occ == 7:
        return PBRMaterial(name="inspection-glass", baseColorFactor=[135, 177, 195, 65],
                           metallicFactor=0.05, roughnessFactor=0.18, alphaMode="BLEND", doubleSided=True)
    metal = 0.16
    if role in ("cPlate", "rotor", "spindle") or occ in (132, 133, 163, 164, 176, 177):
        color = (0.57, 0.61, 0.64) if role != "rotor" else (0.67, 0.69, 0.70)
        metal = 0.52
    rgb = np.clip(np.array(color), 0.055, 0.91)
    return PBRMaterial(name=f"{role}-{'-'.join(str(n) for n in np.round(rgb*255).astype(int))}",
                       baseColorFactor=[*np.round(rgb*255).astype(int), 255], metallicFactor=metal,
                       roughnessFactor=0.34 if metal > 0.5 else 0.62)


def main():
    nx = json.loads((NX_CACHE / "dmu-nx-occurrences.json").read_text(encoding="utf-8"))
    if nx["loadWarnings"] or nx["warnings"]:
        raise ValueError("NX 总装载入或曲面分析出现警告")
    occurrences = nx["occurrences"]
    # 固定总装及识别出的关键件，源修订改变后必须重新核对轴关系。
    for ident, expected in {3:"2999631_ASM", 126:"2927927", 127:"2955895_DUMMY",
                            130:"3595117_001_ASM", 141:"2971443_DUMMY_02",
                            157:"2625986_X-SCHLITTEN_DMU65", 166:"2661346_Y-SCHLITTEN_DMU65"}.items():
        assert occurrences[ident]["name"] == expected
    scene = trimesh.Scene()
    groups = {key: [] for key in GROUPS}
    bodies = []
    for rec in occurrences:
        for body in rec["bodies"]:
            path = NX_CACHE / "dmu-nx-facets" / body["file"]
            node_name = path.stem
            role = classify(rec["id"])
            mesh = trimesh.load_mesh(path, process=True)
            nx_bounds = np.array(body["bbox"])
            deviation = float(abs(mesh.bounds.reshape(-1) - nx_bounds).max())
            if deviation > 0.25:
                raise ValueError(f"{node_name} 网格离开总装位置 {deviation:.3f} mm")
            smooth = trimesh.graph.smooth_shade(mesh, angle=math.radians(28), facet_minarea=None)
            smooth.visual = TextureVisuals(material=material(rec["id"], role, nx["colors"][str(body["color"])]))
            smooth.metadata = {"part": rec["name"], "occurrence": rec["id"], "rigidGroup": role}
            scene.add_geometry(smooth, node_name=node_name, geom_name=node_name)
            groups[role].append(node_name)
            diagnostics = [s for s in body["facetDiagnostics"] if s["code"] != 1570105]
            bodies.append({"node": node_name, "part": rec["name"], "occurrence": rec["id"],
                           "nxBoundsCadMm": nx_bounds.round(4).tolist(), "boundsErrorMm": round(deviation, 5),
                           "triangles":len(smooth.faces), "facetToleranceMm": body["facetToleranceMm"],
                           "facetDiagnostics": diagnostics})
    glb = scene.export(file_type="glb", include_normals=True)
    assert len(bodies) == 129
    geo_name = "dmu75-nx-assembly.glb"
    source = Path(nx["rootPart"])
    manifest = {
        "schemaVersion": 2, "modelId": "dmg75-sinumerik-5x", "source": {"file": source.name,
            "sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "format":"Siemens NX PRT assembly"},
        "geometry":{"file":geo_name, "sha256":hashlib.sha256(glb).hexdigest(), "nodeCount":len(bodies),
                    "triangleCount":sum(b["triangles"] for b in bodies), "units":"mm",
                    "coordinates":"所有节点顶点均位于 NX 总装绝对坐标", "facetToleranceMm":0.08,
                    "maxBodyBoundsErrorMm":max(b["boundsErrorMm"] for b in bodies)},
        "axesCad":{"x":[1,0,0], "y":[0,0,-1], "z":[0,1,0]},
        "workAnchorCadMm":[15,190.1,1025], "spindleInterfaceCadMm":[15,310.1,1025],
        "aPivotCadMm":[0,260.1,955], "aAxisCad":[1,0,0],
        "cPivotCadMm":[15,190.1,1025], "cAxisCad":[0,1,0],
        "doorPivotCadMm":[-10,0,605], "doorAxisCad":[0,1,0], "doorOpenDegrees":55,
        "groups":groups, "bodies":bodies, "manufacturerTravelVerified":False,
        "evidence":{
            "occurrenceCountIncludingRoot":len(occurrences), "unloadedParts":nx["loadWarnings"],
            "table":"2927927 顶面在 Y=190.1，外圆 R325 以 X=15、Z=1025 为轴。盘中心定位套 10220528 随盘。",
            "tilt":"用户所称 Z955895-DUMMY 在本目录/总装中写作 2955895_DUMMY，其同轴支承和 2737664 夹紧环圆柱面确定 A 轴线 Y=260.1、Z=955。",
            "spindle":"3595117_001_ASM 中 2971443_DUMMY_02 底面 Y=310.1、内孔轴位于 X=15、Z=1025。其余头箱零件随直线轴运动。四个 Z 导轨固定滑块随 X 滑座。",
            "linear":"固定的 2637088 纵轨支承 Y 滑座；横向 2893167 导轨固定在 Y 滑座；X 滑座承载 Z 滑块，竖直导轨随滑枕。",
            "door":"2999631 横梁的 R1230 与 3422872_TUERE_RUND 的 R1170 为同心圆柱，轴平行 CAD Y。55° 为显示开度。",
            "surface":"NX 对头罩饰件 2994432_FASE_NEU 的一处修剪面报告 1570104，减小至 0.02 mm 后该饰件仍有 17 条开边，集中在约 4.21 × 0.35 × 0.08 mm 范围。",
            "calibration":"A/C 正角按右手显示约定。厂商轴行程、限位和刀库额定容量未标定。"}
    }
    (OUT / geo_name).write_bytes(glb)
    (OUT / "assembly.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest["geometry"], ensure_ascii=False))


if __name__ == "__main__":
    main()
