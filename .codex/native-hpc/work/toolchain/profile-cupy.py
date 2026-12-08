"""运行未修改的旧 CuPy 工作流，便于 Nsight 采集。"""

from hashlib import sha256
import json
from pathlib import Path
import sys
from time import perf_counter_ns

import cupy as cp
import voxel_gpu


def main():
    payload = Path(__file__).with_name("t7-mask-input.bin").read_bytes()
    status = voxel_gpu.cuda_status()
    if not status["available"]:
        raise RuntimeError(status)
    results = []
    with cp.cuda.Device(status["deviceIndex"]):
        for index in range(6):
            cp.cuda.nvtx.RangePush("old CuPy T7 batch")
            try:
                started = perf_counter_ns()
                result = voxel_gpu.cuda_cut(payload)
                elapsed = (perf_counter_ns() - started) / 1e6
            finally:
                cp.cuda.nvtx.RangePop()
            if not result:
                raise AssertionError("预期 T7 批次返回非空覆盖掩码")
            results.append({
                "run": index,
                "batchHostMs": elapsed,
                "responseBytes": len(result),
                "responseSha256": sha256(result).hexdigest(),
            })
    if len({x["responseSha256"] for x in results}) != 1:
        raise AssertionError("重复运行 CUDA 覆盖位图不一致")
    print(json.dumps({"device": status, "probe": "T7 first 96 segments", "runs": results}, indent=2))


if __name__ == "__main__":
    main()
