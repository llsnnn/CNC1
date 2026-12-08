"""2026-12-07 Codex。在隔离本机服务上复跑四后端，采样常规资源使用。"""

import argparse
from functools import partial
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from threading import Thread
from time import perf_counter


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import desktop


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("destination")
    parser.add_argument("--expanded", action="store_true", help="比较闭合 STL 空腔和完整 T7 工步")
    options = parser.parse_args()
    destination = (ROOT / options.destination).resolve()
    if not any(destination.is_relative_to(ROOT / relative)
               for relative in (".codex/native-hpc/raw", ".codex/native-hpc/h3/raw")):
        raise SystemExit("报告路径须位于原生专项 raw 目录")
    destination.mkdir(parents=True, exist_ok=False)
    desktop.DATA = destination / "service-data"
    desktop.DATA.mkdir()
    node = shutil.which("node")
    smi = shutil.which("nvidia-smi")
    with desktop.StudioHTTPServer(("127.0.0.1", 0), partial(desktop.QuietHandler, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{server.server_port}/"
        command = [node, "tools/native-hpc-baseline.mjs", str(destination)]
        settings = dict(os.environ, BO_CNC_URL=url, BO_CNC_BENCH_NATIVE="1", PYTHONDONTWRITEBYTECODE="1")
        if options.expanded:
            settings["BO_CNC_BENCH_EXPANDED"] = "1"
            command.insert(1, "--max-old-space-size=4096")
        monitor = [smi, "--query-gpu=timestamp,memory.used,temperature.gpu,clocks.sm,utilization.gpu", "--format=csv", "--loop-ms=250"]
        started = perf_counter()
        with (destination / "gpu-samples.csv").open("wb") as gpu, (destination / "run.log").open("wb") as log:
            sample = subprocess.Popen(monitor, cwd=ROOT, stdout=gpu, stderr=subprocess.STDOUT) if smi else None
            try:
                result = subprocess.run(command, cwd=ROOT, env=settings, stdout=log, stderr=subprocess.STDOUT, check=False)
            finally:
                if sample and sample.poll() is None:
                    sample.terminate()
                    sample.wait(timeout=10)
                server.shutdown()
                thread.join()
    report = {"command": command, "url": url, "expanded": options.expanded,
              "wallSeconds": perf_counter() - started, "exit": result.returncode,
              "gpuMonitor": monitor if smi else None}
    (destination / "run.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
