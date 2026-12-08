# 本机工具链与 CUDA 剖析

日期 2026-12-07（Asia/Shanghai）。执行者 Codex。工作根目录 `D:\CNC1`。

- Windows 11 家庭中文版 10.0.26100，Ryzen 9 5900HS 8 核 / 16 线程，物理 RAM 33,722,486,784 字节。单卡 NVIDIA GeForce RTX 3070 Laptop GPU，8,192 MiB，计算能力 8.6，驱动 610.88，CUDA 驱动 API 13030。环境快照 49 ℃、核心 1290 MHz、显存 6001 MHz。这些是查询瞬间时钟。
- VS Community 2022 17.14.15 位于 `D:\VisualStudio`，本轮经 `VC\Auxiliary\Build\vcvarsall.bat x64` 进入 MSVC 19.44.35217（工具集 14.44.35207）。CMake/CTest 3.31.6-msvc6 与 Ninja 1.12.1 位于随 VS 安装的 CMake 扩展目录。
- 物理 CUDA Toolkit 位于 `D:\NVIDIA GPU Computing Toolkit`，SDK 12.6.2，nvcc 12.6.77。编译探针以 C++20、`sm_86`、`--fmad=false` 在真实设备上求 FP64 乘积 3.0，返回 0，静态链接 runtime 12060。CPU 用 `/std:c++20 /fp:strict` 验证 `std::span`、`std::popcount` 和 11 位预期计数。旧 CuPy 13.4.1 内置 runtime 12080，已编译核函数并在同卡进行实际运算。完整环境和编译输出见 `raw/toolchain-inventory.log`、`raw/toolchain-compile-probe.log`。
- Node v22.19.0。桌面 Python `E:\Python3\python.exe` 为 CPython 3.10.11 x64，`.cp310-win_amd64.pyd`，有 `python310.lib`，该解释器未提供 `python310_d.lib`。PySide6 / Qt 6.11.2，NumPy 2.1.3。CPU Debug 扩展面向同一发布版 CPython ABI，在真实解释器导入并执行；Debug 指 C++ 内核构建模式。
- H0 使用项目已有 `tools/cad_converter/vendor` 中的 `cadquery-ocp 7.9.3.1.1`，`OCP.__version__=7.9.3.1` 已实测。下载过一个同版冗余 wheel，确认 vendor 已可用后移除该 wheel，未安装。日志 `raw/toolchain-ocp-download.log`。
- H1 下载并在 `.codex/native-hpc/deps/pybind11` 解包 pybind11 2.13.6 BSD-3-Clause 官方通用 wheel。SHA256 `237c41e29157b962835d356b370ededd57594a26d5894a795960f0047cb5caf5`。CMake 在项目内通过固定路径解析包配置，Python 全局包目录未改动。原始下载、安装日志 `raw/toolchain-pybind11-*.log`。上游 [PyPI](https://pypi.org/project/pybind11/2.13.6/)。
- 只有 MSVC 2052 语言资源可用。控制台页码 936 时，CMake 生成的 Ninja `msvc_deps_prefix` 为乱码，实测 `ninja -t deps` 对 `stock.cpp` 显示 0 条。验证驱动在 `vcvarsall` 后执行 `chcp 65001`，重新配置后 Release 记录 110 条头文件依赖，包含 `native/include/bo/stock.hpp`。保留初始失败和最终构建日志。

旧后端剖析使用 AP238 叶轮 `id113080` 首个 96 段，0.5 mm，块边长 16，36,270,413 估算候选，497 采样姿态、360 个入设备姿态，同正式冻结 T7 第一批请求完全相同（SHA256 `a0d6a2a659b1f33b9776fdc0f889de1bcabbc35fca63d1b1e29006965f556572`）。`work/toolchain/profile-input.mjs` 调用现有 JS 编码器，`work/toolchain/profile-cupy.py` 调用旧 `voxel_gpu.cuda_cut` 六次；CUDA 初始化在被标记范围之前。六次输出 34,060 字节，SHA256 `997c2256bff0926163642f143369cf0333791e301fcd932306892be775ada023`，在 Nsight Compute 拦截后的实际运行中经脚本断言一致。

Nsight Systems 2024.5.1 使用 `profile --trace=cuda,nvtx --sample=none --cpuctxsw=none --stats=false --cuda-memory-usage=true`，生成 `raw/nsight-old-cupy.nsys-rep` 与 `raw/nsight-old-cupy.sqlite`。真硬件上六次 `cut_voxel_masks`，网格 360 × 128、每块 128 线程、38 寄存器/线程，内核中位 39.373 ms，主机 NVTX 范围中位 42.085 ms。首次切削内核 241.840 ms，稳态最快 38.540 ms。每批实际 H2D 66,240 B、D2H 107,520 B，六次切削平均约 0.025 ms H2D 和 0.026 ms D2H（设备实际复制时间）。主机 `cudaMemcpyAsync` 聚合 465.824 ms 包括同步等待前序内核，不能用来代表总线传输。详细数据见 `raw/nsight-systems-stats.log` 和 `raw/nsight-systems-t7-ranges.json`，单批 trace 不含 HTTP、JS 提交、碰撞或网格。剖析数不计入正式墙钟对比。

Nsight Compute 2024.3.2 对同核请求 SpeedOfLight、LaunchStats 和 Occupancy，目标已连上，但 GPU 硬件计数权限被驱动拒绝，`ERR_NVGPUCTRPERM`，退出 1，未生成硬件计数报告。保留 `raw/nsight-compute-profile.log`，GPU 实际内核与传输证据来自 Nsight Systems。未改驱动或系统计数器权限。

H2 的 CUDA CLI 回放冻结的 T7 全部六批，Nsight Systems 2024.5.1 记录 `prepare_masks` 合计 49.952 ms、中位 8.104 ms，另有 `compact_masks` 6 次合计 15.105 μs、`apply_masks` 6 次合计 11.968 μs。首批 `prepare_masks` 为 6.542 ms，启动 8,559 个线程块，每块 128 线程，提交差量前设备回传 16 字节计数和 12,384 字节压缩记录。全程 20 次 H2D 共 2.175 MB，13 次 D2H 共 1.170 MB，包含材料初始化和最终快照。主机 `cudaMemcpyAsync` 聚合 52.998 ms，设备 H2D 与 D2H 分别为 0.354 ms 和 0.193 ms。旧核样本重复首批，原生样本使用完整六批。用两份 trace 各自查找耗时环节，正式速度结论采用同工况墙钟数据。保留 `raw/nsight-native-cuda-t7.nsys-rep`、`raw/nsight-native-cuda-t7.sqlite`、`raw/nsight-native-cuda-profile.log` 和 `raw/nsight-native-cuda-stats.log`，报告写入时间为本机 17:29:59。

H2 构建 `cuda-release` 与 `cuda-python-release` 各通过 CTest 2/2。`cuda-python-release` 在 `E:\Python3\python.exe` 上执行 CUDA 平底刀回放，真实设备删除 10,176、剩余 81,984，冻结差量 SHA256 为 `f5d6f9b6b375c2fac819d9e38117bc82d2dbfdbfdc6bc49e7f8e797c2ef65640`。同一用例还断言了事务重试、查询、恢复和丢弃。H2 后四个 CPU/Python Debug 与 Release 预设各重新构建并通过 CTest 1/1。随后再次运行 CPU Release CLI 与两个 Python CPU 预设，CLI 报告 56 个脏块且差量吻合，Python 均断言冻结哈希及事务行为。原始输出位于 `raw/toolchain-*-h2-parity.log`、`raw/toolchain-cuda*-utf8.log`、`raw/toolchain-cuda-python-release-smoke.log` 和 `raw/toolchain-readme-cpu-smoke.log`。复现命令见 [原生内核说明](../../native/README.md)。
