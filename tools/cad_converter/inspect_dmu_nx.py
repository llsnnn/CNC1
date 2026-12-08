"""用 NXOpen 从指定总装递归提取安装实例、刚体变换及圆柱、圆锥和平面。"""
import json
from pathlib import Path
import traceback
import ctypes as ct

import NXOpen
import NXOpen.Assemblies
import NXOpen.Features
import NXOpen.UF

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / ".codex/dmu-nx-occurrences.json"

class StlDiagnostic(ct.Structure):
    _fields_ = [("error", ct.c_int), ("tag", ct.c_uint), ("related", ct.c_int),
                ("first", ct.c_double * 3), ("last", ct.c_double * 3)]


def main():
    session = NXOpen.Session.GetSession()
    uf = ct.CDLL("libufun.dll")
    vec = ct.c_double * 3
    box = ct.c_double * 6
    cache = ROOT / ".codex/dmu-nx-facets"
    cache.mkdir(exist_ok=True)
    def check(status):
        if status:
            raise RuntimeError(f"NX UF error {status}")
    session.ApplicationSwitchImmediate("UG_APP_MODELING")
    path = next((ROOT / "dmg75").glob("*_stp.prt"))
    session.Parts.LoadOptions.UsePartialLoading = False
    work, status = session.Parts.OpenBaseDisplay(str(path))
    records, surfaces, warnings, colors = [], {}, [], {}

    def visit(component, parent=None):
        name = component.DisplayName
        proto = component.Prototype
        pos, rot = component.GetPosition()
        ident = len(records)
        info = {"id": ident, "parent": parent, "name": name, "original": component.Name,
                "origin": [pos.X, pos.Y, pos.Z],
                "basis": [[rot.Xx, rot.Xy, rot.Xz], [rot.Yx, rot.Yy, rot.Yz],
                          [rot.Zx, rot.Zy, rot.Zz]], "bodies": []}
        records.append(info)
        for body_idx, body in enumerate(proto.Bodies):
            obj = component.FindOccurrence(body)
            if not obj:
                continue
            low, basis, extent = vec(), (vec * 3)(), vec()
            check(uf.UF_MODL_ask_bounding_box_exact(obj.Tag, 0, low, basis, extent))
            file = cache / f"occ-{ident:03d}-{body_idx}.stl"
            for tolerance in (.08, .04, .02):
                handle, errors, details = ct.c_void_p(), ct.c_int(), ct.c_void_p()
                check(uf.UF_STD_open_binary_stl_file(str(file).encode(), 0, b"DMU75", ct.byref(handle)))
                try:
                    check(uf.UF_STD_put_solid_in_stl_file(handle, 0, obj.Tag, ct.c_double(0), ct.c_double(0), ct.c_double(tolerance), ct.byref(errors), ct.byref(details)))
                    codes = []
                    if details and errors.value:
                        messages = ct.cast(details, ct.POINTER(StlDiagnostic))
                        for diagnostic_index in range(errors.value):
                            diagnostic = messages[diagnostic_index]
                            # 负值坐标是总装绝对坐标的正常组成，保留 UF 原始状态码供核对。
                            codes.append({"code": diagnostic.error, "related": diagnostic.related})
                finally:
                    check(uf.UF_STD_close_stl_file(handle))
                    if details:
                        uf.UF_free(details)
                if all(entry["code"] == 1570105 for entry in codes):
                    break
            data = {"color": body.Color, "file": file.name, "facetToleranceMm": tolerance, "facetDiagnostics": codes,
                    "facetWarnings": sum(entry["code"] != 1570105 for entry in codes),
                    "bbox": list(low) + [low[i] + extent[i] for i in range(3)]}
            if body.Color not in colors:
                color_name, rgb = ct.c_char_p(), vec()
                check(uf.UF_DISP_ask_color(body.Color, 0, ct.byref(color_name), rgb))
                colors[body.Color] = list(rgb)
                if color_name:
                    uf.UF_free(color_name)
            info["bodies"].append(data)
            faces = []
            if name.startswith(("2927927", "2955895", "2737664", "2626300", "2971443", "3422872", "2999631")):
                for face in obj.GetFaces():
                    try:
                        typ, normal = ct.c_int(), ct.c_int()
                        point, axis, bbox, rad, rad2 = vec(), vec(), box(), ct.c_double(), ct.c_double()
                        check(uf.UF_MODL_ask_face_data(face.Tag,ct.byref(typ),point,axis,bbox,ct.byref(rad),ct.byref(rad2),ct.byref(normal)))
                        if typ.value in (16, 17, 22):
                            faces.append([typ.value, list(point), list(axis), list(bbox), rad.value, rad2.value, normal.value])
                    except Exception as ex:
                        warnings.append(str(ex))
            if faces:
                surfaces[str(ident)] = faces
        for child in component.GetChildren():
            visit(child, ident)

    visit(work.ComponentAssembly.RootComponent)
    output = {"rootPart": str(path), "occurrences": records, "surfaces": surfaces, "colors": colors,
              "loadWarnings": [status.GetPartName(n) for n in range(status.NumberUnloadedParts)], "warnings": warnings}
    OUTPUT.write_text(json.dumps(output, ensure_ascii=False), encoding="utf-8")
    session.ListingWindow.Open()
    session.ListingWindow.WriteLine(f"DMU assembly {len(records)} occurrences")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        OUTPUT.with_suffix(".error").write_text(traceback.format_exc(), encoding="utf-8")
        raise
