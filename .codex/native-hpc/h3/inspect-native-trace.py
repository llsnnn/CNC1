"""从已有 Nsight Systems SQLite 离线核对 NVTX 事务与设备调度。"""

import argparse
import json
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=lambda path: Path(path).resolve())
    parser.add_argument("--scheduler", choices=("scatter", "block"), default="scatter")
    args = parser.parse_args()
    trace = args.trace
    with sqlite3.connect(trace.as_uri() + "?mode=ro", uri=True) as db:
        transactions = {}
        for start, end, label, identifier in db.execute("""
            SELECT start, end, text, uint64Value FROM NVTX_EVENTS
            WHERE text IN ('BO CUDA prepare', 'BO CUDA commit') AND end IS NOT NULL
            ORDER BY start
        """):
            assert identifier is not None and end > start
            phase = label.split()[-1]
            row = transactions.setdefault(identifier, {})
            assert phase not in row
            row[phase] = (start, end)

        assert transactions and sorted(transactions) == list(range(1, len(transactions) + 1))
        groups = {}
        for start, end, launch, grid, threads, registers, name in db.execute("""
            SELECT k.start, k.end, r.start, k.gridX, k.blockX, k.registersPerThread, s.value
            FROM CUPTI_ACTIVITY_KIND_KERNEL k JOIN StringIds s ON s.id=k.shortName
            JOIN CUPTI_ACTIVITY_KIND_RUNTIME r ON r.correlationId=k.correlationId
            ORDER BY k.start
        """):
            groups[start] = {"startNs": start, "endNs": end, "launchNs": launch, "gridX": grid, "blockX": threads,
                             "registersPerThread": registers, "name": name, "deviceNs": end - start}

        output = []
        matched = set()
        for identifier, phases in transactions.items():
            assert sorted(phases) == ["commit", "prepare"]
            prepared, applied = phases["prepare"], phases["commit"]
            assert prepared[1] <= applied[0]
            # 用 correlationId 关联宿主 launch，再按宿主时钟查找 NVTX 区间。
            kernels = [kernel for kernel in groups.values()
                       if any(a <= kernel["launchNs"] < b for a, b in phases.values())]
            assert all(kernel["startNs"] not in matched for kernel in kernels)
            matched.update(kernel["startNs"] for kernel in kernels)
            names = [kernel["name"].split("::")[-1].split("<")[0] for kernel in kernels]
            prepare = "prepare_masks_by_block" if args.scheduler == "block" else "prepare_masks"
            assert names == [prepare, "compact_masks", "apply_masks"], kernels
            output.append({"transactionId": identifier, "prepareNvtxNs": prepared[1] - prepared[0],
                           "commitNvtxNs": applied[1] - applied[0], "kernels": kernels})
        assert matched == set(groups)
        print(json.dumps({"trace": str(trace), "transactions": output}, indent=2))


if __name__ == "__main__":
    main()
