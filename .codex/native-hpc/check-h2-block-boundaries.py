"""原生 CPU 和 CUDA 块边界事务的独立检查。2026-12-07，Codex。"""

from concurrent.futures import ThreadPoolExecutor
from itertools import product
import json
from pathlib import Path
from struct import pack
import sys


sys.path.insert(0, str(Path(__file__).resolve().parent / "build/cuda-python-release"))
import bo_native_hpc as native


def records(side, cells):
    # 根据全局体素坐标独立写入小端位图，跨块角点覆盖字首和字尾。
    blocks = {}
    for x, y, z in cells:
        chunk = x // side, y // side, z // side
        bit = ((z % side * side) + y % side) * side + x % side
        blocks[chunk] = blocks.get(chunk, 0) | (1 << bit)
    return b"".join(
        pack("<3I", *chunk) + blocks[chunk].to_bytes(side**3 // 8, "little")
        for chunk in sorted(blocks, key=lambda key: key[::-1])
    )


def require_rejection(operation):
    try:
        operation()
    except RuntimeError:
        return
    raise AssertionError("stale or discarded transaction was accepted")


def check(pool, backend, side, cut_cells):
    untouched = (side + 1,) * 3
    header = pack("<4I4d", *((side + 2,) * 3), side, 0, 0, 0, 1)
    base = records(side, (*cut_cells, untouched))
    expected = records(side, cut_cells)
    grid = native.read_pose_grid(header)
    stock = native.Stock(grid, base, backend)
    before = stock.snapshot()
    assert before.remaining == len(cut_cells) + 1 and before.removed == b""
    radius = 0.75
    pose = pack("<20d", side, side, side - 1, 0, 0, 1, 0, radius, radius, 0, 0,
                2, 2, 0, radius**2, radius**2, 0, radius, radius, radius)
    # 重叠的设备线程块对同一批次旧版本求并集，重复姿态不得重复计数。
    packet = header + pose * 9
    cancelled = pool.submit(stock.prepare, packet, before.version).result()
    pending_snapshot = stock.snapshot()
    assert pending_snapshot.version == before.version and pending_snapshot.removed == before.removed
    assert all(stock.solid_at(cell, before.version) for cell in cut_cells)
    assert stock.discard(cancelled) and not stock.discard(cancelled)
    require_rejection(lambda: stock.commit(cancelled, before.version))

    accepted = pool.submit(stock.prepare, packet, before.version).result()
    require_rejection(lambda: stock.commit(accepted, before.version + 1))
    delta = stock.commit(accepted, before.version)
    assert delta.version == before.version + 1 and delta.removed == len(cut_cells)
    assert delta.records == expected
    # 单个角点场景的邻块没有被切削，仍需要全部八块刷新。
    assert {tuple(chunk) for chunk in delta.dirty} == set(product((0, 1), repeat=3))
    repeated = stock.commit(accepted, before.version)
    assert (repeated.version, repeated.records, repeated.dirty) == (delta.version, delta.records, delta.dirty)
    assert all(not stock.solid_at(cell, delta.version) for cell in cut_cells)
    assert stock.solid_at(untouched, delta.version) and stock.remaining == 1

    cut = stock.snapshot()
    outstanding = stock.prepare(packet, cut.version)
    stock.restore(before, cut.version)
    assert stock.version == cut.version + 1 and stock.remaining == before.remaining
    require_rejection(lambda: stock.commit(outstanding, cut.version))
    restored = native.Stock(grid, base, backend)
    pool.submit(restored.restore, cut, restored.version).result()
    assert (restored.remaining, restored.snapshot().removed) == (cut.remaining, cut.removed)
    empty = restored.commit(restored.prepare(packet, restored.version), restored.version)
    assert (empty.removed, empty.records, empty.dirty, restored.remaining) == (0, b"", [], 1)

    return {"backend": backend, "chunkSide": side, "initialVoxels": before.remaining,
            "removed": delta.removed, "remaining": cut.remaining, "recordBytes": len(delta.records),
            "dirtyChunks": len(delta.dirty), "confirmedVersion": delta.version,
            "crossThreadPrepareRestore": True, "status": "passed"}


def main():
    capabilities = native.capabilities()
    assert capabilities["cuda"], capabilities
    print(json.dumps({"capabilities": capabilities}, ensure_ascii=False))
    with ThreadPoolExecutor(max_workers=1) as pool:
        for side in (16, 32):
            boundary = (side - 1, side)
            for cut_cells in (((side - 1,) * 3,), tuple(product(boundary, repeat=3))):
                for backend in ("native-cpu", "native-cuda"):
                    print(json.dumps(check(pool, backend, side, cut_cells)), flush=True)


if __name__ == "__main__":
    main()
