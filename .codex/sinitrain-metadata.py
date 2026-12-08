#!/usr/bin/env python3
# 日期：2026-11-18；执行者：Codex。只读解析本地 CLR 元数据，不加载目标程序集。
"""提取 SinuTrain 托管程序集中的类型、方法名和关键字用户字符串。"""

from __future__ import annotations

import json
import re
import struct
from pathlib import Path

import pefile


ROOT = Path(r"D:\Program Files (x86)\Siemens\SinuTrain\SinuTrain Workbench")
OUT = Path(__file__).with_name("sinitrain-managed-metadata.json")
KEYWORDS = re.compile(
    r"840\s*d|sinumerik|tool|machine|axis|axes|five.?axis|5.?axis|spindle|"
    r"magazine|change|turret|interpol|kinematic|transform|controller|"
    r"sinu.?train|channel|mcp|mte|hmi|cycle|nc.?program|machine.?data",
    re.IGNORECASE,
)
ASCII_STRINGS = re.compile(rb"[\x20-\x7e]{4,}")
UTF16_ASCII_STRINGS = re.compile(rb"(?:[\x20-\x7e]\x00){4,}")


def u16(data: bytes, offset: int) -> int:
    return struct.unpack_from("<H", data, offset)[0]


def u32(data: bytes, offset: int) -> int:
    return struct.unpack_from("<I", data, offset)[0]


def u64(data: bytes, offset: int) -> int:
    return struct.unpack_from("<Q", data, offset)[0]


def compressed_uint(data: bytes, offset: int) -> tuple[int, int]:
    first = data[offset]
    if first & 0x80 == 0:
        return first, offset + 1
    if first & 0xC0 == 0x80:
        return ((first & 0x3F) << 8) | data[offset + 1], offset + 2
    if first & 0xE0 == 0xC0:
        value = ((first & 0x1F) << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]
        return value, offset + 4
    raise ValueError("invalid compressed integer")


def read_string(heap: bytes, index: int) -> str:
    if not index or index >= len(heap):
        return ""
    end = heap.find(b"\0", index)
    if end < 0:
        end = len(heap)
    return heap[index:end].decode("utf-8", errors="replace")


def read_user_strings(heap: bytes) -> list[str]:
    values = []
    offset = 1 if heap else 0
    while offset < len(heap):
        try:
            length, start = compressed_uint(heap, offset)
        except (IndexError, ValueError):
            break
        if length < 1 or start + length > len(heap):
            break
        raw = heap[start : start + length - 1]
        if len(raw) % 2:
            raw = raw[:-1]
        value = raw.decode("utf-16le", errors="replace").strip("\0")
        if value:
            values.append(value)
        offset = start + length
    return values


def binary_keyword_strings(path: Path) -> list[str]:
    data = path.read_bytes()
    found = set()
    for match in ASCII_STRINGS.finditer(data):
        value = match.group().decode("ascii", errors="replace")
        if KEYWORDS.search(value):
            found.add(value)
    for match in UTF16_ASCII_STRINGS.finditer(data):
        value = match.group().decode("utf-16le", errors="replace")
        if KEYWORDS.search(value):
            found.add(value)
    return sorted(found)[:300]


def index_width(rows: list[int], table: int) -> int:
    return 2 if rows[table] < 0x10000 else 4


def coded_width(rows: list[int], tables: tuple[int, ...], tag_bits: int) -> int:
    return 2 if max((rows[t] for t in tables), default=0) < (1 << (16 - tag_bits)) else 4


