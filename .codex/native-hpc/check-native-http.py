"""2026-12-07 Codex。通过真实本机 HTTP 检查原生事务容量、重试和撤销。"""

from functools import partial
import json
import os
from pathlib import Path
import struct
import sys
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / ".codex/native-hpc/raw"
sys.path.insert(0, str(ROOT))
import desktop


def request(base, path, method="GET", metadata=None, body=None):
    headers = {"Content-Type": "application/octet-stream", "X-BO-Native": json.dumps({"schemaVersion": 1, **metadata})} if metadata else {}
    try:
        response = urlopen(Request(base + path, data=body, headers=headers, method=method), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read()


def check(base):
    code, _, body = request(base, "/capabilities")
    capability = json.loads(body)
    assert code == 200 and capability["cuda"] and capability["cpu"]
    fixture = RAW / "baseline-initial/flat"
    pose = (fixture / "000.pose").read_bytes()
    initial = (fixture / "base.u32").read_bytes()
    expected = (fixture / "removed.u32").read_bytes()
    signature = json.loads((fixture / "input.json").read_text(encoding="utf-8"))["baseSignature"]
    seed = pose[:48] + struct.pack("<I", len(initial)) + initial

    def create(stock_id):
        return request(base, f"/stocks/{stock_id}", "PUT", {"backend": "native-cuda", "stockId": stock_id,
                       "runId": stock_id, "remaining": "92160", "baseSignature": signature}, seed)

    created = [create(f"capacity-{slot}")[0] for slot in range(4)]
    code, headers, body = create("overflow")
    assert created == [200] * 4 and code == 429 and headers["Retry-After"] == "1"
    assert json.loads(body)["reason"] == "native stock capacity reached"
    overflow = {"status": code, "retryAfter": headers["Retry-After"], "reason": json.loads(body)["reason"]}
    assert request(base, "/stocks/capacity-0", "DELETE")[0] == 204
    assert create("overflow")[0] == 200
    assert create("capacity-0")[0] == 409

    path = "/stocks/overflow/sweep"
    job = {"stockId": "overflow", "runId": "overflow", "jobId": "first", "sequence": "1",
           "stockVersionBefore": "0", "units": "mm", "frameId": "stock-local", "programRevision": "fixture",
           "toolRevision": "flat", "frameRevision": "fixture", "motionWindowId": "first", "tSimStartS": 0, "tSimEndS": 1}
    status, first_headers, delta = request(base, path, "POST", job, pose)
    repeated, retry_headers, retry_delta = request(base, path, "POST", job, pose)
    receipt = json.loads(first_headers["X-BO-Native"])
    assert status == repeated == 200 and delta == expected == retry_delta
    assert receipt == json.loads(retry_headers["X-BO-Native"])
    assert receipt["version"] == "1" and receipt["removed"] == "10176" and receipt["remaining"] == "81984"
    rejected = request(base, path, "POST", {**job, "jobId": "wrong-order", "sequence": "3"}, pose)[0]
    assert rejected == 409
    assert request(base, "/stocks/overflow", "DELETE")[0] == 204
    assert request(base, path, "POST", job, pose)[0] == 404
    for slot in range(1, 4):
        assert request(base, f"/stocks/capacity-{slot}", "DELETE")[0] == 204
    return {"capabilities": capability, "createStatuses": created, "capacity": overflow, "retry": receipt,
            "bytes": len(delta), "wrongSequence": rejected, "staleSweep": 404}


def main():
    assert Path.cwd() == ROOT
    with desktop.StudioHTTPServer(("127.0.0.1", 0), partial(desktop.QuietHandler, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            report = check(base + "/api/native-voxel/v1")
            assert request(base, "/")[0] == 200
            os.environ["BO_CNC_NATIVE_MODULE_DIR"] = str(RAW / "deliberately-absent-native-module")
            server.native_voxel = desktop.NativeVoxelService()
            code, _, body = request(base, "/api/native-voxel/v1/capabilities")
            unavailable = json.loads(body)
            assert code == 200 and unavailable["cpu"] is False and unavailable["cuda"] is False
            assert request(base, "/")[0] == 200
            report["missingExtension"] = unavailable
        finally:
            server.shutdown()
            thread.join()
    print(json.dumps(report, ensure_ascii=False))
    (RAW / "h2-native-http-final.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
