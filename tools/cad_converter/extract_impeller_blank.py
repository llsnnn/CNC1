"""把随 AP238 提供的叶轮预制毛坯转换为占用初始化所用的封闭表面。

日期：2026-11-19，执行者：Codex。复用本目录的 Open Cascade 依赖。
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
from extract_impeller_stepnc import StepNC, local, references

VENDOR = Path(__file__).resolve().parent / "vendor"
if VENDOR.exists():
    sys.path.insert(0, str(VENDOR))

from OCP.BRep import BRep_Tool
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS

BLANK_ID = "id25329"
FINISHED_ID = "id6368"
DEFLECTION = 0.03
ANGULAR_DEFLECTION = 0.08

# 只桥接两份实体包含的几何和拓扑字段。交给 OCCT 解释 STEP 曲线、面和裁剪环。
FIELDS = {
    "Manifold_solid_brep": "Name Outer",
    "Closed_shell": "Name Cfs_faces",
    "Advanced_face": "Name Bounds Face_geometry Same_sense",
    "Face_outer_bound": "Name Bound Orientation",
    "Face_bound": "Name Bound Orientation",
    "Edge_loop": "Name Edge_list",
    "Oriented_edge": "Name * * Edge_element Orientation",
    "Edge_curve": "Name Edge_start Edge_end Edge_geometry Same_sense",
    "Vertex_point": "Name Vertex_geometry",
    "Cartesian_point": "Name Coordinates",
    "Direction": "Name Direction_ratios",
    "Circle": "Name Position Radius",
    "Axis2_placement_3d": "Name Location Axis Ref_direction",
    "Axis1_placement": "Name Location Axis",
    "Line": "Name Pnt Dir",
    "Vector": "Name Orientation Magnitude",
    "Plane": "Name Position",
    "Surface_of_revolution": "Name Swept_curve Axis_position",
    "Conical_surface": "Name Position Radius Semi_angle",
    "Cylindrical_surface": "Name Position Radius",
    "Toroidal_surface": "Name Position Major_radius Minor_radius",
    "Representation_item": "Name",
    "Geometric_representation_item": "",
    "Curve": "",
    "Bounded_curve": "",
    "Surface": "",
    "Bounded_surface": "",
    "B_spline_curve": "Degree Control_points_list Curve_form Closed_curve Self_intersect",
    "B_spline_surface": "U_degree V_degree Control_points_list Surface_form U_closed V_closed Self_intersect",
    "B_spline_curve_with_knots": "Knot_multiplicities Knots Knot_spec",
    "B_spline_surface_with_knots": "U_multiplicities V_multiplicities U_knots V_knots Knot_spec",
    "Rational_b_spline_curve": "Weights_data",
    "Rational_b_spline_surface": "Weights_data",
}
LIST_FIELDS = set(("Cfs_faces Bounds Edge_list Coordinates Direction_ratios Control_points_list "
                   "Knot_multiplicities Knots U_multiplicities V_multiplicities U_knots V_knots Weights_data").split())
ENUM_FIELDS = set(("Same_sense Orientation Closed_curve Self_intersect Curve_form Surface_form "
                   "U_closed V_closed Knot_spec").split())
START = """ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('AP238 impeller geometry subset'),'2;1');
FILE_NAME('impeller-blank.stp','2026-11-19T00:00:00',('Codex'),('BO CNC'),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);
#2=APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#3=PRODUCT_CONTEXT('',#2,'mechanical');
#4=PRODUCT('Impeller','Impeller','',(#3));
#5=PRODUCT_DEFINITION_FORMATION('','',#4);
#6=PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');
#7=PRODUCT_DEFINITION('design','',#5,#6);
#8=PRODUCT_DEFINITION_SHAPE('','',#7);
#9=SHAPE_DEFINITION_REPRESENTATION(#8,#10);
#11=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#12)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#13,#14,#15)) REPRESENTATION_CONTEXT('',''));
#12=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.001),#13,'distance_accuracy_value','');
#13=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
#14=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));
#15=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());
"""


def scalar(value):
    if re.fullmatch(r"id\d+", value):
        return "#" + value[2:]
    return value


def aggregate(value):
    return "(" + ",".join(map(scalar, value.split())) + ")"


def field(node, key):
    if key == "*":
        return key
    value = node.get(key)
    if value is None:
        child = next((element for element in node if local(element) == key), None)
        if child is None:
            return "$"
        if key in LIST_FIELDS:
            return "(" + ",".join(aggregate(element.text or "") for element in child) + ")"
        ids = references(child)
        if len(ids) != 1:
            raise ValueError(f"几何选择项不是单一实体: {node.attrib} {key}")
        return scalar(ids[0])
    if key == "Name":
        return "'" + value.replace("'", "''") + "'"
    if key in LIST_FIELDS:
        return aggregate(value)
    if key == "Semi_angle":
        # 源参数以度记录，转换后的 STEP 几何上下文用弧度。
        return repr(math.radians(float(value)))
    if key in ENUM_FIELDS and not value.startswith("id"):
        return {"true": ".T.", "false": ".F.", "unknown": ".U."}.get(value, f".{value.upper()}.")
    return scalar(value)


def step_record(node, complex_part=False):
    name = local(node)
    if name == "complexEntity":
        return "(" + " ".join(step_record(part, True) for part in sorted(node, key=local)) + ")"
    fields = FIELDS[name]
    if not complex_part and name.endswith("_with_knots"):
        fields = "Name " + FIELDS[name.removesuffix("_with_knots")] + " " + fields
    return f"{name.upper()}(" + ",".join(field(node, key) for key in fields.split()) + ")"


def load_solid(source, solid_id, temp_dir):
    target = Path(temp_dir) / f"{solid_id}.stp"
    pending = [solid_id]
    records = {}
    while pending:
        entity_id = pending.pop()
        if entity_id in records:
            continue
        records[entity_id] = step_record(source.entity(entity_id))
        pending.extend("id" + ref for ref in re.findall(r"#(\d+)", records[entity_id]))
    entities = "\n".join(f"{scalar(entity_id)}={record};" for entity_id, record in records.items())
    target.write_text(START + f"#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',({scalar(solid_id)}),#11);\n"
                      + entities + "\nENDSEC;\nEND-ISO-10303-21;\n", encoding="ascii")
    reader = STEPControl_Reader()
    if reader.ReadFile(str(target)) != IFSelect_RetDone or reader.TransferRoots() != 1:
        raise ValueError(f"OCCT 无法转换 AP238 实体 {solid_id}")
    shape = reader.OneShape()
    solids = TopExp_Explorer(shape, TopAbs_SOLID)
    if not solids.More():
        raise ValueError(f"几何不包含实体: {solid_id}")
    solid = TopoDS.Solid_s(solids.Current())
    solids.Next()
    if solids.More():
        raise ValueError(f"几何包含多个实体: {solid_id}")
    return solid


def tessellate(solid):
    if not BRepMesh_IncrementalMesh(solid, DEFLECTION, False, ANGULAR_DEFLECTION, True).IsDone():
        raise ValueError("OCCT 未完成毛坯离散化")
    vertices, indices, vertex_map = [], [], {}
    edge_use = Counter()
    faces = TopExp_Explorer(solid, TopAbs_FACE)
    while faces.More():
        face = TopoDS.Face_s(faces.Current())
        location = TopLoc_Location()
        mesh = BRep_Tool.Triangulation_s(face, location)
        if mesh is None:
            raise ValueError("毛坯存在未生成网格的面")
        node_map = {}
        for n in range(1, mesh.NbNodes() + 1):
            position = mesh.Node(n).Transformed(location.Transformation())
            point = tuple(round(value, 5) for value in position.Coord())
            if point not in vertex_map:
                vertex_map[point] = len(vertices) // 3
                vertices.extend(point)
            node_map[n] = vertex_map[point]
        for n in range(1, mesh.NbTriangles() + 1):
            a, b, c = (node_map[i] for i in mesh.Triangle(n).Get())
            if len({a, b, c}) < 3:
                continue
            if face.Orientation() == TopAbs_REVERSED:
                b, c = c, b
            indices.extend((a, b, c))
            edge_use.update(tuple(sorted(edge)) for edge in ((a, b), (b, c), (c, a)))
        faces.Next()
    return vertices, indices, Counter(edge_use.values())


def main():
    source = StepNC(ROOT / "demo/impeller_alternate_1.238")
    with tempfile.TemporaryDirectory(dir=ROOT / ".codex") as temp_dir:
        solid = load_solid(source, BLANK_ID, temp_dir)
        if not BRepCheck_Analyzer(solid).IsValid():
            raise ValueError("AP238 毛坯 BREP 未通过 OCCT 实体验证")
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, props)
        vertices, indices, edge_histogram = tessellate(solid)
        if set(edge_histogram) != {2}:
            raise ValueError(f"毛坯离散网格未闭合: {dict(edge_histogram)}")
    bounds = [[min(vertices[axis::3]), max(vertices[axis::3])] for axis in range(3)]
    result = {"format": "bo-cnc-impeller-blank-v1", "source": {
        "file": "demo/impeller_alternate_1.238", "sha256": hashlib.sha256(source.raw).hexdigest(),
        "solid": BLANK_ID, "finishedSolid": FINISHED_ID, "blankDatum": "id25918",
        "blankDatumZMm": source.vector(source.entity("id25918").get("Location"))[2],
    }, "bounds": bounds, "cadVolumeMm3": props.Mass(), "cadValid": True,
        "deflectionMm": DEFLECTION, "angularDeflectionRad": ANGULAR_DEFLECTION,
        "edgeUseHistogram": dict(edge_histogram), "vertices": vertices, "indices": indices}
    target = ROOT / "assets/programs/impeller-blank.json"
    target.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({key: value for key, value in result.items() if key not in {"vertices", "indices"}}, indent=2))
    print(f"{len(vertices)//3} points, {len(indices)//3} triangles, {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()
