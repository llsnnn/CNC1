"""以 Open Cascade 检查 STEP/XCAF 实体、名称、颜色与边界框。"""

from __future__ import annotations

import json
import sys
from pathlib import Path

VENDOR = Path(__file__).resolve().parent / "vendor"
sys.path.insert(0, str(VENDOR))

from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.Quantity import Quantity_Color
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_DocumentTool
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.STEPCAFControl import STEPCAFControl_Reader


def label_name(label) -> str:
    name = TDataStd_Name()
    if label.FindAttribute(TDataStd_Name.GetID_s(), name):
        return name.Get().ToExtString()
    return ""


def bounds(shape) -> list[float]:
    box = Bnd_Box()
    BRepBndLib.Add_s(shape, box, True)
    if box.IsVoid():
        return []
    return [float(x) for x in box.Get()]


def shape_color(color_tool, shape):
    for color_type in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        color = Quantity_Color()
        if color_tool.GetColor(shape, color_type, color):
            return [float(color.Red()), float(color.Green()), float(color.Blue())]
    return None


def main(path: Path, report: Path) -> None:
    app = XCAFApp_Application.GetApplication_s()
    doc = TDocStd_Document(TCollection_ExtendedString("haas_inspection"))
    app.NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc)

    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    reader.SetLayerMode(True)
    reader.SetPropsMode(True)
    read_status = reader.ReadFile(str(path))
    if read_status != 1:
        raise RuntimeError(f"STEP 读取失败: status={read_status}")
    transferred = reader.Transfer(doc)
    if not transferred:
        raise RuntimeError("STEPCAFControl_Reader.Transfer 未成功")

    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    roots = TDF_LabelSequence()
    shape_tool.GetFreeShapes(roots)

    records = []
    for root_index in range(1, roots.Length() + 1):
        root = roots.Value(root_index)
        shape = shape_tool.GetShape_s(root)
        solids = []
        explorer = TopExp_Explorer(shape, TopAbs_SOLID)
        while explorer.More():
            solid = explorer.Current()
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(solid, props)
            solids.append(
                {
                    "name": "",
                    "bbox": bounds(solid),
                    "color": shape_color(color_tool, solid),
                    "volumeMm3": float(props.Mass()),
                    "valid": BRepCheck_Analyzer(solid, True).IsValid(),
                }
            )
            explorer.Next()

        components = TDF_LabelSequence()
        is_assembly = shape_tool.IsAssembly_s(root)
        component_labels = shape_tool.GetComponents_s(root, components, False) if is_assembly else False
        records.append(
            {
                "rootLabel": root.Tag(),
                "name": label_name(root),
                "isAssembly": bool(is_assembly),
                "hasComponentLabels": bool(component_labels),
                "componentCount": components.Length(),
                "bbox": bounds(shape),
                "solidCount": len(solids),
                "solids": solids,
            }
        )

    result = {"source": str(path), "rootCount": roots.Length(), "roots": records}
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("用法: inspect_step.py <input.step> <report.json>")
    main(Path(sys.argv[1]), Path(sys.argv[2]))
