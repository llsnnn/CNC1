"""冻结场景逐事务 A/B 对照；独立 CLI 同粒度计时。"""

from hashlib import sha256
import argparse
import json
from pathlib import Path
from statistics import median
import subprocess
import sys


def check_direct(bo, case):
    packets = [path.read_bytes() for path in sorted(case.glob("*.pose"))]
    grid = bo.read_pose_grid(packets[0])
    base = (case / "base.u32").read_bytes()
    stocks = [bo.Stock(grid, base, backend, timings=True) for backend in ("native-cuda", "native-cuda-block")]
    stats = []
    for n, packet in enumerate(packets):
        # 交叉断言 prepare 不改变当前版本、提交/幂等重读一致。
        tx = [stock.prepare(packet, n) for stock in stocks]
        assert all(stock.version == n for stock in stocks)
        delta = [stock.commit(token, n) for stock, token in zip(stocks, tx)]
        a, b = delta
        assert (a.version, a.removed, a.records, a.dirty) == (b.version, b.removed, b.records, b.dirty)
        assert stocks[0].remaining == stocks[1].remaining
        assert all(stock.commit(token, n).records == d.records for stock, token, d in zip(stocks, tx, delta))
        if b.timing["pairCount"]:
            assert b.timing["blockTasks"] and b.timing["csrBytes"]
        stats.append([a.timing, b.timing])
    reference = (case/"removed.u32").read_bytes()
    assert all(stock.snapshot().removed == reference for stock in stocks)
    return {"sha256": sha256(reference).hexdigest(), 
            "remaining": stocks[0].remaining, "batches": stats}


def check_cli(exe, case, option):
    completed = subprocess.run([str(exe), option, str(case)], capture_output=True, timeout=60, check=True)
    result = json.loads(completed.stdout)
    assert result["matchesReference"]
    assert result["backend"] == ("native-cuda" if option == "--cuda" else "native-cuda-block")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("module", type=lambda p: Path(p).resolve())
    parser.add_argument("output", type=Path)
    parser.add_argument("--warm", type=int, default=5)
    args = parser.parse_args()
    h3 = Path(__file__).resolve().parent
    root = h3.parents[2]
    if Path.cwd().resolve() != root or not args.output.resolve().is_relative_to(h3/"raw") or args.warm < 1:
        parser.error("require the workspace root, a raw output path, and positive warm repetitions")
    sys.path.insert(0, str(args.module))
    import bo_native_hpc as bo
    raw = h3.parent / "raw"
    expected = json.loads((raw/"acceptance.json").read_bytes())
    exe = args.module / "bo_replay.exe"
    report = {"capabilities": bo.capabilities(), "warm": args.warm,
              "binarySha256": sha256(exe.read_bytes()).hexdigest(), "cases": {}}
    assert report["capabilities"]["cuda"]
    with args.output.open("x", encoding="utf-8") as output:
        for item in expected["workloads"]:
            name = item["id"]
            case = raw / ("h2-expanded-final" if name in ("stl-cavity", "t7-full-nc-step") else "baseline-initial") / name
            row = check_direct(bo, case)
            assert row["sha256"] == item["sha256"]
            samples = {"--cuda": [], "--cuda-block": []}
            for i in range(args.warm+1):
                order = list(samples)
                if i % 2: order.reverse()
                for option in order:
                    measured = check_cli(exe, case, option)
                    assert measured["removedVoxels"] == item["volume"] and measured["remainingVoxels"] == row["remaining"]
                    samples[option].append(measured)
            medians = {k: median(v["computeCommitMs"] for v in x[1:]) for k, x in samples.items()}
            print(name, medians, flush=True)
            report["cases"][name] = dict(row, removed=item["volume"], samples=samples, warmMedianMs=medians)
        json.dump(report, output, indent=2)


if __name__ == "__main__":
    main()
