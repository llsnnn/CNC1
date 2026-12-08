"""2026-12-07 Codex：复用生产服务和既有 Node 全量断言，隔离 H0 验证数据。"""

import datetime as dt
from functools import partial
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
from time import perf_counter
from urllib.request import urlopen


root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
import desktop


def main():
    if Path.cwd() != root:
        raise SystemExit(f"在 {root} 运行本验证。")
    run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    raw = Path(__file__).resolve().parent / "raw" / f"h0-regression-{run_id}"
    raw.mkdir(parents=True)
    desktop.DATA = raw / "service-data"
    desktop.DATA.mkdir()
    environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", BO_CNC_OCP_PYTHON=sys.executable)
    node = shutil.which("node")
    if not node:
        raise SystemExit("未找到 Node.js。")
    test_paths = sorted((root / "tests").glob("*.test.mjs"))
    command = [node, "--test", "--test-reporter=tap", "--test-concurrency=1", *map(str, test_paths)]
    metadata = {
        "runId": run_id,
        "workingDirectory": str(root),
        "command": command,
        "ocpDistribution": next(importlib.metadata.distributions(name="cadquery-ocp", path=[root / "tools/cad_converter/vendor"])).version,
        "inputs": {
            str(path): hashlib.sha256((root / path).read_bytes()).hexdigest()
            for path in (
                Path("tests/material-precision.test.mjs"),
                Path("tests/material_precision_ocp.py"),
                Path("tests/voxel-cuda.test.mjs"),
                Path("demo/impeller-toolpaths.json"),
                Path("demo/DMU75_IMPELLER_FULL_SIM.MPF"),
            )
        },
    }
    handler = partial(desktop.QuietHandler, directory=str(root))
    with desktop.StudioHTTPServer(("127.0.0.1", 0), handler) as server:
        service = threading.Thread(target=server.serve_forever, daemon=True)
        service.start()
        url = f"http://127.0.0.1:{server.server_port}/"
        environment["BO_CNC_URL"] = url
        metadata["environment"] = {key: environment[key] for key in ("PYTHONDONTWRITEBYTECODE", "BO_CNC_OCP_PYTHON", "BO_CNC_URL")}
        try:
            with urlopen(f"{url}api/voxel-gpu", timeout=30) as response:
                metadata["cudaProbe"] = json.load(response)
            metadata_path = raw / "run.json"
            metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps({"artifacts": str(raw), "testFiles": len(test_paths), "cuda": metadata["cudaProbe"],
                              "ocpDistribution": metadata["ocpDistribution"]}, ensure_ascii=False), flush=True)
            started = perf_counter()
            with (raw / "node.tap").open("wb") as output:
                run = subprocess.run(command, env=environment, stdout=output, stderr=subprocess.STDOUT, check=False)
            metadata["wallSeconds"] = perf_counter() - started
            metadata["exitCode"] = run.returncode
            metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
        finally:
            server.shutdown()
            service.join()
    print(f"Node exit={run.returncode} wall={metadata['wallSeconds']:.3f}s", flush=True)
    return run.returncode


if __name__ == "__main__":
    raise SystemExit(main())
