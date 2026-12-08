# H3.2 固定刀轴连续分类与驻留事务

2026-12-07（Asia/Shanghai），Codex。开发与验证目录 `D:\CNC1`。

## 实现

- `bo::Stock::prepare_fixed` 和 pybind11 的 `Stock.prepare_fixed` 接收固定轴运动、名义刀具、预算、预期材料版本；不改变 `.pose`、HTTP v1 或默认后端。窗口由 `tip0 + t*travel` 在原始参数域限制而来。单位 mm；只对体素中心分类。
- 四刀型 CPU 和 CUDA 共用 `native/src/fixed_axis_math.hpp` 的 FP64 外扩区间、轴向裁剪和可证明的二次式／圆角细分。运动点只用于提供有界见证，未用姿态采样排除。见 [数值合同](fixed-axis-contract.md)。
- GPU 先用刀尖线段、最大截面半径和有效刃长构造保守外包盒，从驻留目录选择候选。每 lane 检查一个已占用中心，warp 合并位图，单写 `staged`；任何未决位均让 prepare 拒绝且不发令牌。成功沿用原压缩、差量、脏块、版本、提交和恢复；GPU `current` 仅在显式 commit 刷新。C++/Python 无界面可调用。

## 实际证据

1. [CPU Release CTest 2/2](raw/h32-stock-python-release-build.log)、[CUDA Release 5/5](raw/h32-stock-cuda-python-release-build.log)。RTX 3070 Laptop SM86 实跑，无 CPU 降级。历史 Release CPU／当前 CPU／CUDA 的 2,953 行结果字节一致（含见证参数、未决区间、细分工作量）。19 例未决、错误确定分类 0；四刀型 12 组 420,480 个直槽中心均与独立参照一致。 [CUDA oracle](raw/h32-oracle-cuda/fixed-axis-oracle.json) · [逐字节指纹](raw/h32-oracle-parity.log)
2. [驻留材料验证](raw/h32-fixed-stock-cuda.json)：四刀型 × 块边长 8/16/32 × CPU/两种 GPU 后端。每份初始 11,858 占位中心；以独立有理截面为参照，平底／球头／圆角／锥球分别去除 756／733／1,176／1,519，逐位匹配。原参数分片并集、快照恢复、无变化事务、旧版本拒绝、未决拒绝且原回执可重读、取消和重试均通过。
3. H3.2 集成后 [九组 H2/B3s 离散事务回归](raw/h32-legacy-regression.json) 再次逐位匹配。此轮只作回归，1 热样本不与 H3.1 性能结论混用。

## 性能范围

同一合成窗口、side=16、同参照输出，Python 调用 prepare + commit 墙钟；初始库存构造与最终快照在计时外。每路径 1 首＋5 热，单位 ms；CPU 直接遍历占用、GPU 还作保守候选裁剪，因此是端到端原生路径对比，不是单核吞吐。

| 刀型 | CPU | CUDA | CUDA-block 选择下的同连续核 |
| --- | ---: | ---: | ---: |
| 平底 | 9.354 | 0.348 | 0.350 |
| 球头 | 11.023 | 0.361 | 0.357 |
| 圆角 | 9.999 | 0.879 | 0.879 |
| 锥球 | 12.453 | 0.456 | 0.479 |

双 CUDA 选择共享连续准备核，不比较 H3.1 离散调度。ptxas 显示当时 `prepare_fixed_masks` 用 145 寄存器/线程、1,856 字节栈、无 spill；不能外推大毛坯吞吐或长历史预算。未测试生产 AUTO 连续接入，也未声明全体素、全表面尺寸、微米误差或连续碰撞。
