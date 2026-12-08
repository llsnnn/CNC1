"""通过冻结的 JS 痕迹验证原生 Python 绑定的材料与事务行为。"""

from hashlib import sha256
import json
from pathlib import Path
from struct import unpack
import sys


def verify(module_directory, frozen_case, backend):
    sys.path.insert(0, str(module_directory.resolve()))
    import bo_native_hpc as native

    initial = (frozen_case / "base.u32").read_bytes()
    expected = (frozen_case / "removed.u32").read_bytes()
    packets = sorted(frozen_case.glob("*.pose"))
    assert packets and expected
    payload = packets[0].read_bytes()
    grid = native.read_pose_grid(payload)
    caps = native.capabilities()
    if backend == "native-cuda":
        assert caps["cuda"] and caps["device"]
    stock = native.Stock(grid, initial, backend)
    base = stock.snapshot()
    assert stock.version == 0 and base.removed == b""
    first = None
    for packet in packets:
        version = stock.version
        remaining = stock.remaining
        transaction = stock.prepare(packet.read_bytes(), version)
        assert stock.version == version and stock.remaining == remaining
        delta = stock.commit(transaction, version)
        assert (delta.version, stock.version, stock.remaining) == (version + 1, version + 1, remaining - delta.removed)
        retry = stock.commit(transaction, version)
        assert (delta.removed, delta.records) == (retry.removed, retry.records)
        if first is None and delta.removed:
            first = delta

    final = stock.snapshot()
    assert first and first.dirty and final.removed == expected
    old_version = stock.version
    duplicate = stock.prepare(payload, old_version)
    duplicate_result = stock.commit(duplicate, old_version)
    assert duplicate_result.removed == 0 and duplicate_result.records == b""

    # 从首个删除块提取一个实际体素，验证切前和切后的查询版本。
    side = grid.side
    words = unpack(f"<{3 + side ** 3 // 32}I", first.records[:(3 + side ** 3 // 32) * 4])
    bit = next(i * 32 + (word & -word).bit_length() - 1 for i, word in enumerate(words[3:]) if word)
    center = [words[0] * side + bit % side,
              words[1] * side + bit // side % side,
              words[2] * side + bit // (side * side)]
    restored = native.Stock(grid, initial, backend)
    assert restored.solid_at(center, 0)
    assert not stock.solid_at(center, stock.version)
    bad = native.Snapshot(final.grid, "wrong-base", final.version, final.remaining, final.removed)
    try:
        restored.restore(bad, 0)
    except ValueError:
        assert restored.version == 0 and restored.solid_at(center, 0)
    else:
        raise AssertionError("不兼容的基准签名未被拒绝")
    restored.restore(final, 0)
    assert restored.snapshot().removed == expected and not restored.solid_at(center, 1)
    restored.restore(base, 1)
    assert restored.solid_at(center, 2) and restored.remaining == base.remaining
    abandoned = restored.prepare(payload, 2)
    assert restored.discard(abandoned) and not restored.discard(abandoned)
    assert restored.snapshot().removed == b""
    print(json.dumps({
        "module": str(Path(native.__file__)),
        "capabilities": caps,
        "backend": backend,
        "case": frozen_case.name,
        "requests": len(packets),
        "removedVoxels": base.remaining - final.remaining,
        "remainingVoxels": final.remaining,
        "removedSha256": sha256(expected).hexdigest(),
        "transactionRetry": True,
        "snapshotRoundTrip": True,
        "badSignatureRejected": True,
        "discard": True,
    }))


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else "native-cpu")
