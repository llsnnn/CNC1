"""测试 OCCT XCAF glTF 二进制导出器是否保留 STEP 色彩与几何。"""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))

from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Message import Message_ProgressRange
from OCP.RWGltf import RWGltf_CafWriter
from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
from OCP.TColStd import TColStd_IndexedDataMapOfStringString
from OCP.TDF import TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.XCAFApp import XCAFApp_Application
from OCP.XCAFDoc import XCAFDoc_DocumentTool
from OCP.STEPCAFControl import STEPCAFControl_Reader


def main(source: Path, output: Path) -> None:
    app = XCAFApp_Application.GetApplication_s()
    doc = TDocStd_Document(TCollection_ExtendedString("haas_export_test"))
    app.NewDocument(TCollection_ExtendedString("MDTV-XCAF"), doc)
    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    if reader.ReadFile(str(source)) != 1 or not reader.Transfer(doc):
        raise RuntimeError("STEP 导入失败")
    roots = TDF_LabelSequence()
    XCAFDoc_DocumentTool.ShapeTool_s(doc.Main()).GetFreeShapes(roots)
    for index in range(1, roots.Length() + 1):
        shape = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main()).GetShape_s(roots.Value(index))
        BRepMesh_IncrementalMesh(shape, 0.6, False, 0.35, True).Perform()
    writer = RWGltf_CafWriter(TCollection_AsciiString(str(output)), True)
    ok = writer.Perform(doc, TColStd_IndexedDataMapOfStringString(), Message_ProgressRange())
    print(f"ok={ok} output={output} bytes={output.stat().st_size if output.exists() else 0}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
