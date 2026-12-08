"""使用 CuPy 在本机 NVIDIA 显卡上计算体素切削掩码。"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import struct
import threading


HEADER = struct.Struct("<4I4d")
SAMPLE_VALUES = 20
MAX_SAMPLES = 16_384
MAX_REQUEST_BYTES = HEADER.size + 8 * SAMPLE_VALUES * MAX_SAMPLES
MAX_CANDIDATE_VOXELS = 128_000_000
MAX_MASK_WORDS = 8_000_000
_GPU_LOCK = threading.Lock()
_BACKEND_LOCK = threading.Lock()


class CudaBusyError(RuntimeError):
    """当前设备正在处理另一批，不在服务端积压切削请求。"""


@lru_cache(maxsize=1)
def _backend():
    import cupy as cp
    import numpy as np

    devices = [(i, cp.cuda.runtime.getDeviceProperties(i)) for i in range(cp.cuda.runtime.getDeviceCount())]
    if not devices:
        raise RuntimeError("未找到可计算的 NVIDIA CUDA 显卡")
    index, properties = max(devices, key=lambda pair: (pair[1]["multiProcessorCount"], pair[1]["totalGlobalMem"]))
    name = properties["name"].decode("utf-8", errors="replace")
    source = Path(__file__).with_name("voxel_sweep.cu").read_text(encoding="utf-8")
    with cp.cuda.Device(index):
        kernel = cp.RawKernel(source, "cut_voxel_masks", options=("--fmad=false",))
        kernel.compile()
        if int(cp.arange(16, dtype=cp.int32).sum().get()) != 120:
            raise RuntimeError("CUDA 基本计算校验失败")
    return cp, np, index, name, kernel


def cuda_status() -> dict:
    """探测设备、编译核函数并执行实际运算。"""
    with _BACKEND_LOCK:
        try:
            cp, _, index, name, _ = _backend()
        except Exception as error:
            return {"available": False, "reason": str(error)}
        return {"available": True, "device": name, "deviceIndex": index, "cupyVersion": cp.__version__}


def cuda_cut(body: bytes) -> bytes:
    """计算一批采样姿态扫过的体素，返回非空分块的二进制位掩码。"""
    sample_bytes = 8 * SAMPLE_VALUES
    if not HEADER.size <= len(body) <= MAX_REQUEST_BYTES or (len(body) - HEADER.size) % sample_bytes:
        raise ValueError("体素 GPU 请求长度异常")
    nx, ny, nz, size, ox, oy, oz, step = HEADER.unpack_from(body)
    if not all(0 < axis <= 8192 for axis in (nx, ny, nz)) or size not in (8, 16, 32) or not 0 < step <= 4:
        raise ValueError("体素 GPU 毛坯参数异常")
    if len(body) == HEADER.size:
        return b""

    # 浏览器取消等待后，已经启动的 CUDA 工作仍会完成。只允许一批进入设备，
    # 避免快速复位或拖动时间轴时，旧请求排在新路径之前。
    if not _GPU_LOCK.acquire(blocking=False):
        raise CudaBusyError("CUDA 计算槽正忙")
    try:
        try:
            with _BACKEND_LOCK:
                cp, np, index, _, kernel = _backend()
        except Exception as error:
            raise RuntimeError(f"CUDA 初始化失败：{error}") from error

        samples = np.frombuffer(body, dtype="<f8", offset=HEADER.size).reshape(-1, SAMPLE_VALUES)
        origins = np.asarray([ox, oy, oz], dtype=np.float64)
        if not np.isfinite(samples).all() or not np.isfinite(origins).all():
            raise ValueError("体素 GPU 请求包含非有限坐标")
        tips = samples[:, :3]
        ends = tips + samples[:, 3:6] * samples[:, 12:13]
        radii = samples[:, 7:8]
        dimensions = np.asarray([nx, ny, nz], dtype=np.int64)
        lower = (np.minimum(tips, ends) - radii - origins) / step
        upper = (np.maximum(tips, ends) + radii - origins) / step
        active = ((upper >= 0) & (lower <= dimensions)).all(axis=1)
        if not active.any():
            return b""
        lower = np.floor(np.clip(lower[active], 0, dimensions - 1)).astype(np.int32)
        upper = np.ceil(np.clip(upper[active], 0, dimensions - 1)).astype(np.int32)
        counts = np.prod(upper - lower + 1, axis=1, dtype=np.int64)
        if int(counts.sum()) > MAX_CANDIDATE_VOXELS:
            raise ValueError("单批扫描的体素超出 GPU 工作量上限，请缩小批次")
        bounds = np.ascontiguousarray(np.concatenate((lower, upper), axis=1))
        candidates = np.ascontiguousarray(samples[active])
        first = lower.min(axis=0) // size
        last = upper.max(axis=0) // size
        chunks_x, chunks_y, chunks_z = (last - first + 1).tolist()
        words = size ** 3 // 32
        chunks = chunks_x * chunks_y * chunks_z
        if chunks * words > MAX_MASK_WORDS:
            raise ValueError("单批扫描的体素超出 GPU 缓冲区上限，请缩小批次")

        threads = 128
        aligned_widths = (upper[:, 0] // 32 - lower[:, 0] // 32 + 1) * 32
        aligned_counts = aligned_widths * np.prod(upper[:, 1:] - lower[:, 1:] + 1, axis=1, dtype=np.int64)
        blocks_per_sample = min(128, (int(aligned_counts.max()) + threads - 1) // threads)
        try:
            with cp.cuda.Device(index):
                masks = cp.zeros((chunks, words), dtype=cp.uint32)
                kernel(
                    (len(bounds), blocks_per_sample), (threads,),
                    (cp.asarray(candidates), cp.asarray(bounds), np.float64(ox), np.float64(oy), np.float64(oz),
                     np.float64(step), np.int32(size), *map(np.int32, first), np.int32(chunks_x),
                     np.int32(chunks_y), masks),
                )
                masks = masks.get()
        except Exception as error:
            raise RuntimeError(f"CUDA 体素计算失败：{error}") from error
    finally:
        _GPU_LOCK.release()

    rows = np.flatnonzero(masks.any(axis=1))
    result = np.empty((len(rows), words + 3), dtype="<u4")
    result[:, 0] = rows % chunks_x + first[0]
    result[:, 1] = rows // chunks_x % chunks_y + first[1]
    result[:, 2] = rows // (chunks_x * chunks_y) + first[2]
    result[:, 3:] = masks[rows]
    return result.tobytes()
