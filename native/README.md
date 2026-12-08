# BO CNC Studio 原生材料内核

日期 2026-12-07（Asia/Shanghai）。执行者 Codex。

`bo_stock` 提供 C++20 稀疏体素材料计算。`native-cpu` 用作离散对照，`native-cuda` 在 CUDA 设备上维护毛坯和已去除材料。两种后端都由 `bo_replay` 独立回放，也可通过 `bo_native_hpc` 在 Python 中调用。回放和 Python 调用可脱离 Qt、Three.js 与 HTTP 运行。

## Windows 构建与验证

本机使用 Visual Studio 2022 x64 MSVC 19.44、CMake 3.31、Ninja 1.12、CPython 3.10 x64 和 CUDA Toolkit 12.6。以下预设命令要求 CMake 3.25 或更新版本。CUDA 预设的 `86` 对应本机 RTX 3070 Laptop GPU，移植到其他受支持的设备时按其计算能力指定 `CMAKE_CUDA_ARCHITECTURES`。CPU 预设只需 C++ 工具链，Python 预设另需目标解释器和 pybind11 2.13.6，CUDA 预设需要可用的 NVIDIA 驱动及 CUDA Toolkit。版本、设备和 ABI 的实测记录见 [环境记录](../.codex/native-hpc/environment.md)。

在 `cmd.exe` 中从项目根目录初始化 x64 开发环境。中文 MSVC 环境需在配置前切换到 UTF-8，确保 Ninja 能提取头文件依赖。

```bat
cd /d D:\CNC1
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
chcp 65001
set "PATH=D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja;%PATH%"
set "TEMP=D:\CNC1\.codex\native-hpc"
set "TMP=D:\CNC1\.codex\native-hpc"
set "PYTHONDONTWRITEBYTECODE=1"
cd native
cmake --preset cpu-release
cmake --build --preset cpu-release --parallel 2
ctest --preset cpu-release
```

各预设共用 `cmake --preset`、`cmake --build --preset`、`ctest --preset` 三步。CPU 预设执行 CPU 事务测试，CUDA 预设另执行真实设备事务测试。

| 预设 | 产物与用途 |
| --- | --- |
| `cpu-debug`、`cpu-release` | CPU 静态库、回放工具和事务测试 |
| `python-debug`、`python-release` | CPU 产物及 Python 扩展 |
| `cuda-release` | 支持 CPU 与 CUDA 的静态库、回放工具和事务测试 |
| `cuda-python-release` | CUDA 产物及支持两个后端的 Python 扩展 |

若项目的 pybind11 目录缺失，可从项目根目录将固定版本安装到预设使用的位置。在 `native` 内配置 Python 预设。Python Debug 指 C++ 构建类型，两种 Python 预设均使用桌面程序的 CPython 3.10 x64 ABI。

```bat
cd /d D:\CNC1
E:\Python3\python.exe -m pip install --no-cache-dir --target .codex\native-hpc\deps\pybind11 pybind11==2.13.6
cd native
cmake --preset python-release -DPython_EXECUTABLE=E:/Python3/python.exe
cmake --build --preset python-release --parallel 2
ctest --preset python-release
```

本机的 CUDA Toolkit 使用自定义安装路径。`cuda-release` 配置仅需下列命令中的 CUDA 编译器参数，`cuda-python-release` 同时需要 Python 参数。

```bat
cmake --preset cuda-python-release "-DCMAKE_CUDA_COMPILER=D:/NVIDIA GPU Computing Toolkit/bin/nvcc.exe" -DPython_EXECUTABLE=E:/Python3/python.exe
cmake --build --preset cuda-python-release --parallel 2
ctest --preset cuda-python-release
```

产物位于 `D:\CNC1\.codex\native-hpc\build\<preset>\`。回放程序为 `bo_replay.exe`，Python 扩展为 `bo_native_hpc.cp310-win_amd64.pyd`。

## 独立回放

回放命令格式为 `bo_replay [--cuda] <case-directory> [output.u32]`。工况目录包含初始占用 `base.u32`、按文件名排序的 `.pose` 批次和参考差量 `removed.u32`。CLI 逐块逐词核对差量，输出 JSON，包括删除体素、剩余体素、版本以及单独计量的初始化、计算提交和快照时间。指定可选输出路径时，该路径须尚不存在。缺少参考差量时可指定输出路径以保存实算差量，此时 `matchesReference` 为 `null`。

```bat
cd /d D:\CNC1
.codex\native-hpc\build\cpu-release\bo_replay.exe .codex\native-hpc\raw\baseline-initial\flat
.codex\native-hpc\build\cuda-release\bo_replay.exe --cuda .codex\native-hpc\raw\baseline-initial\t7-05
```

## Python 调用

从所选预设的产物目录导入 `bo_native_hpc`。`capabilities()` 返回构建和当前设备可用性，`read_pose_grid(packet)` 读取姿态包中的网格参数。`Stock(grid, initial, backend)` 接受初始占用字节串，以及 `native-cpu` 或 `native-cuda`。调用 `prepare(packet, expected_version)` 生成事务，再用 `commit(transaction, expected_version)` 获取版本、移除数、差量和脏块。`discard` 丢弃准备事务，`solid_at` 按版本查询占用，`snapshot` 和 `restore` 保存和恢复材料状态。以下命令在 Python 中执行事务、重试和快照断言。

```bat
cd /d D:\CNC1
E:\Python3\python.exe .codex\native-hpc\work\toolchain\binding-smoke.py .codex\native-hpc\build\python-release .codex\native-hpc\raw\baseline-initial\flat
```

桌面本地服务默认先尝试 `cuda-python-release`，随后尝试 `python-release`。需要锁定预设时，可用 `BO_CNC_NATIVE_MODULE_DIR` 指定扩展目录。后端能力和扩展加载由桌面程序进程的 Python ABI 决定。

## 在仿真界面选择后端

在 `D:\CNC1` 运行 `E:\Python3\python.exe desktop.py --voxel-backend native-cuda` 启动 Qt。也可选择 `native-cpu`，或加 `--browser` 后在浏览器打开服务打印的地址。已有本地服务地址可以加 `?voxelBackend=native-cuda` 或 `?voxelBackend=native-cpu`。省略选择参数即可使用原有后端设置。原生后端用于五轴稀疏体素加工，工作区继续使用兼容的材料断点格式。原生扩展缺失、设备不可用或事务失败时，界面从最后确认的材料状态用 JS CPU 继续。

[MSVC 命令行工具](https://learn.microsoft.com/cpp/build/building-on-the-command-line) · [NVIDIA CUDA Windows 安装指南](https://docs.nvidia.com/cuda/archive/12.6.2/cuda-installation-guide-microsoft-windows/index.html) · [CMake 文档](https://cmake.org/documentation/) · [pybind11 2.13.6](https://pypi.org/project/pybind11/2.13.6/)
