# H3.1 块主导离散 CUDA 实验

日期 2026-12-07（Asia/Shanghai）；Codex；在 `D:\CNC1` 编译与运行。

`bo_replay --cuda-block` 和 Python `Stock(..., "native-cuda-block")` 显式选择实验路径。H2 的 `--cuda`、ABI 和 HTTP v1 的既有选择不变。实验以密集候选槽的计数、前缀和、稳定填充构造 CSR，O(P+B)，保留旧 FP64 几何谓词。每个空间块拆成 16 个占用字一组的不重叠 tile，一个 warp 唯一写入一个 staged 字；只检查仍占用且未在同一批确定去除的 lane。GPU 当前占用只在 commit 更新，压缩、脏块、版本和快照走原事务。

CPU Release CTest 1/1、CUDA Release CTest 3/3。R0 九组真实 CUDA A/B 逐批比较删除记录、计数、脏块、剩余、版本和幂等回执，最终快照与冻结参考一致。交错 CLI，每后端 1 首＋5 热，`computeCommitMs` 不含初始化和最终快照。

| 工况 | B3 / ms | B3s / ms |
| --- | ---: | ---: |
| flat | 1.743 | 1.891 |
| ball | 1.674 | 1.829 |
| bull | 1.736 | 1.886 |
| taper-ball | 2.433 | 2.775 |
| rotating | 4.716 | 5.285 |
| nc-transforms | 2.910 | 6.518 |
| t7-05 | 43.552 | 66.706 |
| stl-cavity | 1.102 | 1.317 |
| t7-full-nc-step | 171.825 | 270.106 |

完整 T7 未达到不劣于当前对照的条件。保留 B3s 为实验入口，默认继续 B3；不把该结果当作性能晋级。 原始 JSON 含每批配对、块数、最短/最长姿态表、CSR 字节、tile 数和设备事件区间。[A/B 原始结果](raw/h31-scheduler.json) · [CUDA 构建与 CTest](raw/h31-build-cuda.log) · [CPU 构建与 CTest](raw/h31-build-cpu.log)

尚未测量 CUB 排序生成队列、设备端配对、各块全分布、长姿态表二级分割、硬件谓词计数与显存高水位。混合精度未启用，需先建立可信快筛误差界。H3.2 仍限独立 CPU 参照，H3.3 尚未开展。

## 复测：按字裁剪、退出和四字 CTA

首版（上节）为历史结果。第二次实验恢复 H2 的整数 z/packed-y 排除，块边长按 8/16/32 特化；占用 lane 首次命中退出，整字在收敛后仅投票一次。完整 T7 首＋5 热中位由同轮 171.102 降至 169.398 ms，但 `nc-transforms` 从 3.005 增至 4.202 ms。[中间测量](raw/h31-word-prune.json)

第三次把 16 字 CTA 改为四字 CTA（每 warp 仅一个字），避免不等长列表所占的时间串行累加到同一个 CTA。该版与同构建 A 路交错运行，1 首＋20 热，`computeCommitMs` 的区间不变，九组每一事务的记录、计数、脏块、剩余、版本、幂等回执和最终快照均一致。

| 工况 | H2 B3 / ms | H3.1 B3s / ms |
| --- | ---: | ---: |
| flat | 1.826 | 1.777 |
| ball | 1.730 | 1.717 |
| bull | 1.845 | 1.804 |
| taper-ball | 2.378 | 2.370 |
| rotating | 4.818 | 3.626 |
| nc-transforms | 2.956 | 2.608 |
| t7-05 | 57.340 | 40.649 |
| stl-cavity | 1.194 | 1.264 |
| t7-full-nc-step | 171.513 | 126.609 |

[全量交错样本](raw/h31-warp-tile.json) · [构建及 CUDA CTest 3/3](raw/h31-warp-tile-build.log)。完整 T7 降 26.2%，576 段降 29.1%，小 STL 增约 0.070 ms。低工作量未达普遍受益；不自动切换默认。

### Nsight Systems 和 CUB

同一完整 T7 32 批，NVTX 宿主区间按 CUDA runtime `correlationId` 关联设备核活动，不能用设备结束时间硬截宿主区间。旧散射 / 首版 B3s / 四字 B3s 的 prepare 核合计分别为 192.250 / 286.465 / 136.922 ms，CTA 合计 366,629 / 19,816 / 79,264；静态 ptxas 40 / 45 / 49 寄存器每线程。跟踪到的进程 device allocation 峰值 1,693,824 / 1,569,292 / 1,569,292 B，仅计在 CUDA 内存事件中可配对的分配/释放，不代表 CUDA context、驱动、分页或渲染总显存。无硬件计数器，不推断 occupancy、带宽或指令吞吐瓶颈。[散射事务](raw/h31-nsys-a-transactions.json) · [首版块事务](raw/h31-nsys-b-original-transactions.json) · [四字块事务](raw/h31-nsys-warp-tile-transactions.json)

用实际完整 T7 的 32 批 366,629 配对，对比 CUDA 12.6 随附 CUB 2.5.0 的稳定 radix sort 和宿主线性 CSR。21 轮 672 个逐批 CSR 比较全部相同；每轮 32 批设备就绪的 20 次热中位 2.814 / 3.854 ms（线性 / CUB）；H2D 合计 1,476,552 / 2,933,032 B，CUB 最大排序 scratch 4,607 B。诊断 D2H 不含于就绪计时。保留线性分组；结论限 CPU 生成配对，不外推设备端配对。复现：`work/build-h31-cub-sort.cmd`，从根目录执行 `work/h31-cub-sort.exe` 的实际路径，传入冻结完整 T7 目录和重复次数 20。[CUB 原始 CSV](raw/h31-cub-sort-t7.csv)

### 正常 AUTO 与故障回归

同一隔离 Edge 服务夹具，真实 P01 两路径各首＋5 热。块路径仅由试验服务实例替换原生构造选择，公开 HTTP v1、正常倍率、碰撞、几何、绘制完成条件不动。两路均删除 607,968 个体素、终态位图 SHA-256 一致并发布 312,416 三角形；墙钟热中位 10.134 / 10.167 s，不宣称 AUTO 加速。块路径的原生命周期和故障浏览器回归退出 0。[散射 AUTO](raw/h31-p01-scatter/commands.json) · [块 AUTO、生命周期及故障](raw/h31-p01-block/commands.json)

H3.1 以显式等价后端验收。保持 FP64，未引入未经包络证明的混合精度。长列表没有跨 CTA 二级归约，设备端配对未测；记录为后续候选，当前不影响默认。
