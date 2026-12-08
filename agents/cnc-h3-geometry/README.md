# BO CNC Studio H3 专项 Agent 使用说明

将 `cnc-h3-geometry` 目录解压到 `D:\CNC1\agents\`。不覆盖原 `cnc-native-hpc` 和 `cnc-digital-twin`。原 H3 交接包保留在实际位置，交接文档自述路径与此前计划路径不同，启动时核实。所有开发、构建、测试在 D:\CNC1；本包不依赖客户端自动注册。

- AGENT.md：实施顺序、源码接入、GPU 调度、连续几何公式、材料表示选型及事务约束。
- BENCHMARK.md：基准矩阵、精度/性能合同、阶段门槛。
- RESEARCH.md：已核对的论文/官方文档和迁移边界。

## 直接交给 Codex 的启动指令

```text
以 D:\CNC1 为工作目录，完整读取 agents/cnc-h3-geometry/AGENT.md、BENCHMARK.md、RESEARCH.md，以及两份上位 Agent 和 H3 交接包 README、01–09；核对实际源码及原始实测记录。开始 H3 专项开发，首轮按 H3.0 → H3.1 → H3.2 → H3.3 推进，独立 CPU 数学实验可与性能剖析并行。

先重建相同输入的 H2 性能与精度基准，测量完整交互关键路径；实施 block-centric GPU 调度（等价模式保留逐位一致），然后在现有块位图上实现固定刀轴连续扫掠及真实五轴有界扫掠。先 CPU 独立参照，再 CUDA，严格报告空间/时间误差、确定和未决。不得用加密姿态采样冒充连续算法，不得以降低精度或关闭碰撞换取速度。保留 B0–B3、原 UI、机型、NC 和工作区。

完成实际代码、编译、运行、精度和性能验证，不止输出方案。前置门槛通过后再启动 H3.4 自适应混合几何、NanoVDB/Tri-Dexel/Sparse SDF 选型与 H3.5 时空材料和实际接线。OptiX运行集成归H4。持续更新 .codex/native-hpc/h3/ 下状态、决策、验收与原始数据，以及 verification.md。若遇权限/硬件/依赖限制，完成可独立验证部分，保留失败和未覆盖证据，不伪造达标。
```

本包根据用户提供的十份交接文件、先前 Agent 及公开研究编制；未访问实际 D:\CNC1 源码、原始 trace 或运行 GPU。各项性能目标属拟议，按 BENCHMARK.md 在实施前冻结合同。
