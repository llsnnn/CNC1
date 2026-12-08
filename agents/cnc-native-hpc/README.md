# BO CNC Studio 原生 HPC 升级专项 Agent：使用说明

本包为原 `cnc-digital-twin` 的专项下位 Agent，**不是替换原 Agent**。保留原 `AGENT.md`、六份 references、源码索引与项目规则，不需改动已有代码即可先部署此包。

## 放置位置

将本目录解压/复制到 `D:\CNC1\agents\cnc-native-hpc\`，形成：

```text
D:\CNC1\agents\
  cnc-digital-twin\     （原有包，保持不变）
    AGENT.md
    references\         （原六份 md）
  cnc-native-hpc\       （新增）
    AGENT.md
    BENCHMARK.md
    README.md
```

本包不重复分发原六份 md，以免未来双份文档漂移。原项目 `source-manifest.json` 未随本包提供，Agent 会在工作目录核实实际存在情况。本包不假定任何客户端自动注册功能。

## 首次交给 Codex 的指令（实际实施）

```text
以 D:\CNC1 为唯一开发、运行和验证工作目录。
先完整读取 D:\CNC1\agents\cnc-native-hpc\AGENT.md 和 BENCHMARK.md，
按其要求读取原 cnc-digital-twin Agent、六份引用及项目规则。
启动原生 HPC 内核升级专项，实际执行 H0、H1、H2：先建立现有 CPU/CUDA
端到端精度与性能基线，再完成 C++20/CMake/pybind11 CPU 对照内核，
在门槛通过且本机工具链可用时实施 CUDA C++ GPU 常驻材料、事务与真实 UI 接入。
保留既有 JS/CuPy 路径、全部机型、NC/HMI、Three.js/Qt、碰撞报警、用户数据和工作区恢复。
不得只输出方案或目录空壳，不得降低精度或关闭碰撞换取速度；逐阶段真实测试，
记录原始结果、阻塞与下一项可执行任务。后续 NanoVDB/OptiX/MFEM/PETSc/hypre
按专项阶段门槛引入；本轮不做实机连接与写入。
```

若只做单一阶段，替换上述阶段说明即可。后续会话使用“读取专项 Agent、BENCHMARK 和 `.codex/native-hpc/status.md`，从首个未验收门槛继续本轮指定工作”。

## 交付范围

- `AGENT.md`：专项主指令、技术栈、保护契约、架构、接口、H0–H6 实施与门槛。
- `BENCHMARK.md`：独立几何验证、对照组、真实性与性能验收模板。
- `README.md`：部署与调用指令。

本包编制依据为用户提供的 2026-12-07 原 Agent、README 与六份开发文档；所列新增接口和阶段为拟议设计。未获取 D:\CNC1 的完整源码、编译器和 GPU 环境，未执行项目代码、CUDA 测试或性能测试；需由 Codex 在实际工作目录执行并报告。上游依赖按当前环境核实后固定版本。
