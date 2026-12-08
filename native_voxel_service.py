"""本机原生体素材料事务。Qt 和原 CuPy 服务可以独立启动。"""

from dataclasses import dataclass
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import logging
import math
import os
from pathlib import Path
import re
import struct
import sysconfig
import threading
from time import monotonic, perf_counter_ns


_PREFIX = "/api/native-voxel/v1"
_STOCK_PATH = re.compile(r"/api/native-voxel/v1/stocks/([A-Za-z0-9_-]{1,100})(/sweep)?")
_IDENTITY = re.compile(r"[A-Za-z0-9_.:-]{1,100}")
_UNSIGNED = re.compile(r"0|[1-9][0-9]{0,19}")
_MAX_SEED_BYTES = 64 * 1024 * 1024
_MAX_POSE_BYTES = 48 + 160 * 16384
_MAX_STOCKS = 4
_STOCK_IDLE_SECONDS = 300
_ROOT = Path(__file__).resolve().parent
_LOG = logging.getLogger(__name__)


def _elapsed_ms(start):
    return (perf_counter_ns() - start) / 1_000_000


class RequestError(Exception):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status = status


@dataclass
class StockEntry:
    stock: object
    backend: str
    run_id: str
    touched: float
    sequence: int = 0
    last: tuple | None = None


def _identifier(value):
    if not isinstance(value, str) or not _IDENTITY.fullmatch(value):
        raise RequestError(400, "invalid transaction identity")
    return value


def _uint(value):
    if not isinstance(value, str) or not _UNSIGNED.fullmatch(value) or int(value) >= 2**64:
        raise RequestError(400, "invalid unsigned decimal field")
    return int(value)


def _metadata(header):
    if not header or len(header) > 4096:
        raise RequestError(400, "invalid native request metadata length")
    try:
        value = json.loads(header)
    except ValueError as error:
        raise RequestError(400, "invalid native request metadata") from error
    if not isinstance(value, dict) or type(value.get("schemaVersion")) is not int or value["schemaVersion"] != 1:
        raise RequestError(400, "unsupported native schema version")
    return value


