"""本地真实 HTTP、pybind11 和材料回放验收。日期 2026-12-07，Codex。"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import hashlib
import http.client
import json
from pathlib import Path
import struct
import sys
from threading import Barrier, Thread
import time


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import desktop


def request(port, method, path, body=None, stamp=None, abandon=False):
    headers = {}
    if body is not None:
        headers = {"Content-Type": "application/octet-stream", "X-BO-Native": json.dumps(stamp, separators=(",", ":"))}
    with_connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        with_connection.request(method, path, body, headers)
        response = with_connection.getresponse()
        metadata = response.getheader("X-BO-Native")
        payload = None if abandon else response.read()
        return response.status, json.loads(metadata) if metadata else None, payload
    finally:
        with_connection.close()


def run_case(port, backend, directory, run_id, *, check_lifecycle):
    packets = [path.read_bytes() for path in sorted(directory.glob("*.pose"))]
    reference = (directory / "removed.u32").read_bytes()
    base = (directory / "base.u32").read_bytes()
    info = json.loads((directory / "input.json").read_text(encoding="utf-8"))
    signature = info["baseSignature"]
    remaining = info["stats"]["materialVoxels"] + info["stats"]["removedVoxels"]
    side = struct.unpack_from("<I", packets[0], 12)[0]
    stride = 12 + side**3 // 8
    seed = packets[0][:48] + struct.pack("<I", len(base)) + base
    path = f"/api/native-voxel/v1/stocks/{run_id}"
    meta = {"schemaVersion": 1, "stockId": run_id, "runId": run_id, "backend": backend,
            "baseSignature": signature, "remaining": str(remaining)}
    started = time.perf_counter()
    http, _, result = request(port, "PUT", path, seed, meta)
    assert http == 200, (http, result)
    assert json.loads(result)["remaining"] == str(remaining)
    initialized = time.perf_counter()
    version = json.loads(result)["version"]
    aggregate = {}
    measurements = []
    for i, packet in enumerate(packets, 1):
        stamp = {"schemaVersion": 1, "stockId": run_id, "runId": run_id, "jobId": f"job-{i}",
                 "sequence": str(i), "stockVersionBefore": version, "programRevision": "test-program",
                 "frameRevision": "test-frame", "toolRevision": "frozen-tools", "motionWindowId": f"window-{i}",
                 "tSimStartS": i - 1, "tSimEndS": i, "units": "mm", "frameId": "stock-local"}
        began = time.perf_counter()
        status, receipt, records = request(port, "POST", f"{path}/sweep", packet, stamp, abandon=check_lifecycle and i == 1)
        if records is None:
            replay_status, replay_receipt, records = request(port, "POST", f"{path}/sweep", packet, stamp)
            assert replay_status == 200 and receipt == replay_receipt
        measurements.append({"batch": i, "httpMs": (time.perf_counter() - began) * 1000, "responseBytes": len(records)})
        assert status == 200, (status, records)
        assert receipt["backend"] == backend and receipt["sequence"] == str(i) and receipt["stockVersionBefore"] == version
        assert int(receipt["version"]) == int(version) + 1
        assert len(records) % stride == 0
        version = receipt["version"]
        delta_count = 0
        for row in range(0, len(records), stride):
            key = struct.unpack_from("<3I", records, row)
            mask = int.from_bytes(records[row + 12:row + stride], "little")
            previous = aggregate.get(key, 0)
            assert mask and not previous & mask
            aggregate[key] = previous | mask
            delta_count += mask.bit_count()
        remaining -= delta_count
        assert str(delta_count) == receipt["removed"] and str(remaining) == receipt["remaining"]
        if check_lifecycle and i == 1:
            invalid = dict(stamp, motionWindowId="different")
            assert request(port, "POST", f"{path}/sweep", packet, invalid)[0] == 409
            invalid = dict(stamp, jobId="stale", sequence="2")
            assert request(port, "POST", f"{path}/sweep", packet, invalid)[0] == 409
    committed = time.perf_counter()
    actual = b"".join(struct.pack("<3I", *key) + aggregate[key].to_bytes(stride - 12, "little")
                      for key in sorted(aggregate, key=lambda coord: coord[::-1]))
    assert remaining == info["stats"]["materialVoxels"] and actual == reference
    assert request(port, "DELETE", path)[0] == 204
    if check_lifecycle:
        assert request(port, "POST", f"{path}/sweep", packet, stamp)[0] == 404
        assert request(port, "PUT", path, seed, meta)[0] == 409
        restored = run_id + "-restore"
        path = f"/api/native-voxel/v1/stocks/{restored}"
        meta = dict(meta, stockId=restored, runId=restored, remaining=str(remaining))
        assert request(port, "PUT", path, seed + reference[:-1], meta)[0] == 400
        status, _, restored_data = request(port, "PUT", path, seed + reference, meta)
        assert status == 200 and json.loads(restored_data)["remaining"] == str(remaining)
        stamp = dict(stamp, stockId=restored, runId=restored, sequence="1", stockVersionBefore=json.loads(restored_data)["version"])
        status, receipt, records = request(port, "POST", f"{path}/sweep", packet, stamp)
        assert status == 200 and receipt["removed"] == "0" and records == b""
        assert request(port, "DELETE", path)[0] == 204
    return {"case": directory.name, "backend": backend, "sha256": hashlib.sha256(actual).hexdigest(),
            "removedVoxels": info["stats"]["removedVoxels"], "remaining": remaining, "initializationMs": (initialized - started) * 1000,
            "computeCommitMs": (committed - initialized) * 1000, "windows": measurements, "lifecycle": check_lifecycle}


def check_admission(port, directory, backend):
    if not directory.is_dir():
        return None
    packet = max(directory.glob("*.pose"), key=lambda path: path.stat().st_size).read_bytes()
    base = (directory / "base.u32").read_bytes()
    info = json.loads((directory / "input.json").read_text(encoding="utf-8"))
    stock_id = f"busy-{backend}"
    path = f"/api/native-voxel/v1/stocks/{stock_id}"
    remaining = info["stats"]["materialVoxels"] + info["stats"]["removedVoxels"]
    meta = {"schemaVersion": 1, "stockId": stock_id, "runId": stock_id, "backend": backend,
            "baseSignature": info["baseSignature"], "remaining": str(remaining)}
    status, _, result = request(port, "PUT", path, packet[:48] + struct.pack("<I", len(base)) + base, meta)
    assert status == 200, (status, result)
    stamp = {"schemaVersion": 1, "stockId": stock_id, "runId": stock_id, "jobId": "contended-job", "sequence": "1",
             "stockVersionBefore": json.loads(result)["version"], "programRevision": "T7", "frameRevision": "test-frame",
             "toolRevision": "frozen-tools", "motionWindowId": "batch", "tSimStartS": 0, "tSimEndS": 0,
             "units": "mm", "frameId": "stock-local"}
    barrier = Barrier(4)

    def contender(_):
        barrier.wait(timeout=10)
        return request(port, "POST", path + "/sweep", packet, stamp)

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(contender, range(4)))
    accepted = [result for result in results if result[0] == 200]
    statuses = [result[0] for result in results]
    assert accepted and 429 in statuses and set(statuses) <= {200, 429}, statuses
    assert all(result == accepted[0] for result in accepted)
    assert request(port, "POST", path + "/sweep", packet, stamp) == accepted[0]
    assert request(port, "DELETE", path)[0] == 204
    return {"backend": backend, "concurrentStatuses": statuses, "remaining": accepted[0][1]["remaining"]}


def main():
    args = argparse.ArgumentParser()
    args.add_argument("fixtures", type=Path)
    args.add_argument("--repetitions", type=int, default=1)
    args.add_argument("--require-cuda", action="store_true")
    options = args.parse_args()
    assert options.repetitions > 0
    with desktop.StudioHTTPServer(("127.0.0.1", 0), partial(desktop.QuietHandler, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            status, _, result = request(server.server_port, "GET", "/api/native-voxel/v1/capabilities")
            capabilities = json.loads(result)
            assert status == 200 and capabilities["cpu"], capabilities
            assert not options.require_cuda or capabilities["cuda"], capabilities
            print(json.dumps({"capabilities": capabilities}), flush=True)
            backends = ["native-cpu", "native-cuda"] if capabilities["cuda"] else ["native-cpu"]
            for directory in sorted(options.fixtures.iterdir()):
                if not directory.is_dir():
                    continue
                for run in range(options.repetitions):
                    for backend in backends:
                        data = run_case(server.server_port, backend, directory, f"{directory.name}-{backend}-{run}",
                                        check_lifecycle=run == 0)
                        print(json.dumps(data), flush=True)
            for backend in backends:
                result = check_admission(server.server_port, options.fixtures / "t7-05", backend)
                if result is not None:
                    print(json.dumps(result), flush=True)
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
