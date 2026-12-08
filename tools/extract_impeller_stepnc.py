"""提取 AP238 Part 28 叶轮刀路，保留工步分度、单位和源实体证据。

本工具只解读已提供的轨迹，不生成切削策略或补造未定义的机床运动。
执行者：Codex，2026-11-19。
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile


def local(element):
    return element.tag.rsplit("}", 1)[-1]


def references(element):
    return [node.get("ref") for node in element.iter() if node.get("ref")]


def normalize(vector):
    length = math.sqrt(sum(value * value for value in vector))
    if not math.isfinite(length) or length < 1e-12:
        raise ValueError(f"无效方向：{vector}")
    return [value / length for value in vector]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


class StepNC:
    def __init__(self, source):
        self.source = Path(source)
        self.raw = self.source.read_bytes()
        with zipfile.ZipFile(self.source) as archive:
            members = [name for name in archive.namelist() if name.endswith(".xml")]
            if members != ["iso_10303_28.xml"]:
                raise ValueError(f"不支持的 AP238 容器内容：{members}")
            self.xml = archive.read(members[0])
        self.root = ET.fromstring(self.xml)
        self.entities = {element.get("id"): element for element in self.root if element.get("id")}
        self.types = collections.defaultdict(list)
        for element in self.entities.values():
            self.types[local(element)].append(element)
        self.properties = collections.defaultdict(dict)
        for element in self.types["Action_property"]:
            owners = references(element)
            if len(owners) != 1:
                raise ValueError(f"属性所属对象不唯一：{element.get('id')}")
            self.properties[owners[0]][element.get("Name")] = element.get("id")
        self.property_representations = {
            element.get("Property"): element.get("Representation")
            for element in self.types["Action_property_representation"]
        }
        self.relationships = {}
        for typename in ["Machining_operation_relationship", "Machining_technology_relationship", "Machining_functions_relationship"]:
            self.relationships[typename] = {
                element.get("Relating_method"): element.get("Related_method")
                for element in self.types[typename]
            }
        self.sequences = {}
        for typename in ["Machining_process_sequence_relationship", "Machining_toolpath_sequence_relationship"]:
            mapping = collections.defaultdict(list)
            for element in self.types[typename]:
                mapping[element.get("Relating_method")].append((float(element.get("Sequence_position")), element.get("Related_method")))
            self.sequences[typename] = {owner: [entity for _, entity in sorted(items)] for owner, items in mapping.items()}
        self.op_tools = {}
        self.warnings = []

    def entity(self, entity_id):
        return self.entities[entity_id]

    def property_items(self, owner, name):
        property_id = self.properties.get(owner, {}).get(name)
        if property_id is None:
            return []
        representation = self.entity(self.property_representations[property_id])
        return self.items(representation)

    def items(self, representation):
        item_ids = representation.get("Items", "").split()
        if not item_ids:
            item_ids = references(representation)
        return item_ids

    def unit(self, entity_id, seen=None):
        seen = set() if seen is None else set(seen)
        if entity_id in seen:
            raise ValueError(f"单位循环引用：{entity_id}")
        seen.add(entity_id)
        element = self.entity(entity_id)
        derived = element.get("Elements")
        if derived:
            factors = []
            for factor_id in derived.split():
                factor = self.entity(factor_id)
                factors.append({"exponent": float(factor.get("Exponent")), "unit": self.unit(factor.get("Unit"), seen)})
            return {"id": entity_id, "type": local(element), "factors": factors}
        result = {"id": entity_id, "type": local(element)}
        for child in element.iter():
            if child.get("Name"):
                result["name"] = child.get("Name")
            if child.get("Prefix"):
                result["prefix"] = child.get("Prefix")
            if child.get("Conversion_factor"):
                result["conversion"] = self.measure(child.get("Conversion_factor"), seen)
        return result

    def measure(self, entity_id, seen=None):
        element = self.entity(entity_id)
        result = {"id": entity_id}
        for child in element.iter():
            typename = local(child)
            if typename.endswith("-wrapper") and child.text:
                try:
                    result["value"] = float(child.text.strip())
                except ValueError:
                    result["value"] = child.text.strip()
                result["measureType"] = typename
            if typename == "Unit_component":
                unit_refs = references(child)
                if unit_refs:
                    result["unit"] = self.unit(unit_refs[0], seen)
        if "value" not in result:
            raise ValueError(f"无量值：{entity_id}")
        return result

    def scalar(self, owner, name):
        item_ids = self.property_items(owner, name)
        return self.measure(item_ids[0]) if item_ids else None

    def vector(self, entity_id):
        element = self.entity(entity_id)
        value = element.get("Coordinates", element.get("Direction_ratios"))
        if value is None:
            raise ValueError(f"未支持的点或方向：{entity_id} {local(element)}")
        result = [float(item) for item in value.split()]
        if len(result) != 3 or not all(math.isfinite(item) for item in result):
            raise ValueError(f"非三维有限向量：{entity_id}")
        return result

    def placement(self, owner):
        item_ids = self.property_items(owner, "toolpath orientation")
        if not item_ids:
            return {"id": None, "matrix": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]}
        placement_id = item_ids[0]
        element = self.entity(placement_id)
        origin = self.vector(element.get("Location"))
        z = normalize(self.vector(element.get("Axis"))) if element.get("Axis") else [0, 0, 1]
        x_initial = self.vector(element.get("Ref_direction")) if element.get("Ref_direction") else [1, 0, 0]
        # STEP 的参考 X 与 Z 构成正交右手坐标系，矩阵按行存放。
        y = normalize(cross(z, x_initial))
        x = normalize(cross(y, z))
        return {"id": placement_id, "matrix": [[x[index], y[index], z[index], origin[index]] for index in range(3)] + [[0, 0, 0, 1]]}

    @staticmethod
    def transform(vector, matrix, point=False):
        return [sum(matrix[row][column] * vector[column] for column in range(3)) + (matrix[row][3] if point else 0) for row in range(3)]

    def polyline(self, entity_id):
        element = self.entity(entity_id)
        if local(element) != "Polyline":
            raise ValueError(f"未支持的轨迹曲线：{entity_id} {local(element)}")
        points = element.get("Points", "").split() or references(element)
        return [self.vector(point_id) for point_id in points]

    def description(self, owner, name):
        result = []
        for item_id in self.property_items(owner, name):
            item = self.entity(item_id)
            result.append(item.get("Description", item.get("Name", "")))
        return " ".join(result)

    def functions(self, owner, fallback=None):
        function_id = self.relationships["Machining_functions_relationship"].get(owner, fallback)
        if not function_id:
            return None
        return {"id": function_id, **{name: self.description(function_id, name) for name in self.properties[function_id]}}

    def toolpaths(self, operation_id, placement):
        operation_technology = self.relationships["Machining_technology_relationship"].get(operation_id)
        operation_functions = self.relationships["Machining_functions_relationship"].get(operation_id)
        result = []
        for path_id in self.sequences["Machining_toolpath_sequence_relationship"].get(operation_id, []):
            basic = self.property_items(path_id, "basic curve")
            axis = self.property_items(path_id, "tool axis")
            if len(basic) != 1 or len(axis) != 1:
                raise ValueError(f"刀位曲线与刀轴曲线缺失：{path_id}")
            positions = self.polyline(basic[0])
            directions = self.polyline(axis[0])
            if len(directions) == 1:
                directions = directions * len(positions)
            if len(positions) != len(directions):
                raise ValueError(f"刀位/刀轴点数不同：{path_id} {len(positions)}/{len(directions)}")
            technology_id = self.relationships["Machining_technology_relationship"].get(path_id, operation_technology)
            feed = self.scalar(technology_id, "feedrate") if technology_id else None
            rpm = self.scalar(technology_id, "spindle") if technology_id else None
            result.append({
                "id": path_id,
                "name": self.entity(path_id).get("Name"),
                "rapid": self.description(path_id, "speed profile").strip().lower() == "rapid",
                "positions": [self.transform(point, placement["matrix"], True) for point in positions],
                "directions": [normalize(self.transform(direction, placement["matrix"])) for direction in directions],
                "feed": feed["value"] if feed else None,
                "rpm": rpm["value"] if rpm else None,
                "feedMeasure": feed,
                "rpmMeasure": rpm,
                "functions": self.functions(path_id, operation_functions),
                "sourceIDs": {"path": path_id, "curve": basic[0], "axisCurve": axis[0], "technology": technology_id, "placement": placement["id"]},
            })
        return result

    def tools(self):
        result = []
        resource_owner = {element.get("id"): references(element)[0] for element in self.types["Resource_property"]}
        representations = collections.defaultdict(list)
        for element in self.types["Resource_property_representation"]:
            representations[resource_owner[element.get("Property")]].append(element)
        for tool in self.types["Machining_tool"]:
            tool_id = tool.get("id")
            usage = references(tool)
            for operation_id in usage:
                self.op_tools[operation_id] = int(tool.get("Name"))
            parameters = {}
            for representation in representations[tool_id]:
                items = self.items(self.entity(representation.get("Representation")))
                if len(items) != 1:
                    raise ValueError(f"刀具参数未唯一：{representation.get('id')}")
                parameters[representation.get("Name")] = self.measure(items[0])
            if parameters.get("overall assembly length", {}).get("unit", {}).get("name") == "inch":
                self.warnings.append(f"T{tool.get('Name')} overall assembly length 原值以 inch 标注；不能将原值100直接视为100 mm，请按实测装夹设定仿真刀长。")
            result.append({"id": tool_id, "number": int(tool.get("Name")), "description": tool.get("Description"), "operations": usage, "parameters": parameters})
        return result

    def probing(self, operation_id, placement):
        result = {}
        for name in self.properties.get(operation_id, {}):
            items = self.property_items(operation_id, name)
            extracted = []
            for item_id in items:
                element = self.entity(item_id)
                record = {"id": item_id, "type": local(element), "attributes": dict(element.attrib)}
                if local(element) in ["Cartesian_point", "Direction"]:
                    record["vector"] = self.transform(self.vector(item_id), placement["matrix"], local(element) == "Cartesian_point")
                else:
                    try:
                        record["measure"] = self.measure(item_id)
                    except ValueError:
                        record["references"] = references(element)
                extracted.append(record)
            result[name] = extracted
        return result

    def security_plane(self, owner, placement):
        items = self.property_items(owner, "security plane")
        if not items:
            return None
        plane = self.entity(items[0])
        if local(plane) != "Plane":
            raise ValueError(f"未支持的安全面：{items[0]}")
        axis = self.entity(plane.get("Position"))
        return {"id": items[0], "placement": axis.get("id"), "point": self.transform(self.vector(axis.get("Location")), placement["matrix"], True), "normal": normalize(self.transform(self.vector(axis.get("Axis")), placement["matrix"]))}

    def extract(self):
        tools = self.tools()
        plans = self.sequences["Machining_process_sequence_relationship"]
        child_plans = {child for children in plans.values() for child in children if child in plans}
        roots = [entity_id for entity_id in plans if entity_id not in child_plans]
        if len(roots) != 1:
            raise ValueError(f"不能唯一确定顶层工作计划：{roots}")
        steps = []
        inspection = []
        all_steps = []

        def walk(entity_id, plan_path):
            element = self.entity(entity_id)
            if entity_id in plans:
                for child in plans[entity_id]:
                    walk(child, plan_path + [{"id": entity_id, "name": element.get("Name")}])
                return
            if local(element) != "Machining_workingstep":
                raise ValueError(f"工作计划包含未知节点：{entity_id} {local(element)}")
            operation_id = self.relationships["Machining_operation_relationship"][entity_id]
            operation = self.entity(operation_id)
            placement = self.placement(entity_id)
            stage = plan_path[1]["name"] if len(plan_path) > 1 else plan_path[0]["name"]
            step = {"sequence": len(all_steps) + 1, "stage": stage, "plan": plan_path, "id": entity_id, "name": element.get("Name"), "operation": {"id": operation_id, "type": local(operation), "name": operation.get("Name")}, "tool": self.op_tools.get(operation_id), "placement": placement, "noCut": stage == "inspection"}
            step["securityPlane"] = self.security_plane(entity_id, placement)
            all_steps.append({key: step[key] for key in ["sequence", "stage", "id", "name", "operation"]})
            if local(operation) == "Freeform_milling_operation":
                step["paths"] = self.toolpaths(operation_id, placement)
                steps.append(step)
            elif local(operation) == "Machining_touch_probing":
                step["noCut"] = True
                step["properties"] = self.probing(operation_id, placement)
                inspection.append(step)
            else:
                raise ValueError(f"未支持的加工操作：{operation_id} {local(operation)}")

        walk(roots[0], [])
        point_count = sum(len(path["positions"]) for step in steps for path in step["paths"])
        stage_stats = {}
        for stage in sorted({step["stage"] for step in steps + inspection}):
            stage_steps = [step for step in steps if step["stage"] == stage]
            stage_stats[stage] = {"trajectorySteps": len(stage_steps), "probingSteps": sum(step["stage"] == stage for step in inspection), "paths": sum(len(step["paths"]) for step in stage_steps), "points": sum(len(path["positions"]) for step in stage_steps for path in step["paths"])}
        coordinates = [position for step in steps for path in step["paths"] for position in path["positions"]]
        bounds = [[min(point[axis] for point in coordinates), max(point[axis] for point in coordinates)] for axis in range(3)]
        return {"schema": "bo-cnc.stepnc-toolpaths.v1", "source": {"file": str(self.source.resolve()), "sha256": hashlib.sha256(self.raw).hexdigest(), "member": "iso_10303_28.xml", "memberSha256": hashlib.sha256(self.xml).hexdigest(), "memberBytes": len(self.xml), "sourceUrl": "https://www.steptools.com/docs/stepncfiles/impeller/", "rootWorkplan": roots[0]}, "coordinates": {"positionUnit": "mm", "feedUnit": "mm/min", "rpmUnit": "revolution/min", "frame": "AP238 project toolpath frame; per-workingstep toolpath orientation already applied", "transform": "positions=R*source_position+origin; directions=normalize(R*source_direction); no stock/setup shift applied", "placementMatrixLayout": "row-major 4x4"}, "statistics": {"allWorkingsteps": len(all_steps), "trajectorySteps": len(steps), "cuttingSteps": sum(not step["noCut"] for step in steps), "probingSteps": len(inspection), "expandedPaths": sum(len(step["paths"]) for step in steps), "points": point_count, "stages": stage_stats, "trajectoryBoundsXYZ": bounds}, "warnings": self.warnings, "tools": tools, "executionOrder": all_steps, "steps": steps, "inspection": inspection}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", default="demo/impeller_alternate_1.238")
    parser.add_argument("output", nargs="?", default="demo/impeller-toolpaths.json")
    args = parser.parse_args()
    data = StepNC(args.source).extract()
    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(target.resolve()), "bytes": target.stat().st_size, "statistics": data["statistics"], "warnings": data["warnings"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