class NativeVoxelService:
    def __init__(self):
        self._entries = {}
        self._retired = {}
        self._lock = threading.Lock()
        self._slot = threading.Lock()
        self._module_lock = threading.Lock()
        self._module = None
        trace = os.environ.get("BO_HPC_TRACE_FILE")
        self._trace_path = Path(trace) if trace else None
        self._trace_all = os.environ.get("BO_HPC_TRACE_ALL") == "1"
        self._trace_lock = threading.Lock()

    def _write_trace(self, trace):
        try:
            with self._trace_lock, self._trace_path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(trace, separators=(",", ":"), allow_nan=False) + "\n")
        except OSError:
            _LOG.exception("Cannot write native HPC timing record")

    def _load(self):
        with self._module_lock:
            if self._module is not None:
                return self._module
            build = _ROOT / ".codex/native-hpc/build"
            override = os.environ.get("BO_CNC_NATIVE_MODULE_DIR")
            candidates = [Path(override)] if override else [build / "cuda-python-release", build / "python-release"]
            failures = []
            for directory in candidates:
                path = directory / ("bo_native_hpc" + sysconfig.get_config_var("EXT_SUFFIX"))
                if not path.is_file():
                    continue
                try:
                    spec = spec_from_file_location("bo_native_hpc", path)
                    module = module_from_spec(spec)
                    spec.loader.exec_module(module)
                except (ImportError, OSError) as error:
                    failures.append(f"{directory.name}: {error}")
                    continue
                self._module = module
                return module
        reason = "原生扩展加载失败：" + " / ".join(failures) if failures else "当前 Python ABI 对应的原生扩展未构建"
        raise RequestError(503, reason)

    def capabilities(self):
        try:
            return self._load().capabilities()
        except RequestError as error:
            return {"schemaVersion": 1, "cpu": False, "cuda": False, "device": "", "reason": str(error)}

    def _expire(self, now):
        for key, entry in list(self._entries.items()):
            if now - entry.touched > _STOCK_IDLE_SECONDS:
                del self._entries[key]
        for key, touched in list(self._retired.items()):
            if now - touched > 30:
                del self._retired[key]

    def _retire(self, key):
        with self._lock:
            self._entries.pop(key, None)
            self._expire(monotonic())
            if len(self._retired) >= 256:
                del self._retired[next(iter(self._retired))]
            self._retired[key] = monotonic()

    def _create(self, stock_id, meta, body, stages=None):
        started = perf_counter_ns() if stages is not None else 0
        backend = meta.get("backend")
        if backend not in ("native-cpu", "native-cuda") or stock_id != _identifier(meta.get("stockId")):
            raise RequestError(400, "invalid native backend or stock id")
        run_id = _identifier(meta.get("runId"))
        remaining = _uint(meta.get("remaining"))
        signature = _identifier(meta.get("baseSignature"))
        if len(body) < 52:
            raise RequestError(400, "truncated stock packet")
        end = 52 + struct.unpack_from("<I", body, 48)[0]
        if end > len(body) or end % 4 or len(body) % 4:
            raise RequestError(400, "invalid stock bitmap lengths")
        with self._lock:
            self._expire(monotonic())
            if stock_id in self._entries or stock_id in self._retired:
                raise RequestError(409, "stock identity is already used or retired")
            if len(self._entries) >= _MAX_STOCKS:
                raise RequestError(429, "native stock capacity reached")
        module = self._load()
        if backend == "native-cuda" and not module.capabilities().get("cuda"):
            raise RequestError(503, "native CUDA device unavailable")
        if stages is not None:
            if not hasattr(module.Delta, "profiled_records"):
                raise RequestError(503, "native module does not support timing")
            stages["seedValidation"] = _elapsed_ms(started)
            started = perf_counter_ns()
        grid = module.read_pose_grid(body[:48])
        base = body[52:end]
        if stages is not None:
            stages["seedDecode"] = _elapsed_ms(started)
            started = perf_counter_ns()
            stock = module.Stock(grid, base, backend, timings=True)
            stages["seedPybindStock"] = _elapsed_ms(started)
            started = perf_counter_ns()
        else:
            stock = module.Stock(grid, base, backend)
        if stock.base_signature != signature:
            raise RequestError(400, "initial stock signature mismatch")
        if end != len(body) or stock.remaining != remaining:
            stock.restore(module.Snapshot(grid, signature, 0, remaining, body[end:]), stock.version)
        with self._lock:
            if stock_id in self._retired:
                raise RequestError(409, "stock was cancelled during initialization")
            self._entries[stock_id] = StockEntry(stock, backend, run_id, monotonic())
        if stages is not None:
            stages["seedRestoreAndRegister"] = _elapsed_ms(started)
        return {"stockId": stock_id, "runId": run_id, "backend": backend,
                "version": str(stock.version), "remaining": str(stock.remaining)}

    def _sweep(self, stock_id, meta, body, trace=None):
        stages = None if trace is None else trace["stagesMs"]
        started = perf_counter_ns() if stages is not None else 0
        if stock_id != _identifier(meta.get("stockId")) or meta.get("units") != "mm" or meta.get("frameId") != "stock-local":
            raise RequestError(400, "invalid stock frame or identity")
        identifiers = ("jobId", "runId", "programRevision", "toolRevision", "frameRevision", "motionWindowId")
        for field in identifiers:
            _identifier(meta.get(field))
        start, end = meta.get("tSimStartS"), meta.get("tSimEndS")
        if any(type(value) not in (int, float) or not 0 <= value <= 1e12 or not math.isfinite(value) for value in (start, end)) or end < start:
            raise RequestError(400, "invalid simulation time window")
        sequence = _uint(meta.get("sequence"))
        version = _uint(meta.get("stockVersionBefore"))
        digest = hashlib.sha256(body).digest()
        with self._lock:
            self._expire(monotonic())
            entry = self._entries.get(stock_id)
            if entry is None:
                raise RequestError(404, "native stock missing or retired")
            entry.touched = monotonic()
        if meta["runId"] != entry.run_id:
            raise RequestError(409, "run identity mismatch")
        if entry.last and meta["jobId"] == entry.last[0]["jobId"]:
            if meta == entry.last[0] and digest == entry.last[1]:
                if trace is not None:
                    trace["replayed"] = True
                    stages["requestValidation"] = _elapsed_ms(started)
                return entry.last[2:]
            raise RequestError(409, "job identity reused with different input")
        if sequence != entry.sequence + 1 or version != entry.stock.version:
            raise RequestError(409, "native stock version or sequence conflict")
        if stages is not None:
            stages["requestValidation"] = _elapsed_ms(started)
            started = perf_counter_ns()
        try:
            transaction = entry.stock.prepare(body, version)
        except (RuntimeError, MemoryError):
            self._retire(stock_id)
            raise
        if stages is not None:
            stages["pybindPrepare"] = _elapsed_ms(started)
            started = perf_counter_ns()
        try:
            # 删除事件到达后，待提交计算仍释放设备资源，旧实例不能返回可见结果。
            with self._lock:
                if self._entries.get(stock_id) is not entry:
                    raise RequestError(409, "native transaction cancelled")
                delta = entry.stock.commit(transaction, version)
            if stages is not None:
                stages["pybindCommitWithLock"] = _elapsed_ms(started)
                started = perf_counter_ns()
            response = {field: meta[field] for field in ("stockId", "runId", "jobId", "sequence", "stockVersionBefore")}
            response.update(version=str(delta.version), removed=str(delta.removed), remaining=str(entry.stock.remaining), backend=entry.backend)
            if stages is not None and hasattr(delta, "profiled_records"):
                records, trace["native"] = delta.profiled_records()
            else:
                records = delta.records
            if stages is not None:
                stages["receiptAndRecords"] = _elapsed_ms(started)
                started = perf_counter_ns()
            with self._lock:
                if self._entries.get(stock_id) is not entry:
                    raise RequestError(409, "native stock retired after commit")
                entry.sequence = sequence
                entry.touched = monotonic()
                entry.last = (meta, digest, response, records)
            if stages is not None:
                stages["receiptCache"] = _elapsed_ms(started)
            return response, records
        except Exception:
            entry.stock.discard(transaction)
            self._retire(stock_id)
            raise

    def handle(self, http, method):
        if not http.path.startswith(_PREFIX + "/"):
            return False
        trace = None
        try:
            if method == "GET" and http.path == _PREFIX + "/capabilities":
                self._json(http, 200, self.capabilities())
                return True
            match = _STOCK_PATH.fullmatch(http.path)
            if not match:
                raise RequestError(404, "unknown native endpoint")
            stock_id, action = match.groups()
            if method == "DELETE" and action is None:
                self._retire(stock_id)
                http.send_voxel_data(204, b"", "application/octet-stream")
                return True
            create = method == "PUT" and action is None
            if not create and (method != "POST" or action is None):
                raise RequestError(405, "invalid native method")
            if http.headers.get_content_type() != "application/octet-stream":
                raise RequestError(415, "native requests require binary content")
            enabled = self._trace_path is not None and (self._trace_all or http.headers.get("X-BO-HPC-Trace") == "1")
            requested = perf_counter_ns() if enabled else 0
            metadata = _metadata(http.headers.get("X-BO-Native"))
            length = int(http.headers.get("Content-Length", "0"))
            if not 0 < length <= (_MAX_SEED_BYTES if create else _MAX_POSE_BYTES):
                raise RequestError(413, "native request exceeds its byte limit")
            http.connection.settimeout(10)
            if enabled:
                decoded = perf_counter_ns()
            body = http.rfile.read(length)
            if len(body) != length:
                raise RequestError(400, "truncated native request")
            if not self._slot.acquire(blocking=False):
                raise RequestError(429, "native calculation slot is busy")
            try:
                if enabled:
                    begin = perf_counter_ns()
                    stages = {"httpMeta": (decoded - requested) / 1_000_000,
                              "httpReadAndAdmission": (begin - decoded) / 1_000_000}
                    trace = {"schemaVersion": 1, "kind": "seed" if create else "sweep",
                             "stockId": stock_id, "requestBytes": length, "stagesMs": stages}
                    for field in ("jobId", "runId", "sequence", "stockVersionBefore"):
                        if field in metadata:
                            trace[field] = metadata[field]
                if create:
                    result = self._create(stock_id, metadata, body, trace["stagesMs"] if trace is not None else None)
                else:
                    result, records = self._sweep(stock_id, metadata, body, trace)
            finally:
                self._slot.release()
            if trace is not None:
                if create:
                    payload = json.dumps(result, ensure_ascii=False).encode("utf-8")
                else:
                    payload = records
                stages["serviceToHeaders"] = _elapsed_ms(requested)
                trace.update(version=result["version"], backend=result["backend"], responseBytes=len(payload))
                timing = ", ".join(f"{k};dur={v:.6f}" for k, v in stages.items())
                send = perf_counter_ns()
                http.send_voxel_data(200, payload, "application/json; charset=utf-8" if create else "application/octet-stream",
                                     native=None if create else result, server_timing=timing)
                stages["httpWrite"] = _elapsed_ms(send)
                self._write_trace(trace)
            elif create:
                self._json(http, 200, result)
            else:
                http.send_voxel_data(200, records, "application/octet-stream", native=result)
        except RequestError as error:
            self._json(http, error.status, {"reason": str(error)}, retry_after=1 if error.status == 429 else None)
        except (ValueError, OverflowError) as error:
            self._json(http, 400, {"reason": str(error)})
        except (ConnectionError, TimeoutError):
            http.close_connection = True
        except (RuntimeError, MemoryError) as error:
            self._json(http, 503, {"reason": str(error)})
        return True

    @staticmethod
    def _json(http, status, value, **options):
        http.send_voxel_data(status, json.dumps(value, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", **options)
