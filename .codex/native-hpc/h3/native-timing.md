# H3.0 原生事务测量与 GPU 剖析

日期 2026-12-07；执行者 Codex；运行目录 `D:\CNC1`。本记录覆盖 CUDA 和 CPU 原生计时、真实绑定快测与短 T7 剖析，同口径比较由单独的 H3.0 性能报告给出。

## 开关与口径

- C++ `Stock(grid, initial, backend, timings)`、Python `Stock(grid, initial, backend, timings=True)` 与 `bo_replay [--cuda] --timings <case-directory>` 选择诊断。常规路径为关闭；未启用时无计时数据对象、无 CUDA 计时事件、无 NVTX 推送，原有完成/同步事件仍保留。取样和结果不改变姿态解包、浮点谓词、候选配对、去料与版本语义，当前仍是 H2 pose–block scatter，从未建立 CSR。
- `Delta.timing` 返回诊断或 `None`；`Delta.profiled_records()` 返回 `(bytes, timing)` 并额外计 `recordPackHostMs`（小端记录和 Python bytes 创建）。成功提交时关联 `transactionId`；重复提交只读原已确认时间数据。CLI `transactionTimings[]` 使用从 0 开始的 `batchIndex`、提交后的 `stockVersion`，JSON 输出在材料计时和快照结束后。
- `prepareHostMs` 对应 C++ 准备入口（计时载体分配之后）至准备差量完成，包含锁等待、两段合计的 `decodeHostMs`、CPU 配对或计算、分配、交换、压缩、构包、脏块。CPU 单独报告 `cpuCalculateHostMs` 和 CPU 遍历打包 `sortPackHostMs`；CUDA 后者是宿主排序、恢复块坐标并构建词流。CUDA 已解码姿态、实际 pose–block 配对、唯一块数，以及上传/回传字节数分别留存；CPU 未执行这些 CUDA 步骤，对应字段为 0。
- `hostToDeviceSubmitHostMs` 和 `deviceToHostSubmitHostMs` 是 pageable 内存版本 `cudaMemcpyAsync` 调用的宿主区间，可包含驱动在调用中的等待，并非设备拷贝时间。`syncHostMs` 为原同步事件的记录和等待，在准备、压缩读回和提交之间累计。`commitHostMs` 从进入提交到确认设备、更新版本和数量。它们和阶段内其它宿主字段不能直接相加当端到端。
- CUDA 同流上用独立启用 timing 的 event 分开 `h2dDeviceMs`、`clearDeviceMs`、`prepareDeviceMs`、`compactDeviceMs`、`d2hDeviceMs`、`applyDeviceMs`。D2H 包括计数、压缩行两段。事件间区间可含流空档和宿主发起下一操作的间隔，纯核函数/拷贝时间看 Nsight Systems CUPTI activity，不能用事件间区间当总线活动时间。零配对/零去除不会人为执行核函数。
- NVTX3 使用 CUDA 12.6 自带头文件，仅诊断模式围住 CUDA `prepare/commit`，附 `transactionId` 的 uint64 payload。机器内不同进程的绝对时标不直接相减。HTTP 分配的 job/run/sequence 与原生 `transactionId` 在服务诊断数据中接合。

## 构建和实测入口

复用 H2 已验证 MSVC 19.44.35217、CUDA 12.6.77、Ninja/CMake、CPython 3.10.11 x64 和 pybind11 2.13.6，H3 目录单独以 `-B` 覆盖预设路径。H2 产物目录未用于本轮构建。CUDA 保持 `sm_86`、`--fmad=false`、宿主 `/fp:strict`，仅开启 ptxas 静态资源详情；Windows 工具链与两种信息来源参见既有 [H2 环境报告](../environment.md)。

```bat
cd /d D:\CNC1
.codex\native-hpc\h3\build-native.cmd cuda-python-release --test
.codex\native-hpc\h3\build-native.cmd python-release --test
E:\Python3\python.exe -B -X utf8 .codex\native-hpc\h3\check-native-timing.py .codex\native-hpc\h3\build\cuda-python-release .codex\native-hpc\raw\baseline-initial\flat native-cuda
E:\Python3\python.exe -B -X utf8 .codex\native-hpc\h3\check-native-timing.py .codex\native-hpc\h3\build\python-release .codex\native-hpc\raw\baseline-initial\flat native-cpu
```

[CUDA 构建](raw/build-cuda-python-release.log) CTest 2/2，[CPU 构建](raw/build-python-release.log) 1/1，退出 0。RTX 3070 Laptop 和 CPU 的 [计时开关绑定验证](raw/smoke-binding-cuda.log) / [CPU 日志](raw/smoke-binding-cpu.log) 均保持 10,176 个删除位、81,984 个剩余，位图 SHA256 `f5d6f9b6b375c2fac819d9e38117bc82d2dbfdbfdc6bc49e7f8e797c2ef65640`。断言覆盖空诊断、事件时间和传输的正值、重复提交保留原诊断、重复切削零删除及快照。单样本日志只用于检验字段，不代表开关的稳态开销。

## Nsight 与 ptxas

- Nsight Systems 2024.5.1 用 `profile --trace=cuda,nvtx --sample=none --cpuctxsw=none --stats=false --cuda-memory-usage=true` 捕获 H3 的 `bo_replay --cuda --timings` 对原 T7 576 段六批的实际工作。在 `raw/nsight-h3-t7.nsys-rep`、`raw/nsight-h3-t7.sqlite` 和 [导出表](raw/nsight-h3-t7-stats.log) 中，CUPTI 记录 prepare 六次合计 50.176125 ms、中位 8.164701 ms；compact 合计 14.749 µs，apply 合计 11.744 µs。NVTX prepare 六段合计 54.830425 ms、commit 六段合计 0.380023 ms，该跨度不是 GPU 核函数。离线运行 `E:\Python3\python.exe -B -X utf8 .codex/native-hpc/h3/inspect-native-trace.py .codex/native-hpc/h3/raw/nsight-h3-t7.sqlite`，断言 ID 1–6 的每一笔事务都对应 prepare/compact/apply 三核且无未配对项。[NVTX + CUPTI 逐事务输出](raw/nsight-h3-t7-transactions.json)。
- ptxas `sm_86` 对 prepare/compact/apply 报告 40/28/18 个寄存器每线程，无 spill；compact 静态共享内存 28 B。[编译输出](raw/build-cuda-python-release.log#L49)。这只说明静态资源，不能推出实际占用率、算术吞吐、带宽、FP64 或原子竞争瓶颈。
- Nsight Compute 2024.3.2 `--launch-count 1 --kernel-name regex:prepare_masks --section SpeedOfLight --section LaunchStats --section Occupancy` 对 CUDA CLI 平底刀真实执行。工具接到进程，但驱动报 `ERR_NVGPUCTRPERM`，退出 1。应用实际输出 `matchesReference:true`；没有硬件计数器报告。未更改全局权限、驱动或系统设置。[原始诊断](raw/nsight-h3-compute-permission.log)。

尚需在不运行剖析器的等价样本中单独量化开关开销和 CPU/HTTP/UI 的区间，不把本页单次剖析当正式加速。H3.1 调度尚未启用。
