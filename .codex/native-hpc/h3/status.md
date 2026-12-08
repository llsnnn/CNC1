# H3 现场状态

2026-12-07（Asia/Shanghai），Codex。工作根目录 `D:\CNC1`。H0–H2 留档和原构建目录保留；交接原件位于 `D:\CNC1.codex\hpc-h3-handover`。

| 阶段 | 状态 | 当前证据与下一项 |
| --- | --- | --- |
| H3.0 | 基线与归因验收完成 | 九组冻结材料、四后端正常 AUTO、Qt、接口、拆批和离线发布消融已实测。Nsight Compute 权限缺测。 |
| H3.1 | 显式等价后端已验收 | 九组逐位、真实 P01、生命周期与故障均通过。完整 T7 171.513 / 126.609 ms；P01 无可证明加速，保留默认 B3。 [实验记录](block-scheduler.md) |
| H3.2 | 固定轴中心分类和严格驻留事务已验收 | 四刀型 CPU/CUDA 独立参照逐字节一致；19 个未决保留。三种块尺寸的原生版本事务通过。 [验证与计时](fixed-axis-integration.md) |
| H3.3 | 两条 A/C 线性分支已编译、运行、子集验收；整阶段未验收 | 三后端 22 个独立探针、四刀解析半圆位图、T7 第 47 行短窗、分片/回滚均已验证。向量插补、全步材料回放和设备分层队列仍未完成。 [实现和实测](dmu75-continuous.md) |
| H3.4 / H3.5 | 未开始 | 前置门槛通过后再启动表示和时空材料选型。 |

[验收和原始证据](acceptance.md) · [技术决策](decisions.md) · [专项合同](../../../agents/cnc-h3-geometry/BENCHMARK.md)

[本轮复现命令与执行结果](operations-log.md) · [源码和产物 SHA-256](raw/h33-source-sha256.json)
