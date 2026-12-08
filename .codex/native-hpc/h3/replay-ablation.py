"""比较同一冻结输入的 CLI、pybind、HTTP 及半批大小，保留逐次样本。"""

import argparse
from functools import partial
from hashlib import sha256
import importlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
from threading import Thread
from time import perf_counter_ns
from urllib.request import Request, urlopen
from uuid import uuid4


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
OLD_RAW = HERE.parent / "raw"
BACKEND = "native-cuda"


def digest(data):
    return sha256(data).hexdigest()


def elapsed(since):
    return (perf_counter_ns() - since) / 1_000_000


def request(url, method, meta=None, body=None):
    headers = {}
    if meta is not None:
        headers = {"Content-Type": "application/octet-stream",
                   "X-BO-Native": json.dumps({"schemaVersion": 1, **meta}, separators=(",", ":"))}
    with urlopen(Request(url, data=body, headers=headers, method=method), timeout=60) as response:
        return response.read(), response.headers.get("X-BO-Native")


def fixture(path):
    base = (path / "base.u32").read_bytes()
    expected = (path / "removed.u32").read_bytes()
    files = sorted(path.glob("*.pose"))
    if not files:
        raise ValueError(f"no poses: {path}")
    packets = [file.read_bytes() for file in files]
    head = packets[0][:48]
    if any(p[:48] != head or (len(p) - 48) % 160 for p in packets):
        raise ValueError(f"invalid frozen fixture: {path}")
    source = json.loads((path / "input.json").read_text(encoding="utf-8"))
    assert digest(base) == source["baseSha256"] and digest(expected) == source["removedSha256"]
    identity = {"base.u32": digest(base), "removed.u32": digest(expected),
                **{file.name: digest(p) for file, p in zip(files, packets)}}
    return head, base, packets, expected, source, identity