def metadata_streams(path: Path) -> dict[str, bytes]:
    pe = pefile.PE(str(path), fast_load=True)
    directory = pe.OPTIONAL_HEADER.DATA_DIRECTORY[14]
    if not directory.VirtualAddress:
        return {}
    cli = pe.get_offset_from_rva(directory.VirtualAddress)
    metadata_rva = u32(pe.__data__, cli + 8)
    metadata_offset = pe.get_offset_from_rva(metadata_rva)
    data = bytes(pe.__data__)
    if u32(data, metadata_offset) != 0x424A5342:
        raise ValueError("CLR metadata signature missing")
    version_length = u32(data, metadata_offset + 12)
    cursor = metadata_offset + 16 + version_length
    cursor = (cursor + 3) & ~3
    stream_count = u16(data, cursor + 2)
    cursor += 4
    streams = {}
    for _ in range(stream_count):
        rel_offset = u32(data, cursor)
        size = u32(data, cursor + 4)
        name_end = data.index(0, cursor + 8)
        name = data[cursor + 8 : name_end].decode("ascii", errors="replace")
        name_size = ((name_end - (cursor + 8) + 1 + 3) // 4) * 4
        cursor += 8 + name_size
        streams[name] = data[metadata_offset + rel_offset : metadata_offset + rel_offset + size]
    return streams


def parse_types_and_methods(streams: dict[str, bytes]) -> tuple[list[dict], list[dict]]:
    tables = streams.get("#~") or streams.get("#-")
    if not tables:
        return [], []
    strings = streams.get("#Strings", b"\0")
    cursor = 4
    cursor += 2
    heap_sizes = tables[cursor]
    cursor += 2
    valid = u64(tables, cursor)
    cursor += 16
    rows = [0] * 64
    for table in range(64):
        if valid & (1 << table):
            rows[table] = u32(tables, cursor)
            cursor += 4
    string_size = 4 if heap_sizes & 1 else 2
    guid_size = 4 if heap_sizes & 2 else 2
    blob_size = 4 if heap_sizes & 4 else 2
    resolution_scope_size = coded_width(rows, (0, 26, 35, 1), 2)
    type_def_or_ref_size = coded_width(rows, (2, 1, 27), 2)
    field_table = 3 if rows[3] else 4
    method_table = 5 if rows[5] else 6
    field_index_size = index_width(rows, field_table)
    method_index_size = index_width(rows, method_table)
    param_table = 7 if rows[7] else 8
    param_index_size = index_width(rows, param_table)

    row_sizes = {
        0: 2 + string_size + 3 * guid_size,
        1: resolution_scope_size + 2 * string_size,
        2: 4 + 2 * string_size + type_def_or_ref_size + field_index_size + method_index_size,
        3: field_index_size,
        4: 2 + string_size + blob_size,
        5: method_index_size,
        6: 8 + string_size + blob_size + param_index_size,
    }
    offsets = {}
    table_offset = cursor
    for table in range(7):
        offsets[table] = table_offset
        table_offset += rows[table] * row_sizes[table]

    def read_index(data: bytes, offset: int, width: int) -> int:
        return u16(data, offset) if width == 2 else u32(data, offset)

    type_rows = []
    offset = offsets[2]
    for _ in range(rows[2]):
        flags = u32(tables, offset)
        offset += 4
        name_index = read_index(tables, offset, string_size)
        offset += string_size
        namespace_index = read_index(tables, offset, string_size)
        offset += string_size + type_def_or_ref_size + field_index_size
        method_start = read_index(tables, offset, method_index_size)
        offset += method_index_size
        namespace = read_string(strings, namespace_index)
        name = read_string(strings, name_index)
        type_rows.append({"namespace": namespace, "name": name, "fullName": f"{namespace}.{name}" if namespace else name, "flags": flags, "methodStart": method_start})

    method_rows = []
    offset = offsets[6]
    for _ in range(rows[6]):
        rva = u32(tables, offset)
        impl_flags = u16(tables, offset + 4)
        flags = u16(tables, offset + 6)
        name_index = read_index(tables, offset + 8, string_size)
        method_rows.append({"name": read_string(strings, name_index), "rva": rva, "flags": flags, "implFlags": impl_flags})
        offset += row_sizes[6]

    pointer_count = rows[5] if rows[5] else rows[6]
    for index, item in enumerate(type_rows):
        start = item.pop("methodStart")
        next_start = type_rows[index + 1].get("methodStart") if index + 1 < len(type_rows) else None
        if next_start is None and index + 1 < len(type_rows):
            next_start = type_rows[index + 1].get("methodStart")
        if next_start is None:
            next_start = pointer_count + 1
        if rows[5]:
            item["methodNames"] = [method_rows[i - 1]["name"] for i in range(max(1, start), min(next_start, pointer_count + 1))]
        else:
            item["methodNames"] = [method_rows[i - 1]["name"] for i in range(max(1, start), min(next_start, rows[6] + 1))]
    return type_rows, method_rows


def analyze(path: Path) -> dict:
    binary_hits = binary_keyword_strings(path)
    streams = metadata_streams(path)
    if not streams:
        return {"path": str(path.relative_to(ROOT)), "managed": False, "binaryStringHits": binary_hits}
    types, methods = parse_types_and_methods(streams)
    user_strings = read_user_strings(streams.get("#US", b""))
    type_hits = [item for item in types if KEYWORDS.search(item["fullName"]) or any(KEYWORDS.search(name) for name in item["methodNames"])]
    method_hits = [item for item in methods if KEYWORDS.search(item["name"])]
    string_hits = sorted({value for value in user_strings if KEYWORDS.search(value)})
    return {
        "path": str(path.relative_to(ROOT)),
        "managed": True,
        "binaryStringHits": binary_hits,
        "clrStreams": sorted(streams),
        "typeCount": len(types),
        "methodCount": len(methods),
        "userStringCount": len(user_strings),
        "typeHits": type_hits,
        "methodHits": method_hits,
        "userStringHits": string_hits,
    }


def main() -> None:
    results = []
    for path in sorted(ROOT.rglob("*.exe")) + sorted(ROOT.rglob("*.dll")):
        result = analyze(path)
        results.append(result)
    OUT.write_text(json.dumps({"executor": "Codex", "target": str(ROOT), "results": results}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"assemblies={len(results)} output={OUT}")
    for item in results:
        if item.get("typeHits") or item.get("methodHits") or item.get("userStringHits") or item.get("binaryStringHits"):
            if not item["managed"]:
                print(f"{item['path']}: native binaryStringHits={len(item['binaryStringHits'])}")
                continue
            print(f"{item['path']}: types={item['typeCount']} methods={item['methodCount']} typeHits={len(item['typeHits'])} methodHits={len(item['methodHits'])} stringHits={len(item['userStringHits'])}")


if __name__ == "__main__":
    main()
