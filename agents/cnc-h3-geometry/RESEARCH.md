# H3 研究依据与迁移清单

以下为 2026-12-07 检索核对的论文项目页、摘要和官方技术文档，非全部论文的逐页复现。实施前阅读全文、核对公式假设/代码/许可/版本；引用论文加速比只限原测试，不能直接外推 BO CNC Studio。凡使用外部代码，固定版本、记录许可与修改，不能假定论文作者已发布可用 Windows/CUDA12.6 实现。

| 来源 | 研究内容 | 本项目迁移/限制 |
|---|---|---|
| Machchhar, Plakhotnik & Elber, *Precise algebraic-based swept volumes for arbitrary free-form shaped tools towards multi-axis CNC machining verification*, Computer-Aided Design 90 (2017), https://research.utwente.nl/en/publications/precise-algebraic-based-swept-volumes-for-arbitrary-free-form-sha/ | 以代数约束建立扫掠包络及 dexel 表示 | H3.2/3.3/3.4：包络、端盖与自由形状刀具；不能假定任意扫掠有闭式实体 |
| *An efficient analytical model for the swept volume generation of a flat-end mill in 5-axis CNC milling*, https://www.sciencedirect.com/science/article/pii/S0167839623000730 | 五轴平底刀扫掠解析模型 | 核对其运动假设与 DMU 插补是否匹配；独立参考候选 |
| Chen et al., *A Time-Dependent Inclusion-Based Method for Continuous Collision Detection between Parametric Surfaces*, ACM TOG/SIGGRAPH Asia 2024, https://xw-c.github.io/publication/siga24/ | 时间相关包含函数与运动参数曲面 CCD | H3.3 区间剪枝/H4 CCD；不是直接可用的实体布尔核 |
| *Floating-Point Robustness in Parametric Surface Continuous Collision Detection: From Algorithm to Benchmarking*, ACM TOG/SIGGRAPH 2026, https://xw-c.github.io/publication/sig26/ | 区分系数与算术误差的鲁棒参数曲面 CCD | H3.3 混合精度和边界不确定的误差合同；验证项目实际谓词后才声称保证 |
| Schnös et al., *GPU accelerated voxel-based machining simulation*, IJAMT 2021, https://doi.org/10.1007/s00170-021-07001-w | GPU 体素数据结构、材料去除与基准 | H3.1/H3.4 数据布局及基准设计 |
| *An efficient online geometric simulation algorithm for real-time CNC machining process based on look-ahead method*, Journal of Manufacturing Systems 2025, https://doi.org/10.1016/j.jmsy.2025.02.013 | 前瞻、局部体素更新与 Tri-Dexel | H3.0/H3.4：用未来轨迹预备数据而非越过停机事件提交 |
| Sifakis et al., *Dynamic GPU Sparse Grids and Voxel-sequential Processing in NanoVDB*, 2026, https://research.nvidia.com/labs/prl/publication/sifakis2026dynamic/ ; https://arxiv.org/abs/2611.08665 | GPU 动态拓扑和体素连续访问 | H3.4 动态拓扑、活动块连续任务；需真实版本/API/构建及应用基准，论文不是已接入库 |
| NanoVDB FAQ, https://www.openvdb.org/documentation/doxygen/NanoVDB_FAQ.html ; fVDB release notes, https://fvdb-core.readthedocs.io/stable/release_notes.html | 传统 NanoVDB 静态拓扑；新 fVDB 发布说明记录 TopologyBuilder/VoxelBlockManager | 分清实际安装版本与研究实现；不要把传统静态拓扑说明套到新研究，也不假定本机兼容 |
| NVIDIA GPU Gems 3, Ch.32, https://developer.nvidia.com/gpugems/gpugems3/part-v-physics-simulation/chapter-32-broad-phase-collision-detection-cuda | cell key 排序、连续组与并行空间划分 | H3.1 将 pose-block scatter 改为按块 gather/CSR 的设计灵感；需实际对照 |
| CUDA Best Practices, https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/ ; CUB 文档 https://nvidia.github.io/cccl/cub/ | pinned memory、数据传输、并行原语 | 使用 CUDA 12.6 实际随附版本的 API；新文档功能不自动兼容旧 Toolkit |

# 实验顺序

先实现可独立验证的固定轴数学内核和 block-centric 同离散对照；再做真实运动区间与浮点鲁棒性；最后选用动态稀疏库或自研结构。RT Core/OptiX 与测量归 H4；H3 提供空间界和查询语义。Tensor Core、Neural Operator、FCM/MFEM 不是 H3 必选。未经证明的神经隐式几何不得成为碰撞与尺寸验证唯一真值。