def split_half(packets):
    for packet in packets:
        pose_count = (len(packet) - 48) // 160
        if pose_count < 2:
            yield packet
        else:
            middle = 48 + 160 * (pose_count // 2)
            yield packet[:middle]
            yield packet[:48] + packet[middle:]


def fold_delta(rows, packet, side):
    row_words = 3 + side**3 // 32
    data = memoryview(packet).cast("I")
    assert len(data) % row_words == 0
    for i in range(0, len(data), row_words):
        key = tuple(data[i:i+3])
        row = rows.setdefault(key, [0] * (row_words - 3))
        for j in range(len(row)):
            word = data[i+3+j]
            assert not (row[j] & word)
            row[j] |= word


def checked_http(url, head, base, packets, expected, source):
    start = perf_counter_ns()
    run = uuid4().hex
    root = f"{url}stocks/{run}"
    side = struct.unpack_from("<I", head, 12)[0]
    initial_v = sum(int(w).bit_count() for i, w in enumerate(memoryview(base).cast("I"))
                    if i % (3 + side**3 // 32) >= 3)
    result, _ = request(root, "PUT", {"stockId": run, "runId": run, "backend": BACKEND,
                                      "baseSignature": source["baseSignature"], "remaining": str(initial_v)},
                        head + struct.pack("<I", len(base)) + base)
    seed = elapsed(start)
    assert json.loads(result)["version"] == "0"
    rows, pending = {}, []
    try:
        started = perf_counter_ns()
        previous = 0
        for i, packet in enumerate(packets, 1):
            seq = str(i)
            send = perf_counter_ns()
            masks, receipt = request(root + "/sweep", "POST",
                {"stockId": run, "runId": run, "jobId": seq, "sequence": seq,
                 "stockVersionBefore": str(i-1), "motionWindowId": seq,
                 "programRevision": "frozen", "toolRevision": "frozen", "frameRevision": "frozen",
                 "units": "mm", "frameId": "stock-local", "tSimStartS": 0, "tSimEndS": 0}, packet)
            pending.append((masks, receipt, elapsed(send)))
        total = elapsed(started)
        for i, (masks, receipt, _) in enumerate(pending, 1):
            meta = json.loads(receipt)
            removed = int(meta["removed"])
            assert meta["version"] == str(i) and meta["backend"] == BACKEND
            previous += removed
            assert int(meta["remaining"]) == initial_v - previous
            fold_delta(rows, masks, side)
        output = b"".join(struct.pack(f"<{len(row)+3}I", *key, *row)
                          for key, row in sorted(rows.items(), key=lambda item: item[0][::-1]))
        assert output == expected
        return {"computeCommitMs": total, "initializationMs": seed, "batches": len(packets),
                "removed": previous, "sha256": digest(output),
                "httpFullBodyMs": [item[2] for item in pending],
                "requestBytes": sum(map(len, packets)), "responseBytes": sum(len(item[0]) for item in pending)}
    finally:
        request(root, "DELETE")


def checked_direct(bo, head, base, packets, expected):
    start = perf_counter_ns()
    stock = bo.Stock(bo.read_pose_grid(head), base, BACKEND)
    init = elapsed(start)
    removed = 0
    start = perf_counter_ns()
    for version, packet in enumerate(packets):
        delta = stock.commit(stock.prepare(packet, version), version)
        assert delta.version == version + 1
        removed += delta.removed
    runtime = elapsed(start)
    start = perf_counter_ns()
    final = stock.snapshot().removed
    snap = elapsed(start)
    assert final == expected
    return {"computeCommitMs": runtime, "initializationMs": init, "snapshotMs": snap,
            "batches": len(packets), "removed": removed, "sha256": digest(final)}


def checked_cli(exe, case, cli_log, expected):
    cmd = [str(exe), "--cuda", str(case)]
    start = perf_counter_ns()
    completed = subprocess.run(cmd, cwd=ROOT, capture_output=True, timeout=120)
    call = elapsed(start)
    with cli_log.open("ab") as log:
        log.write(completed.stdout + completed.stderr)
    completed.check_returncode()
    result = json.loads(completed.stdout)
    assert result["matchesReference"] is True
    return dict(result, processMs=call, sha256=digest(expected))


def run(args, dest):
    os.environ.update(BO_CNC_NATIVE_MODULE_DIR=str(args.module_dir), PYTHONDONTWRITEBYTECODE="1")
    if args.trace:
        os.environ.update(BO_HPC_TRACE_FILE=str(dest / "http.jsonl"), BO_HPC_TRACE_ALL="1")
    else:
        os.environ.pop("BO_HPC_TRACE_FILE", None)
        os.environ.pop("BO_HPC_TRACE_ALL", None)
    sys.path[:0] = [str(args.module_dir), str(ROOT)]
    desktop = importlib.import_module("desktop")
    bo = importlib.import_module("bo_native_hpc")
    capabilities = bo.capabilities()
    assert capabilities["cuda"]
    # 服务与 direct 共用同进程驱动上下文；CLI 单独启动，冷成本单列。
    desktop.DATA = dest / "data"
    desktop.DATA.mkdir()
    inputs = [OLD_RAW / "baseline-initial/t7-05", OLD_RAW / "h2-expanded-final/t7-full-nc-step"]
    report = {"trace": args.trace, "cli": str(args.cli), "module": str(bo.__file__),
              "cliSha256": digest(args.cli.read_bytes()), "moduleSha256": digest(Path(bo.__file__).read_bytes()),
              "capabilities": capabilities, "cases": {}}
    with desktop.StudioHTTPServer(("127.0.0.1", 0), partial(desktop.QuietHandler, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{server.server_port}/api/native-voxel/v1/"
        native = json.loads(request(base_url+"capabilities", "GET")[0])
        assert native["cuda"]
        try:
            for case in inputs:
                head, base, poses, expected, source, identity = fixture(case)
                smaller = list(split_half(poses))
                jobs = [
                    ("cli", lambda: checked_cli(args.cli, case, dest/"cli.jsonl", expected)),
                    ("direct", lambda: checked_direct(bo, head, base, poses, expected)),
                    ("http", lambda: checked_http(base_url, head, base, poses, expected, source)),
                    ("http-half", lambda: checked_http(base_url, head, base, smaller, expected, source)),
                ]
                results = {label: [] for label, _ in jobs}
                report["cases"][case.name] = {"input": identity, "results": results}
                for run_no in range(args.repetitions):
                    rotation = run_no % len(jobs)
                    for label, work in jobs[rotation:] + jobs[:rotation]:
                        value = work()
                        results[label].append(value)
                        print(case.name, run_no, label, round(value["computeCommitMs"], 3), flush=True)
                    (dest/"report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--module-dir", type=lambda p: Path(p).resolve(), required=True)
    parser.add_argument("--cli", type=lambda p: Path(p).resolve(), required=True)
    parser.add_argument("--repetitions", type=int, default=6)
    parser.add_argument("--trace", action="store_true")
    options = parser.parse_args()
    output = options.destination.resolve()
    if Path.cwd().resolve() != ROOT or not output.is_relative_to(HERE / "raw") or options.repetitions < 1:
        parser.error("run from D:/CNC1 with a new destination inside .codex/native-hpc/h3/raw and repetitions >= 1")
    output.mkdir(parents=True, exist_ok=False)
    run(options, output)
