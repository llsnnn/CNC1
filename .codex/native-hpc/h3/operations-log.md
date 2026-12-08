# H3 本轮执行记录

2026-12-07（Asia/Shanghai）；Codex；根目录 `D:\CNC1`。H0–H2 原始构建和 H3.0 已验收数据保持原样。当前获证源码及夹具范围见 [SHA-256 清单](raw/h33-source-sha256.json)。

| 操作 | 命令或入口 | 结果 |
| --- | --- | --- |
| H3.1 按字裁剪 A/B | `check-block-scheduler.py <H3 CUDA 构建> raw/h31-word-prune.json` | 0；九组互等，性能改善不足 |
| H3.1 四字 CTA A/B | `check-block-scheduler.py <H3 CUDA 构建> raw/h31-warp-tile.json --warm 20` | 0；九组逐事务，T7 CLI 26.2% 墙钟降低 |
| H3.1 设备活动 | Nsight Systems `profile --trace=cuda,nvtx --sample=none --cpuctxsw=none --stats=false --cuda-memory-usage=true`；三路径各 32 笔 T7，`inspect-native-trace.py` 关联 | profile/export 均 0；关联从不可靠的跨时钟截窗改为 runtime correlationId |
| H3.1 CUB | `work/build-h31-cub-sort.cmd`；可执行文件参数 `<冻结完整 T7 目录> 20` | 0；672 次 CSR 比较；线性宿主分组更快 |
| H3.1 Edge | `h0-ui.py --h3 --run h31-p01-scatter --backends B3 interactive`；块组加 `--block-scheduler` 并在 interactive 后追加 `native-lifecycle native-failure` | 0；原碰撞和终态发布，AUTO 未测到加速 |
| H3.2 构建 | `build-native.cmd python-release --test` 和 `cuda-python-release --test` | 0；CTest 2/2、5/5 |
| H3.2 独立数学和库存 | `fixed-axis-oracle.py <bo_fixed_axis_cuda_test.exe> <独立原始目录>`；`check-fixed-stock.py <H3 CUDA 构建> raw/h32-fixed-stock-cuda.json --cuda --warm 5` | 0；2,953 例、420,480 槽中心、三块尺寸和严格回滚；九组旧包回归通过 |
| H3.3 构建 | 同上 CMake 预设，在 H3 隔离树增量构建 | 0；CTest 2/2、5/5 |
| H3.3 实际插补和库存 | `check-dmu75-stock.py raw/h33-dmu75-verified-final.json --module-dir <H3 CUDA 构建> --cuda`；`work/check-h33-stock-binding.py` | 初次运行 1（夹具把分数当秒）；改用实际时间窗后退出 0；分支、22 探针、预算回滚通过 |
| H3.3 圆弧整网格 | `check-dmu75-arc.py <H3 CUDA 构建> raw/h33-dmu75-arc.json --warm 5` | 0；四刀全窗、分片逐位；锥球 GPU 较慢 |
| 最终 JS 回归 | `node --test <tests/*.test.mjs 实际文件列表>` | 0；249 通过，5 跳过，无失败。 [原始 TAP](raw/h33-node-regression.log) |

复现 Python 调用使用 `E:\Python3\python.exe -B -X utf8`，在根目录运行。H3 脚本、构建和 raw 路径相对于 `.codex/native-hpc/h3/`；`h0-ui.py` 位于上一级。构建产物位于隔离 H3 树，GPU 对照未与其他专项 GPU 测量并行。详细方法、口径和限制见 [H3.1](block-scheduler.md)、[H3.2](fixed-axis-integration.md)、[H3.3](dmu75-continuous.md)。
