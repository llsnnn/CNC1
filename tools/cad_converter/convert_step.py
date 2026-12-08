"""将 STEP 多实体模型离线转换为带实体节点名与颜色的 GLB。"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import sys
import tempfile
from collections import Counter
from pathlib import Path

# 本机调试时可使用项目内的临时依赖目录；正式复现使用 requirements.txt 安装。
VENDOR = Path(__file__).resolve().parent / "vendor"
if VENDOR.exists():
    sys.path.insert(0, str(VENDOR))

from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRep import BRep_Tool
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GProp import GProp_GProps
from OCP.Message import Message_ProgressRange
from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
from OCP.RWGltf import RWGltf_CafWriter
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
from OCP.TColStd import TColStd_IndexedDataMapOfStringString
from OCP.TDF import TDF_LabelSequence
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import (
    XCAFDoc_ColorGen,
    XCAFDoc_ColorSurf,
    XCAFDoc_DocumentTool,
)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def make_document(app, title: str):
    document = TDocStd_Document(TCollection_ExtendedString(title))
    app.NewDocument(TCollection_ExtendedString("MDTV-XCAF"), document)
    return document


def shape_bounds(shape) -> list[float]:
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    if box.IsVoid():
        return []
    return [float(value) for value in box.Get()]


def read_color(color_tool, shape):
    for color_type in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        color = Quantity_Color()
        if color_tool.GetColor(shape, color_type, color):
            return [float(color.Red()), float(color.Green()), float(color.Blue())]
    return None


def inspect_solids(source_doc):
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(source_doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(source_doc.Main())
    roots = TDF_LabelSequence()
    shape_tool.GetFreeShapes(roots)

    if roots.Length() != 1:
        raise RuntimeError(f"预期单个 STEP 产品根节点，实际 {roots.Length()} 个")

    root = roots.Value(1)
    root_shape = shape_tool.GetShape_s(root)
    solids = []
    explorer = TopExp_Explorer(root_shape, TopAbs_SOLID)
    while explorer.More():
        solid = explorer.Current()
        properties = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, properties)
        face_colors = Counter()
        face_shapes = []
        faces = TopExp_Explorer(solid, TopAbs_FACE)
        while faces.More():
            face = faces.Current()
            color = read_color(color_tool, face)
            face_shapes.append((face, color))
            if color is not None:
                face_colors[tuple(round(channel, 6) for channel in color)] += 1
            faces.Next()

        solids.append(
            {
                "shape": solid,
                "bounds": shape_bounds(solid),
                "color": read_color(color_tool, solid),
                "faceColors": face_shapes,
                "faceColorCounts": face_colors,
                "faceCount": len(face_shapes),
                "volumeMm3": float(properties.Mass()),
                "valid": bool(BRepCheck_Analyzer(solid, True).IsValid()),
            }
        )
        explorer.Next()

    # STEP 源无零件名；沿源文件实体出现顺序分配稳定 ID，并由文件哈希锁定来源。
    for index, solid in enumerate(solids, start=1):
        solid["id"] = f"entity-{index:03d}"
    return root, solids


def add_colored_entity(target_shape_tool, target_color_tool, solid_record):
    label = target_shape_tool.AddShape(solid_record["shape"], False, False)
    TDataStd_Name.Set_s(label, TCollection_ExtendedString(solid_record["id"]))

    fallback_color = solid_record["color"]
    if fallback_color:
        target_color_tool.SetColor(
            label, Quantity_Color(*fallback_color, Quantity_TOC_RGB), XCAFDoc_ColorGen
        )

    for face, color in solid_record["faceColors"]:
        if color is None:
            continue
        face_label = target_shape_tool.AddSubShape(label, face)
        if not face_label.IsNull():
            target_color_tool.SetColor(
                face_label, Quantity_Color(*color, Quantity_TOC_RGB), XCAFDoc_ColorSurf
            )


def glb_json(path: Path):
    data = path.read_bytes()
    if len(data) < 20:
        raise RuntimeError("GLB 文件头过短")
    magic, version, total_length = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67 or version != 2 or total_length != len(data):
        raise RuntimeError("GLB 文件头无效")
    json_length, json_type = struct.unpack_from("<II", data, 12)
    if json_type != 0x4E4F534A or 20 + json_length > len(data):
        raise RuntimeError("GLB JSON 数据块无效")
    return data, json.loads(data[20 : 20 + json_length].decode("utf-8")), json_length


def add_asset_metadata(path: Path, metadata: dict) -> dict:
    data, document, json_length = glb_json(path)
    document.setdefault("asset", {}).setdefault("extras", {}).update(metadata)
    encoded = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    padding = (-len(encoded)) % 4
    encoded += b" " * padding
    remaining = data[20 + json_length :]
    result = bytearray()
    result.extend(struct.pack("<III", 0x46546C67, 2, 20 + len(encoded) + len(remaining)))
    result.extend(struct.pack("<II", len(encoded), 0x4E4F534A))
    result.extend(encoded)
    result.extend(remaining)
    path.write_bytes(result)
    return document


def part_manifest(solid: dict) -> dict:
    bounds = solid["bounds"]
    dimensions = [bounds[index + 3] - bounds[index] for index in range(3)]
    color_counts = [
        {"linearRgb": list(color), "faceCount": count}
        for color, count in sorted(solid["faceColorCounts"].items())
    ]
    return {
        "id": solid["id"],
        "sourceName": None,
        "boundsCadMm": bounds,
        "dimensionsMm": dimensions,
        "volumeMm3": solid["volumeMm3"],
        "faceCount": solid["faceCount"],
        "validAccordingToOpenCascade": solid["valid"],
        "primaryColorLinearRgb": solid["color"],
        "faceColors": color_counts,
        "meshingStatusFlags": solid["meshingStatusFlags"],
    }


def triangulated_bounds(solid) -> tuple[list[float], int, int]:
    minimum = [float("inf")] * 3
    maximum = [float("-inf")] * 3
    triangulated_face_count = 0
    missing_face_count = 0
    faces = TopExp_Explorer(solid, TopAbs_FACE)
    while faces.More():
        face = TopoDS.Face_s(faces.Current())
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation_s(face, location)
        if triangulation is None:
            missing_face_count += 1
            faces.Next()
            continue
        triangulated_face_count += 1
        for index in range(1, triangulation.NbNodes() + 1):
            point = triangulation.Node(index).Transformed(location.Transformation())
            xyz = [point.X(), point.Y(), point.Z()]
            for axis in range(3):
                minimum[axis] = min(minimum[axis], xyz[axis])
                maximum[axis] = max(maximum[axis], xyz[axis])
        faces.Next()
    if triangulated_face_count == 0:
        raise RuntimeError("OCCT 三角化未输出任何面")
    return minimum + maximum, triangulated_face_count, missing_face_count


def convert_into(
    source: Path,
    output_dir: Path,
    linear_deflection: float,
    angular_deflection: float,
    *,
    model_id: str = "haas-mill",
    display_name: str = "Haas VF-2 精细铣床",
    expected_solids: int | None = 49,
    geometry_filename: str = "haas.glb",
    compatible_systems: list[str] | None = None,
    allow_missing_faces: bool = False,
    strict_mesh_bounds: bool = True,
):
    if not source.is_file():
        raise FileNotFoundError(source)
    if linear_deflection <= 0 or angular_deflection <= 0:
        raise ValueError("三角化公差必须为正数")

    source_hash = sha256(source)
    app = XCAFApp_Application.GetApplication_s()
    source_doc = make_document(app, f"{model_id}_source")
    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    reader.SetLayerMode(True)
    reader.SetPropsMode(True)
    read_status = reader.ReadFile(str(source))
    if read_status != 1 or not reader.Transfer(source_doc):
        raise RuntimeError(f"STEPCAFControl 读取/传输失败，状态码 {read_status}")

    source_root, solids = inspect_solids(source_doc)
    if expected_solids is not None and len(solids) != expected_solids:
        raise RuntimeError(f"STEP 源实体数变化，预期 {expected_solids}，实际 {len(solids)}")

    # 写入一个含 49 个独立节点的场景，避免把无运动元数据的多实体焊成单网格。
    target_doc = make_document(app, f"{model_id}_entities")
    target_main = target_doc.Main()
    target_shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(target_main)
    target_color_tool = XCAFDoc_DocumentTool.ColorTool_s(target_main)
    for solid in solids:
        add_colored_entity(target_shape_tool, target_color_tool, solid)
        mesher = BRepMesh_IncrementalMesh(
            solid["shape"], linear_deflection, False, angular_deflection, True
        )
        mesher.Perform()
        solid["meshingStatusFlags"] = int(mesher.GetStatusFlags())
        bounds, face_count, missing_count = triangulated_bounds(solid["shape"])
        solid["triangulatedBoundsCadMm"] = bounds
        solid["triangulatedFaceCount"] = face_count
        solid["missingTriangulatedFaces"] = missing_count
        if missing_count and not allow_missing_faces:
            raise RuntimeError(f"{solid['id']} 三角化缺少 {missing_count} 个面")

    output_dir.mkdir(parents=True, exist_ok=True)
    geometry_path = output_dir / geometry_filename
    writer = RWGltf_CafWriter(TCollection_AsciiString(str(geometry_path)), True)
    writer.SetMergeFaces(True)
    export_ok = writer.Perform(
        target_doc,
        TColStd_IndexedDataMapOfStringString(),
        Message_ProgressRange(),
    )
    if not export_ok:
        raise RuntimeError("Open Cascade glTF/GLB 导出失败")

    gltf = add_asset_metadata(
        geometry_path,
        {
            "vertexCoordinateUnits": "mm",
            "sourceStepSha256": source_hash,
            "entityNodePrefix": "entity-",
            "modelId": model_id,
        },
    )
    expected_nodes = [solid["id"] for solid in solids]
    actual_nodes = [node.get("name") for node in gltf.get("nodes", [])]
    if actual_nodes != expected_nodes:
        raise RuntimeError(
            "GLB 节点名/数量与输入实体不匹配: "
            f"expected={expected_nodes[:3]}...{len(expected_nodes)}, "
            f"actual={actual_nodes[:3]}...{len(actual_nodes)}"
        )

    mesh_stats = []
    for node in gltf["nodes"]:
        if "mesh" not in node:
            raise RuntimeError(f"GLB 节点缺少网格: {node.get('name')}")
        mesh = gltf["meshes"][node["mesh"]]
        triangle_count = 0
        minimum = [float("inf")] * 3
        maximum = [float("-inf")] * 3
        for primitive in mesh["primitives"]:
            index_accessor = primitive.get("indices")
            if index_accessor is not None:
                triangle_count += gltf["accessors"][index_accessor]["count"] // 3
            position_accessor = gltf["accessors"][primitive["attributes"]["POSITION"]]
            for axis in range(3):
                minimum[axis] = min(minimum[axis], position_accessor["min"][axis])
                maximum[axis] = max(maximum[axis], position_accessor["max"][axis])
        if triangle_count <= 0:
            raise RuntimeError(f"GLB 节点无三角面: {node['name']}")
        solid = solids[len(mesh_stats)]
        glb_bounds = minimum + maximum
        difference = max(
            abs(left - right)
            for left, right in zip(glb_bounds, solid["triangulatedBoundsCadMm"])
        )
        if strict_mesh_bounds and difference > 0.001:
            raise RuntimeError(f"{solid['id']} GLB/OCCT 三角网格边界差 {difference} mm")
        mesh_stats.append(
            {
                "id": node["name"],
                "mesh": node["mesh"],
                "primitiveCount": len(mesh["primitives"]),
                "triangleCount": triangle_count,
                "boundsGlbMm": glb_bounds,
                "occtTriangulationBoundsErrorMm": difference,
                "triangulatedFaceCount": solid["triangulatedFaceCount"],
                "missingTriangulatedFaceCount": solid["missingTriangulatedFaces"],
            }
        )

    root_shape_bounds = shape_bounds(XCAFDoc_DocumentTool.ShapeTool_s(source_doc.Main()).GetShape_s(source_root))
    parts = [part_manifest(solid) for solid in solids]
    for part, mesh in zip(parts, mesh_stats):
        part["sourceBrepBoundsCadMm"] = part["boundsCadMm"]
        part["boundsCadMm"] = mesh["boundsGlbMm"]
        part["dimensionsMm"] = [
            part["boundsCadMm"][axis + 3] - part["boundsCadMm"][axis]
            for axis in range(3)
        ]
        part["boundsMeaning"] = "实际显示网格的边界；另保留 BRep 原曲面保守边界，曲面修剪域可使保守边界过宽。"
    valid_count = sum(1 for solid in solids if solid["valid"])
    assets = []
    for path in sorted(source.parent.iterdir(), key=lambda item: item.name.casefold()):
        if path.is_file():
            item = {"path": path.name, "bytes": path.stat().st_size, "extension": path.suffix}
            if path.suffix.casefold() in {".step", ".stp", ".sldprt", ".sldasm", ".prt"}:
                item["sha256"] = sha256(path)
            assets.append(item)

    config = {
        "schemaVersion": 1,
        "modelId": model_id,
        "displayName": display_name,
        "machineModelEvidence": "离线 STEP/AP214 装配转换；型号和运动学以项目配置与资产证据为准。",
        "compatibleSystems": compatible_systems or ["mill"],
        "geometry": {
            "file": geometry_filename,
            "sha256": sha256(geometry_path),
            "units": "mm",
            "nodeCount": len(gltf["nodes"]),
            "globalCoordinatesRetained": True,
            "assemblyTransformAppliedByExporter": False,
        },
        "source": {
            "file": source.name,
            "format": "STEP AP214",
            "sha256": source_hash,
            "lengthUnit": "mm (STEP SI_UNIT .MILLI. METRE)",
            "importSystemEvidence": "STEP header and local asset manifest; no external conversion service.",
            "productName": display_name,
            "topLevelProductCount": 1,
            "assemblyOccurrences": None,
            "sourcePartNamesAvailable": False,
        },
        "coordinateSystem": {
            "axesCad": {
                "x": [1, 0, 0],
                "y": [0, 0, -1],
                "z": [0, 1, 0],
            },
            "cadAxisInterpretation": {
                "x": "横跨工作台宽度；由 table 实体的 X 范围支持。",
                "y": "竖直；工作台顶面平面法向为 CAD +Y。",
                "z": "机床前后深度；门/台面/主轴相对位置支持该映射。",
            },
            "machineVectorFormula": "[X,Y,Z]machine=[X,-Z,Y]cad",
            "sceneFormulaWithModelScale": "scene=(2.1*X, 28+stockDepth*2.1+2.1*Z, -2.1*Y); CAD geometry root translation must align the chosen table point once.",
            "translationAndWorkOffsets": "未编码进 GLB；适配层需单次校准。",
        },
        "calibration": {
            "tableSurfaceOriginCadMm": [2446.900, 775.734359, -519.073],
            "tableSurfaceEvidence": "entity-002 顶面由多个法向 CAD +Y 的平行槽台面组成，顶面 Y=775.734 mm，X/Z 中心取顶面边界范围中心；几何中心不等于厂商工件零点。",
            "spindleAxisCandidate": {
                "entity": "entity-010",
                "axisOriginCadMm": [2416.195980208405, 2202.1800000000003, -740.6766110912208],
                "axisDirectionCad": [0, -1, 0],
                "axisProjectionToTableTopCadMm": [2416.195980208405, 775.734358546496, -740.6766110912208],
                "evidence": "entity-010 内有半径约211.325 mm、轴向平行 CAD -Y 的圆柱面。圆柱面表明头箱内有竖直轴线，但大尺寸表面属于壳体/头箱轮廓，非独立转子。",
                "nosePlaneCadMm": None,
                "status": "axis candidate only; spindle nose datum is not separately identifiable",
            },
            "geometricSpindleInterfaceCadMm": [2416.195980208405, 1186.18, -740.6766110912208],
            "geometricSpindleInterfaceEvidence": "entity-010 的竖直圆柱轴线与底水平平面 Y=1186.18 mm 的交点。此为显示挂接参考，非厂商锥孔量规线或量测鼻端。",
            "status": "geometric display anchors established; machine zero, taper gauge line and axis travel unverified",
        },
        "groups": {
            "tableCandidates": ["entity-002"],
            "spindleHousingCandidates": ["entity-010"],
            "pairedDoorCandidates": ["entity-003", "entity-004"],
            "rotor": [],
            "demoToolOrStock": [],
            "doorTravelMm": None,
            "doorCandidatesWithHandles": [
                {"nodes": ["entity-003", "entity-006"], "outwardDirectionCad": [-1, 0, 0]},
                {"nodes": ["entity-004", "entity-007"], "outwardDirectionCad": [1, 0, 0]},
            ],
            "shellCandidates": ["entity-034", "entity-035"],
            "baseBodyCandidates": ["entity-001", "entity-005"],
            "columnCandidates": ["entity-036"],
            "motionGroupsVerified": False,
        },
        "displayEnvelopeMm": {
            "boundsCadMm": root_shape_bounds,
            "dimensionsMm": [
                root_shape_bounds[i + 3] - root_shape_bounds[i] for i in range(3)
            ],
            "meaning": "CAD 静态外包围盒，不是机床行程、软限位或工作空间。",
        },
        "triangulation": {
            "linearDeflectionMm": linear_deflection,
            "angularDeflectionRad": angular_deflection,
            "angularDeflectionDegrees": math.degrees(angular_deflection),
            "mergeFacesWithinEntity": True,
        },
        "kernelValidation": {
            "engine": "Open Cascade via cadquery-ocp 7.9.3.1.1",
            "solidCount": len(solids),
            "validSolidCount": valid_count,
            "invalidEntityIds": [s["id"] for s in solids if not s["valid"]],
            "warning": "NX CNC.log 与 OCP 的实体有效性校验结论不同；保留原始实体，不做自动修复。GLB 网格导出需逐节点检查。",
        },
        "entities": parts,
        "inventory": assets,
        "conversion": {
            "tool": "Open Cascade STEPCAFControl_Reader + RWGltf_CafWriter",
            "toolLicense": "cadquery-ocp binding distribution: Apache-2.0; underlying OCCT: LGPL-2.1 with OCCT exception; transitive VTK distribution: BSD.",
            "command": "python tools/cad_converter/convert_step.py <input.step> <output-dir>",
            "triangleMeshes": mesh_stats,
        },
    }

    config_path = output_dir / "config.json"
    config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    report_path = output_dir / "conversion-report.json"
    report_path.write_text(
        json.dumps(
            {
                "source": str(source),
                "sourceSha256": source_hash,
                "geometry": str(geometry_path),
                "geometrySha256": config["geometry"]["sha256"],
                "config": str(config_path),
                "entityCount": len(solids),
                "glbNodeCount": len(gltf["nodes"]),
                "validSolidCount": valid_count,
                "invalidEntityIds": config["kernelValidation"]["invalidEntityIds"],
                "triangleCount": sum(item["triangleCount"] for item in mesh_stats),
                "meshStats": mesh_stats,
                "parameters": {"linearDeflectionMm": linear_deflection, "angularDeflectionRad": angular_deflection},
                "converterSha256": sha256(Path(__file__)),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "geometry": str(geometry_path),
                "config": str(config_path),
                "report": str(report_path),
                "sourceSha256": source_hash,
                "geometrySha256": config["geometry"]["sha256"],
                "nodeCount": len(gltf["nodes"]),
                "validSolids": f"{valid_count}/{len(solids)}",
                "invalid": config["kernelValidation"]["invalidEntityIds"],
                "triangles": sum(item["triangleCount"] for item in mesh_stats),
                "bytes": geometry_path.stat().st_size,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


def convert(
    source: Path,
    output_dir: Path,
    linear_deflection: float,
    angular_deflection: float,
    force: bool = False,
    *,
    model_id: str = "haas-mill",
    display_name: str = "Haas VF-2 精细铣床",
    expected_solids: int | None = 49,
    geometry_filename: str = "haas.glb",
    compatible_systems: list[str] | None = None,
    allow_missing_faces: bool = False,
    strict_mesh_bounds: bool = True,
):
    source = source.resolve()
    output_dir = output_dir.resolve()
    if not source.is_file():
        raise FileNotFoundError(source)
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    report_path = output_dir / "conversion-report.json"
    parameters = {
        "linearDeflectionMm": linear_deflection,
        "angularDeflectionRad": angular_deflection,
        "modelId": model_id,
        "expectedSolids": expected_solids,
        "geometryFilename": geometry_filename,
        "allowMissingFaces": allow_missing_faces,
        "strictMeshBounds": strict_mesh_bounds,
    }
    if report_path.is_file() and not force:
        try:
            old_report = json.loads(report_path.read_text(encoding="utf-8"))
            geometry_path = output_dir / geometry_filename
            config_path = output_dir / "config.json"
            cache_matches = (
                old_report.get("sourceSha256") == sha256(source)
                and old_report.get("converterSha256") == sha256(Path(__file__))
                and old_report.get("parameters") == parameters
                and geometry_path.is_file()
                and config_path.is_file()
                and old_report.get("geometrySha256") == sha256(geometry_path)
            )
            if cache_matches:
                print(json.dumps({"cacheHit": True, "geometry": str(geometry_path), "report": str(report_path)}, ensure_ascii=False))
                return
        except (OSError, ValueError, KeyError):
            # 缓存损坏时重新转换；先不触碰最后一次可用结果。
            pass

    # 在同盘临时目录构建并检查全部文件，成功后才提交显示资源与报告。
    with tempfile.TemporaryDirectory(prefix="haas-convert-", dir=output_dir.parent) as temporary:
        staging = Path(temporary)
        convert_into(
            source,
            staging,
            linear_deflection,
            angular_deflection,
            model_id=model_id,
            display_name=display_name,
            expected_solids=expected_solids,
            geometry_filename=geometry_filename,
            compatible_systems=compatible_systems,
            allow_missing_faces=allow_missing_faces,
            strict_mesh_bounds=strict_mesh_bounds,
        )
        staged_report_path = staging / "conversion-report.json"
        report = json.loads(staged_report_path.read_text(encoding="utf-8"))
        report["geometry"] = str(output_dir / geometry_filename)
        report["config"] = str(output_dir / "config.json")
        staged_report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        output_dir.mkdir(parents=True, exist_ok=True)
        for name in (geometry_filename, "config.json", "conversion-report.json"):
            (staging / name).replace(output_dir / name)
    print(json.dumps({"cacheHit": False, "geometry": str(output_dir / geometry_filename), "report": str(report_path)}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="离线转换多实体 STEP 为独立节点 GLB")
    parser.add_argument("input", type=Path, help="STEP/STP 输入文件")
    parser.add_argument("output_dir", type=Path, help="GLB、配置和报告输出目录")
    parser.add_argument("--linear-deflection", type=float, default=0.45, help="线性三角化公差，单位 mm")
    parser.add_argument("--angular-deflection", type=float, default=0.25, help="角度三角化公差，单位 rad")
    parser.add_argument("--force", action="store_true", help="忽略源/参数一致的转换缓存")
    parser.add_argument("--model-id", default="haas-mill", help="模型注册 ID")
    parser.add_argument("--display-name", default="Haas VF-2 精细铣床", help="模型显示名")
    parser.add_argument("--expected-solids", type=int, default=49, help="预期实体数；传 -1 禁用数量校验")
    parser.add_argument("--geometry-filename", default="haas.glb", help="输出 GLB 文件名")
    parser.add_argument("--compatible-system", action="append", dest="compatible_systems", default=None, help="兼容控制系统，可重复指定")
    parser.add_argument("--allow-missing-faces", action="store_true", help="保留缺少三角化面的实体并在报告中记录警告")
    parser.add_argument("--allow-mesh-bound-mismatch", action="store_true", help="允许 GLB 局部 accessor 与 OCCT 世界边界不一致，并在报告中保留差值")
    args = parser.parse_args()
    convert(
        args.input,
        args.output_dir,
        args.linear_deflection,
        args.angular_deflection,
        args.force,
        model_id=args.model_id,
        display_name=args.display_name,
        expected_solids=None if args.expected_solids < 0 else args.expected_solids,
        geometry_filename=args.geometry_filename,
        compatible_systems=args.compatible_systems,
        allow_missing_faces=args.allow_missing_faces,
        strict_mesh_bounds=not args.allow_mesh_bound_mismatch,
    )


if __name__ == "__main__":
    main()
