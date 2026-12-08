"""在项目内隔离运行 H0 浏览器和 Qt 的现有用例，保存原始结果。"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from math import ceil
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
import sys
import time
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[2]
RAW = Path(__file__).resolve().parent / "raw"
H3_RAW = RAW.parent / "h3" / "raw"
TESTS = ROOT / "tests"
SOURCE_FIXTURES = ["demo/FIVE_AXIS_TRANSFORMS.MPF", "assets/machines/dmg75/assembly.json"]
BROWSER_TESTS = {
    "realtime-cpu": "voxel-realtime.cjs",
    "realtime-cuda": "voxel-realtime.cjs",
    "lifecycle": "voxel-lifecycle.cjs",
    "transforms": "five-axis-transforms.cjs",
    "tool-collision": "tool-collision-browser.cjs",
    "fixture-collision": "fixture-collision-browser.cjs",
    "turn-collision": "turn-collision-browser.cjs",
    "ui": "ui.cjs",
}


def require_cwd():
    if Path.cwd().resolve() != ROOT:
        raise SystemExit(f"工作目录必须为 {ROOT}")


def run_qt(source_name, execution):
    """执行原 Qt 测试，只重定向其固定产物路径。"""
    source_file = TESTS / source_name
    source = source_file.read_text(encoding="utf-8")
    locations = {
        "voxel_cuda_qt.py": (
            (
                'desktop.DATA = ROOT / ".codex/voxel-cuda-qt-profile"',
                'desktop.DATA = _run / "qt-profile"',
            ),
            ('(ROOT / ".codex/voxel-cuda-qt.json")', '(_run / "voxel-cuda-qt.json")'),
        ),
    }
    for original, replaced in locations[source_name]:
        if source.count(original) != 1:
            raise RuntimeError(f"测试产物路径发生变化：{original}")
        source = source.replace(original, replaced)
    sys.argv = [str(source_file), execution["url"]]
    exec(compile(source, str(source_file), "exec"), {
        "__name__": "__main__", "__file__": str(source_file), "_run": Path(execution["run"]),
    })


def run_service(data):
    sys.path.insert(0, str(ROOT))
    import desktop
    if os.environ.get("BO_H3_TEST_BLOCK_SCHEDULER") == "1":
        class NativeModule:
            def __init__(self, module):
                self.module = module

            def __getattr__(self, name):
                return getattr(self.module, name)

            def Stock(self, grid, base, backend, **options):
                if backend == "native-cuda":
                    backend = "native-cuda-block"
                    print("H3 isolated service: creating native-cuda-block stock", flush=True)
                return self.module.Stock(grid, base, backend, **options)

        class BlockService(desktop.NativeVoxelService):
            def _load(self):
                return NativeModule(super()._load())

        desktop.NativeVoxelService = BlockService
    desktop.DATA = data
    sys.argv = [str(ROOT / "desktop.py"), "--browser", "--port", "0"]
    return desktop.main()


def start_url(service, server_file):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if service.poll() is not None:
            raise RuntimeError(f"实际桌面服务提前退出：{service.returncode}")
        if server_file.exists():
            try:
                url = json.loads(server_file.read_text(encoding="utf-8"))["url"]
                with urlopen(url, timeout=3) as reply:
                    if reply.status == 200:
                        return url
            except (OSError, ValueError):
                pass
        time.sleep(.15)
    raise RuntimeError("实际桌面服务未成功启动")


def copy_input(path, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, dest)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    assert hashlib.sha256(dest.read_bytes()).hexdigest() == digest
    return digest


def run_cases(args):
    run = (H3_RAW if args.h3 or args.trace_comparison or args.mesh_comparison else RAW) / args.run
    run.mkdir(parents=True)
    state = run / "server"
    tmp = run / "temp"
    tmp.mkdir()
    environment = dict(os.environ, TEMP=str(tmp), TMP=str(tmp), TMPDIR=str(tmp),
                       CUDA_CACHE_PATH=str(tmp / "cuda-cache"), CUPY_CACHE_DIR=str(tmp / "cupy-cache"),
                       PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", QT_LOGGING_TO_CONSOLE="1")
    environment["BO_H3_TEST_BLOCK_SCHEDULER"] = str(int(args.block_scheduler))
    trace_path = run / "service-trace.jsonl"
    if args.trace_comparison:
        environment.pop("BO_HPC_TRACE_ALL", None)
        environment.update(BO_HPC_TRACE_FILE=str(trace_path), BO_P01_TRACE_COMPARISON="1")
    if args.mesh_comparison:
        environment.update(BO_P01_MESH_COMPARISON="1")
    results = []
    native_run = args.backends or any(case.startswith("native-") for case in args.cases)
    sources = ["app.js", "scene.js", "sparse-voxel.js", "voxel-gpu.js", "desktop.py", str(Path(__file__).relative_to(ROOT))]
    if native_run:
        sources.extend(["native-voxel.js", "native_voxel_service.py"])
        module = Path(environment.get("BO_CNC_NATIVE_MODULE_DIR", ROOT / ".codex/native-hpc/build/cuda-python-release")).resolve()
        sources.extend(str(path) for path in module.glob("bo_native_hpc*.pyd"))
    hashes = {source: hashlib.sha256((ROOT / source).read_bytes()).hexdigest() for source in sources}
    service_command = [sys.executable, "-B", __file__, "--serve", str(state)]
    with (run / "service.log").open("wb") as service_log:
        with subprocess.Popen(service_command, stdout=service_log, stderr=subprocess.STDOUT,
                              cwd=ROOT, env=environment) as service:
            try:
                url = start_url(service, state / "server.json")
                capability = json.load(urlopen(url + "api/voxel-gpu", timeout=120))
                (run / "capability.json").write_text(json.dumps(capability, ensure_ascii=False, indent=2), encoding="utf-8")
                print(f"{url} {capability}", flush=True)
                if native_run:
                    native = json.load(urlopen(url + "api/native-voxel/v1/capabilities", timeout=120))
                    (run / "native-capability.json").write_text(json.dumps(native, ensure_ascii=False, indent=2), encoding="utf-8")
                    print(f"原生能力 {native}", flush=True)
                for name in args.cases:
                    case = run / name
                    case.mkdir()
                    results.append(run_case(name, case, url, environment, args))
                if args.trace_comparison and not any(result["exitCode"] for result in results):
                    validate_trace_join(run / "interactive/benchmark.json", trace_path, run / "trace-join.json")
            finally:
                service.terminate()
                service.wait(timeout=12)
                (run / "commands.json").write_text(json.dumps({
                    "cwd": str(ROOT), "dateUtc": datetime.now(timezone.utc).isoformat(), "service": service_command,
                    "serviceExitOnTermination": service.returncode, "sourcesSha256": hashes, "cases": results,
                }, ensure_ascii=False, indent=2), encoding="utf-8")
    return int(any(result["exitCode"] != 0 for result in results))


def validate_trace_join(benchmark_path, server_path, target_path):
    """跨进程只关联协议身份，不做未校正时钟相减。"""
    keys = ("stockId", "runId", "jobId", "sequence", "stockVersionBefore", "version")
    browser = json.loads(benchmark_path.read_text(encoding="utf-8"))
    assert browser["pass"], browser.get("failure")
    rows = [span for run in browser["runs"] if run["traceOn"] for span in run["hpcTrace"]["spans"]
            if span["stage"] == "request" and span["method"] == "POST"]
    assert rows, "浏览器没有发出关联请求"
    expected = {tuple(row[key] for key in keys): row for row in rows}
    assert len(expected) == len(rows), "浏览器有重复事务"
    deadline = time.monotonic() + 5
    while True:
        try:
            records = [json.loads(line) for line in server_path.read_text(encoding="utf-8").splitlines()]
        except (FileNotFoundError, json.JSONDecodeError):
            records = []
        sweeps = [record for record in records if record["kind"] == "sweep"]
        if len(sweeps) >= len(expected) or time.monotonic() >= deadline:
            break
        time.sleep(.025)
    actual = {tuple(row[key] for key in keys): row for row in sweeps}
    assert len(sweeps) == len(actual) == len(expected) and actual.keys() == expected.keys()
    seeds = [record for record in records if record["kind"] == "seed"]
    seed_local = [span for run in browser["runs"] if run["traceOn"] for span in run["hpcTrace"]["spans"]
                  if span["stage"] == "request" and span["method"] == "PUT"]
    seed_keys = ("stockId", "runId", "version")
    seed_actual = {tuple(row[key] for key in seed_keys): row for row in seeds}
    assert len(seeds) == len(seed_actual) == len(seed_local) == sum(run["traceOn"] for run in browser["runs"])

    def check_request(local, server):
        identity = (local["stockId"], local["runId"], local.get("jobId"))
        assert server["backend"] == local["backend"]
        for field in ("requestBytes", "responseBytes"):
            assert server[field] == local[field], (identity, field)
        header_ms = float(next(part.split("=")[-1] for part in local["serverTiming"].split(",")
                               if part.strip().startswith("serviceToHeaders;dur=")))
        assert abs(header_ms - server["stagesMs"]["serviceToHeaders"]) <= 1e-6

    for local in seed_local:
        check_request(local, seed_actual[tuple(local[key] for key in seed_keys)])
    for identity, local in expected.items():
        server = actual[identity]
        check_request(local, server)
        assert server["native"] is not None, identity
    hot = [run for backend in browser["backends"] for run in
           [run for run in browser["runs"] if run["traceOn"] and run["backend"] == backend][1:]]
    intervals = {}
    clock_totals = []
    for run in hot:
        measured = [span for span in run["hpcTrace"]["spans"] if run["times"]["start"] <= span["startMs"] <= run["times"]["done"]]
        ticks = {}
        for span in measured:
            stage = span["stage"]
            if stage == "frame-clock":
                reason = span["blockedBy"] if span["disposition"] == "blocked" else span["disposition"]
                ticks[reason] = ticks.get(reason, 0) + span["availableTickMs"]
            elif stage == "request" and span["method"] == "POST":
                intervals.setdefault("fetchToHeadersMs", []).append(span["headersMs"] - span["fetchStartMs"])
                intervals.setdefault("headersToFullBodyMs", []).append(span["bodyEndMs"] - span["headersMs"])
                record = actual[tuple(span[key] for key in keys)]
                for field, ms in record["stagesMs"].items():
                    intervals.setdefault("server." + field, []).append(ms)
                for field, ms in record["native"].items():
                    if field.endswith("Ms"):
                        intervals.setdefault("native." + field, []).append(ms)
            else:
                intervals.setdefault(stage, []).append(span["endMs"] - span["startMs"])
        clock_totals.append(ticks)
    stats = {key: {"n": len(samples), "p50Ms": median(samples), "p95Ms": sorted(samples)[ceil(len(samples) * .95) - 1],
                   "maxMs": max(samples)} for key, samples in intervals.items()}
    summaries = {}
    for backend in browser["backends"]:
        samples = [[run["wallAutoThroughPublishMs"] for run in browser["runs"]
                    if run["backend"] == backend and run["traceOn"] == trace_on] for trace_on in (False, True)]
        summaries[backend] = {
            "traceOffMs": samples[0], "traceOnMs": samples[1],
            "hotPairedDeltasMs": [trace_on - trace_off for trace_off, trace_on in zip(samples[0][1:], samples[1][1:])],
        }
    target_path.write_text(json.dumps({"schemaVersion": 1, "matchedSweeps": len(actual),
                                      "matchedSeeds": sum(row["kind"] == "seed" for row in records),
                                      "joinKeys": keys, "wall": summaries, "hotTraceIntervalStats": stats,
                                      "hotClockTotalsByDispositionMs": clock_totals,
                                      "pass": True}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"H3 浏览器与服务事务一一关联 {len(actual)} 项", flush=True)


def run_case(name, case, url, environment, args):
    env = dict(environment, BO_CNC_URL=url)
    copies = {}
    if name in ("qt", "native-qt"):
        source = TESTS / "voxel_cuda_qt.py"
        copies[str(source.relative_to(ROOT))] = hashlib.sha256(source.read_bytes()).hexdigest()
        if name == "native-qt":
            url += "?voxelBackend=native-cuda"
        command = [sys.executable, "-B", __file__, "--qt", json.dumps({"run": str(case), "url": url})]
    elif name == "interactive":
        source = Path(__file__).with_name("h0-ui-interactive.cjs")
        copies[str(source.relative_to(ROOT))] = hashlib.sha256(source.read_bytes()).hexdigest()
        command = [shutil.which("node"), str(source), str(case / "benchmark.json"), str(args.repeats)]
        if args.backends:
            command.extend([args.backends, str(RAW / "ui-h0-interactive/interactive/benchmark.json")])
    elif name in ("native-lifecycle", "native-failure"):
        source = Path(__file__).with_name("h2-ui-lifecycle.cjs")
        copies[str(source.relative_to(ROOT))] = hashlib.sha256(source.read_bytes()).hexdigest()
        command = [shutil.which("node"), str(source), str(case / "lifecycle.json"),
                   str(RAW / "ui-h0-interactive/interactive/benchmark.json")]
        if name == "native-failure":
            command.append("failure-only")
    else:
        test_name = BROWSER_TESTS[name]
        names = [f"tests/{test_name}", "tests/operate-actions.cjs"]
        if name == "transforms":
            names.extend(SOURCE_FIXTURES)
        for filename in names:
            copies[filename] = copy_input(ROOT / filename, case / filename)
        for directory in (".codex", "screenshots", "data"):
            (case / directory).mkdir()
        downloads = case / "downloads"
        downloads.mkdir()
        env["TMP"] = env["TEMP"] = env["TMPDIR"] = str(downloads)
        if name.startswith("realtime-"):
            env.update(BO_VOXEL_RESOLUTION="0.5", BO_VOXEL_BACKEND=name.removeprefix("realtime-"),
                       BO_VOXEL_ISOLATED=str(int(args.isolated)), BO_SOFTWARE_WEBGL=str(int(args.software)))
        command = [shutil.which("node"), str(case / "tests" / test_name)]
    print(name, "开始", flush=True)
    started = time.monotonic()
    with (case / "command.log").open("wb") as output:
        process = subprocess.run(command, cwd=ROOT, env=env, stdout=output, stderr=subprocess.STDOUT)
    exit_code = process.returncode
    if name == "native-qt" and exit_code == 0:
        actual = json.loads((case / "voxel-cuda-qt.json").read_text(encoding="utf-8"))
        expected = json.loads((RAW / "ui-h0-default/qt/voxel-cuda-qt.json").read_text(encoding="utf-8"))
        matching = ["removedVoxels", "materialVoxels", "displayedRemovedVoxels", "displayedProgress", "voxelResolutionMm"]
        result = {"nativeCuda": actual["metrics"]["materialBackend"] == "native-cuda" and int(actual["metrics"]["nativeStockVersion"]) > 0,
                  "sameTriangles": actual["stockTriangles"] == expected["stockTriangles"],
                  "equalMetrics": {key: actual["metrics"][key] == expected["metrics"][key] for key in matching}}
        (case / "comparison.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        if not (result["nativeCuda"] and result["sameTriangles"] and all(result["equalMetrics"].values())):
            exit_code = 1
    report = {
        "case": name, "exitCode": exit_code, "wallS": time.monotonic() - started, "command": command,
        "environment": {key: val for key, val in env.items() if key.startswith("BO_") or key in ("TEMP", "CUPY_CACHE_DIR", "CUDA_CACHE_PATH")},
        "inputSha256": copies,
    }
    print(name, exit_code, f'{report["wallS"]:.3f}s', flush=True)
    return report


def main():
    require_cwd()
    parser = argparse.ArgumentParser()
    parser.add_argument("--serve", type=Path)
    parser.add_argument("--qt", type=json.loads)
    parser.add_argument("--run")
    parser.add_argument("--isolated", action="store_true")
    parser.add_argument("--software", action="store_true")
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--backends", choices=("B0,B1,B2,B3", "B1,B3", "B2,B3", "B2", "B3"))
    parser.add_argument("--trace-comparison", action="store_true")
    parser.add_argument("--mesh-comparison", action="store_true")
    parser.add_argument("--h3", action="store_true", help="将本次产物放到 H3 原始证据目录")
    parser.add_argument("--block-scheduler", action="store_true", help="仅为本次隔离服务选择 H3.1 CUDA 块调度")
    parser.add_argument("cases", nargs="*")
    args = parser.parse_args()
    if args.serve:
        return run_service(args.serve)
    if args.qt:
        return run_qt("voxel_cuda_qt.py", args.qt)
    if not args.run or Path(args.run).name != args.run or not args.cases:
        parser.error("指定项目内本次产物目录 --run 和待验证用例")
    supported = {*BROWSER_TESTS, "qt", "interactive", "native-qt", "native-lifecycle", "native-failure"}
    if set(args.cases) - supported:
        parser.error(f"未知用例：{', '.join(set(args.cases) - supported)}")
    if args.repeats < 1:
        parser.error("--repeats 至少为 1")
    if args.block_scheduler and (not args.h3 or ("interactive" in args.cases and args.backends != "B3")):
        parser.error("--block-scheduler 要求 --h3；interactive 只允许原生 CUDA 的 B3")
    if args.trace_comparison and (not args.backends or args.cases != ["interactive"]):
        parser.error("--trace-comparison 只能搭配 --backends 和单一 interactive 用例")
    if args.mesh_comparison and (args.trace_comparison or args.backends != "B3" or args.cases != ["interactive"]):
        parser.error("--mesh-comparison 只接受独立 B3 interactive 用例")
    return run_cases(args)


if __name__ == "__main__":
    sys.exit(main())
