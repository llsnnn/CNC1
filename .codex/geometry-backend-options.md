# 阶段 3 几何后端选型

2026-11-23 · Codex · Windows x64，Node 22.19.0，CPython 3.10.11。

阶段 3 优先沿用现有体素后端的实时去料与断点行为，完成材料版本、提交游标和毫米坐标的接口约定。用项目已有的 OCP/OCCT 做离线 B-Rep 对照，先验证刀具和扫掠几何，再以相同输入测算后台 B-Rep 的吞吐。阶段 4 的夹具与整机网格检查优先试用 `three-mesh-bvh`，等到确有网格距离或连续运动查询需求时再试 FCL。

| 后端与许可 | 本机可行路径 |
| --- | --- |
| **cadquery-ocp 7.9.3.1.1 / OCCT**。Python 绑定 Apache-2.0，OCCT 本体 LGPL 2.1 加上游额外例外 | 项目 `tools/cad_converter/vendor` 已有可用包。用 `E:/Python3/python.exe` 加入该路径，在本机实测 `Common` 交叠 200 mm³、`Cut` 剩余 800 mm³，另两实体分离距离 2 mm。可从现有 Python 宿主按工步消费批量毫米刀位，输出 B-Rep、体积和三角网格。适合曲面实体布尔及离线空间判据。随软件分发时同时保留绑定和原生依赖的许可声明。 [OCP](https://github.com/CadQuery/OCP) · [OCCT 许可](https://github.com/Open-Cascade-SAS/OCCT/blob/master/OCCT_LGPL_EXCEPTION.txt) |
| **Three.js 0.180.0 + three-mesh-bvh 0.9.18**。MIT | 三维渲染已使用 Three.js，`OBB.intersectsOBB` 已在本机 Node 冒烟。npm 元数据确认 BVH 的 Three.js peer 依赖为 `>=0.159.0`，发布包含 ESM。接到项目现有导入映射即可同时服务 Node 和 Qt WebEngine，进入运行时前需做浏览器加载验证。先按运动件缓存局部网格 BVH，再用相对矩阵查交叠及最近距离。三角面交叠之外还要用已知封闭几何验证完全包含、相切和跨帧穿过。 [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) |
| **FCL / python-fcl 0.7.0.11**。原生库 BSD 三条款，绑定 PyPI 标 BSD | PyPI 已发布 CPython 3.10 Windows x64 wheel，本机尚未安装。可由现有 Python 宿主作为网格距离与碰撞对照，用 `BVHModel`、`distance` 和 `continuousCollide` 对指定几何做能力验证。旋转插补、凹网格及碰撞时间是否符合项目约定需用专门样例验证。 [FCL 许可](https://github.com/flexible-collision-library/fcl/blob/master/LICENSE) · [Python wheel](https://pypi.org/project/python-fcl/0.7.0.11/#files) |
| **Manifold 3.5.5**。Apache-2.0 | npm 提供 WebAssembly，适合封闭流形三角网格差集实验。输入和结果保留三角网格语义，项目的 STEP 曲面实体对照直接使用现有 OCCT。 [Manifold](https://github.com/elalish/manifold) |

1. **先验证材料边界。** 用 `tests/sparse-voxel.test.mjs`、`tests/voxel-cuda.test.mjs`、`tests/voxel-lifecycle.cjs` 校验后端编号和基准毛坯签名、已提交游标、局部变化、暂停作废请求、保存恢复和 CPU/CUDA 逐格等价。继续让 `sparse-voxel-v1` 存储材料差异，后续 B-Rep 使用独立版本载荷。
2. **建立解析几何对照。** 半径 2 mm 平底刀在离边界足够远处以恒深 3 mm 平移 10 mm，槽体积应为 `3 × (40 + 4π)` mm³，约 157.699 mm³。再加相切、两槽间薄壁、长刀原地回转、A/C 中段首次接触和重复切削。变姿态离散刀位的布尔结果用于近似收敛试验，连续扫掠的误差需另行计算。检查切除体积单调性和 OCCT 拓扑合法性。
3. **用真实刀路量耗时。** 复用 `.codex/occt-brep-cut-benchmark.py` 的 AP238 毛坯 `id25329`、T7 工步 `id113080` 和坐标对齐。换成 T7 圆角刀及同一段定义，再比较单批及累计的构形、布尔、三角化、传输、发布和进程峰值内存。旧脚本采用自动完成的双参数 `Cut` 构造后又调用 `Build()`。本机已验证可用空构造配 `SetArguments`、`SetTools` 并只执行一次 `Build()`。旧 96 刀位约 53.76 秒及 16 刀位体积上浮仅供排查，不作为连续扫掠的性能或精度验收。追加一个精加工工步并记录 p50、p95 和拓扑面数增长。
4. **给碰撞单独设对照。** 用 `tests/rabbit-collision-precision.cjs` 的玉兔第 953 行和三档体素作为实际程序案例，另加带可确认几何的解析夹具。分别记录首次接触的程序段、姿态和间隙，保留碰撞几何的来源。对比不同后端时，以相同的刀杆和毛坯状态为输入，闭合实体的相切、完全包含和实际穿透使用不同判据。
