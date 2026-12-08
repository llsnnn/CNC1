# 原生 HPC 首轮验收合同

日期：2026-12-07（Asia/Shanghai）；执行者：Codex；工作目录仅 `D:\CNC1`。

- H0：冻结源码、解析直槽、四刀型姿态及一个现有完整 NC 工况；区分真实 B0/B1、环境跳过和模拟故障。旧测试、隔离 Qt/browser、CUDA/CPU 工具探针、至少一次 Nsight 实际剖析；各参考的业务断言和原始命令结果留存。冷、热、计算、显示分别报告，热计时目标五次，不在剖析时取正式计时。缺少任何维度需明确标记，不默认扩大阶段范围。
- H1：H0 有可复算基线后执行。C++20 CPU-only CMake/CTest Debug 与 Release，固定 pybind11/Python ABI；冻结离散样本上 JS 与 C++ 初始/最终逐块位图、删除量一致（零可接受差位）；真实 NC 既有运动姿态同时走两端；覆盖查询、生命周期、快照/恢复及拒绝坏输入。独立直槽/OCCT 预算沿用现有测试，不改已有评分器。
- H2：H1 验收通过后执行。单卡 FP64、禁 FMA，GPU 常驻占用是唯一计算真值；逐块匹配 B2，增量、并行计数及事务版本可验证。缺设备/编译或前置失败不伪造证据；保留实验选择和 JS/CuPy 路径。要求真实前端版本镜像、碰撞、发布与恢复证据才可声明完整接入。
- 禁止降低精度、裁剪轨迹/计算量、关闭碰撞、变更已有回归断言以制造通过；禁止接触真实 CNC、写用户 profile、重置用户源码或系统级安装。只在项目内放构建、缓存及记录。
- 原始验证入口：`node --test --test-concurrency=1` 加现有 `*.test.mjs` 完整清单；`tests/material_precision_ocp.py`、`tests/voxel-cuda.test.mjs`、`tests/voxel_cuda_qt.py`、`tests/voxel-realtime.cjs`、`tests/voxel-lifecycle.cjs`；后续追加 CMake preset/CTest 与跨语言测试命令。精度档位、哈希及报告以实际生成的冻结清单为准。
