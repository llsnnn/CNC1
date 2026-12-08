"""核对同一冻结平底刀在诊断开关两侧的版本、位图和设备指标。"""

import hashlib
import json
import math
import sys
from pathlib import Path


def main():
    module, fixture, backend = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    sys.path.insert(0, str(module.resolve()))
    import bo_native_hpc as native

    packet = (fixture / "000.pose").read_bytes()
    initial = (fixture / "base.u32").read_bytes()
    expected = (fixture / "removed.u32").read_bytes()
    grid = native.read_pose_grid(packet)
    if backend == "native-cuda":
        assert native.capabilities()["cuda"]

    for enabled in (False, True):
        stock = native.Stock(grid, initial, backend, timings=enabled)
        transaction = stock.prepare(packet, 0)
        assert stock.version == 0 and not stock.snapshot().removed
        delta = stock.commit(transaction, 0)
        records, profile = delta.profiled_records()
        assert stock.version == 1 and stock.remaining == 81984 and delta.removed == 10176
        assert records == delta.records == stock.snapshot().removed == expected
        assert delta.dirty and stock.commit(transaction, 0).timing == delta.timing
        if enabled:
            assert profile["transactionId"] == transaction and profile["poseCount"] > 0
            assert all(math.isfinite(value) and value >= 0 for value in profile.values())
            for key in ("prepareHostMs", "decodeHostMs", "dirtyHostMs", "commitHostMs", "recordPackHostMs"):
                assert profile[key] > 0, (key, profile)
            if backend == "native-cuda":
                assert profile["candidateChunkCount"] <= profile["pairCount"]
                for key in ("pairHostMs", "h2dBytes", "d2hBytes", "prepareDeviceMs", "compactDeviceMs", "applyDeviceMs"):
                    assert profile[key] > 0, (key, profile)
            else:
                assert profile["cpuCalculateHostMs"] > 0
                assert profile["h2dBytes"] == profile["prepareDeviceMs"] == 0
            duplicate = stock.prepare(packet, 1)
            assert stock.commit(duplicate, 1).removed == 0
            assert stock.snapshot().removed == expected
        else:
            assert delta.timing is None and profile is None

        print(json.dumps({"module": native.__file__, "backend": backend, "timings": enabled,
                          "sha256": hashlib.sha256(records).hexdigest(),
                          "removed": delta.removed, "profile": profile}, ensure_ascii=False))


if __name__ == "__main__":
    main()
