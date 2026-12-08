"""本机 OCCT 基准。由 material-precision.test.mjs 传入四种直槽的尺寸。"""
from __future__ import annotations

import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools/cad_converter/vendor"))

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakePrism, BRepPrimAPI_MakeRevol
from OCP.GC import GC_MakeArcOfCircle
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopTools import TopTools_ListOfShape
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Vec


def side_profile(tool, depth):
    """返回从刀尖向上的截面边。中间点仅用于定义解析圆弧。"""
    shape = tool["shape"]
    radius = tool["radius"]
    if shape == "flat":
        return [[(radius, 0), (radius, depth)]]
    round_radius = tool["cornerRadius"] if shape == "bull" else tool["ballRadius"]
    offset = radius - round_radius if shape == "bull" else 0
    angle = math.pi / 2 - math.radians(tool.get("taperAngle", 0))
    if depth < round_radius * (1 - math.cos(angle)):
        angle = math.acos(1 - depth / round_radius)

    def on_arc(theta):
        return offset + round_radius * math.sin(theta), round_radius * (1 - math.cos(theta))

    join = on_arc(angle)
    edges = [[on_arc(0), on_arc(angle / 2), join]]
    if depth - join[1] > 1e-9:
        outer_radius = join[0] + math.tan(math.radians(tool.get("taperAngle", 0))) * (depth - join[1])
        edges.append([join, (outer_radius, depth)])
    return edges


def profile_face(x, depth, tool, half):
    side = side_profile(tool, depth)
    bottom = side[0][0]
    top = side[-1][-1]
    edges = BRepBuilderAPI_MakeWire()

    def append(points, sign=1):
        points = [gp_Pnt(x, sign * radius, axial - depth) for radius, axial in points]
        if points[0].Distance(points[-1]) < 1e-9:
            return
        if len(points) == 3:
            curve = GC_MakeArcOfCircle(*points).Value()
            edge = BRepBuilderAPI_MakeEdge(curve).Edge()
        else:
            edge = BRepBuilderAPI_MakeEdge(*points).Edge()
        edges.Add(edge)

    if half:
        append([(0, 0), bottom], half)
        for edge in side:
            append(edge, half)
        append([top, (0, depth)], half)
        append([(0, depth), (0, 0)])
    else:
        append([(-bottom[0], 0), bottom])
        for edge in side:
            append(edge)
        append([top, (-top[0], depth)])
        for edge in reversed(side):
            append(list(reversed(edge)), -1)
    if not edges.IsDone():
        raise ValueError(f"{tool['shape']} 截面线框构建失败")
    face = BRepBuilderAPI_MakeFace(edges.Wire(), True)
    if not face.IsDone():
        raise ValueError(f"{tool['shape']} 截面无法构成平面")
    return face.Face()


def boolean(operation, argument, tool):
    arguments, tools = TopTools_ListOfShape(), TopTools_ListOfShape()
    arguments.Append(argument)
    tools.Append(tool)
    operation.SetArguments(arguments)
    operation.SetTools(tools)
    operation.SetNonDestructive(True)
    operation.Build()
    if not operation.IsDone():
        raise ValueError("OCCT 实体布尔失败")
    return operation.Shape()


def swept_slot(slot, tool):
    first, last, depth = slot["xStart"], slot["xEnd"], slot["depth"]
    # 同一高度的截面由沿 X 平移的矩形及两端半圆组成。
    center = BRepPrimAPI_MakePrism(profile_face(first, depth, tool, 0), gp_Vec(last - first, 0, 0)).Shape()
    for x, half in ((first, 1), (last, -1)):
        axis = gp_Ax1(gp_Pnt(x, 0, -depth), gp_Dir(0, 0, 1))
        cap = BRepPrimAPI_MakeRevol(profile_face(x, depth, tool, half), axis, math.pi).Shape()
        center = boolean(BRepAlgoAPI_Fuse(), center, cap)
    return center


def volume(shape):
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, props, 1e-11, True)
    return props.Mass()


def count_solids(shape):
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    count = 0
    while explorer.More():
        count += 1
        explorer.Next()
    return count


def main():
    fixture = json.load(sys.stdin)
    width, length, depth = (fixture["dimensions"][name] for name in ("width", "length", "depth"))
    blank = BRepPrimAPI_MakeBox(gp_Pnt(-width / 2, -length / 2, -depth), width, length, depth).Shape()
    blank_volume = volume(blank)
    result = []
    for tool in fixture["tools"]:
        sweep = swept_slot(fixture["slot"], tool)
        remaining = boolean(BRepAlgoAPI_Cut(), blank, sweep)
        result.append({
            "tool": tool["shape"],
            "sweepVolumeMm3": volume(sweep),
            "removedVolumeMm3": blank_volume - volume(remaining),
            "sweptSolids": count_solids(sweep),
            "remainingSolids": count_solids(remaining),
            "valid": BRepCheck_Analyzer(sweep).IsValid() and BRepCheck_Analyzer(remaining).IsValid(),
        })
    print(json.dumps(result))


if __name__ == "__main__":
    main()
