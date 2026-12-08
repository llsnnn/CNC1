# H3.3 DMU75 连续中心分类原型与验证

2026-12-07（Asia/Shanghai），Codex。开发与验证目录 `D:\CNC1`。

## 已接入的插补分支

`dmg75-kinematics.js` 的 `dmg75MotionFraction` 在 `duration > motionSeconds > 0` 时提前完成运动并在段尾保持终姿。新 `Dmu75Sweep` 保存原段的 A/C 角、刀尖路径两端、毛坯高度、物理段长、运动秒数和物理时间子窗，用同一分段进度函数限制原轨迹。分片不重新插值。A/C 采用项目角度方向，C 轴以未折叠角插补，旋转周期在求三角函数时处理。

| 模式 | 已实现的相对坐标 | 适用边界 |
| --- | --- | --- |
| `machine_linear` | 对工件中心依次执行绕 C 的 Z 旋转、绕偏心 A 支点的 X 旋转，再减机床坐标直线刀尖 | 项目线性 XYZ+A/C 插补 |
| `part_axis_linear` | 对 `q-tipPart(t)` 执行同一旋转链；平移支点抵消 | 工件坐标直线刀尖且 A/C 分量线性 |
| `part_tool_vector` | 显式拒绝 | 真实 JS 球面插补、近奇异分支、回转轴求解尚未建立区间合同；不得降级到 A/C 线性 |

依据：`dmg75-kinematics.js` 的 `interpolateDmg75Pose`、`toolDirectionInPart` 和 `partTipFromMachineTip`，`scene.js` 的 `stockPathPoint`／`voxelSegments`。这是项目仿真模型，未经 OEM 轨迹或实机标定。

## 数值与事务

- `native/src/dmu75_math.hpp`：用 FP64 向外舍入界定进度、三角函数和坐标。三角函数以整象限降阶、Taylor 余项和弧度 Lipschitz 界覆盖整个窗口；包络按四刀型截面分段评估。整个区间证明排除才跳过，存在可证内点才给出去除。端点或中点只提供命中见证，未作为排除条件。
- 各中心使用有界时间细分栈。剩余节点随 budget/depth 耗尽返回未决。CUDA 每个线程检查已占用中心，warp 生成差量字。当前仅有每线程队列；没有 GPU 全局分层 compact/scan/select，也未建立快筛混合精度。首版扫描整个驻留块目录，不能按起终点盒排除旋转中的命中。
- `native/include/bo/dmu75_sweep.hpp` 提供独立 CPU 三态分类。 `Stock::prepare_dmu75` 和 pybind11 的 `Stock.prepare_dmu75` 连到真实 GPU 材料，复用 occupancy、staged、compact、commit、回执和恢复。占用中心未决则拒绝整笔 prepare，不修改已确认材料；不支持的运动在预检拒绝。HTTP v1、生产 AUTO、机床及碰撞逻辑未改。
- ptxas SM86：DMU75 特化 191 寄存器/线程，局部栈 1,560 B，无 spill。未取得 Nsight Compute 计数器；不从静态资源直接推断硬件瓶颈。

## 实测范围

1. [Release CPU CTest 2/2](raw/h33-stock-python-release-build.log) 和 [CUDA CTest 5/5](raw/h33-stock-cuda-python-release-build.log)；另外执行独立驻留材料验证。纯 C 弧和工件坐标旋转在 8/16/32 块边长上：整窗去除 3 与分片 1+2 逐位相同；仅测试两端只能去除 2；停留窗去除 1。严格预算失败后不改原材料及回执，默认预算重试通过。 [三后端验证](raw/h33-stock-binding-final.log)
2. [实际 JS 插补及独立参照](raw/h33-dmu75-verified-final.json)：22 个探针在 CPU、`native-cuda`、`native-cuda-block` 得到 8 个去除、12 个保留、2 个相切未决，另有向量分支拒绝且库存不变。覆盖纯旋转、偏心 A 支点、绕回、停留、机床/工件坐标、相切。采样点上 JS 与 Decimal 独立旋转的分量最大偏差 4.42e-14 mm（刀尖）和 4.07e-16（单位轴）；这是参照模型的数值对比，不是路径、材料表面或实机误差上界。合成向量与轴线性分支采样轴差达 0.526831，不能等同。
3. 真实 T7 `id113080`：解译 3,103 个点、3,052 个合格窗口（全为 `machine_linear`）；仅第 47 行同时改变 XYZ、A、C 的短窗已过一个中间去除见证和一个整窗排除点。物理子窗约 0.0250843–0.0418072 s。首次测试错误地把归一分数当秒，预检按合同拒绝；夹具改用秒后通过。 [首测记录](raw/h33-dmu75-verified.log) · [实际程序与逐点账本](raw/h33-dmu75-verified-final.json)
4. [独立解析半圆与性能对照](raw/h33-dmu75-arc.json)：纯 C `-90°→90°`，正半平面弧，1 个物理窗口，11,774 个已占用中心／刀型。参照按半圆最近点、根号有理包络和独立截面方程分类，无未决。CPU 和 CUDA 四刀型整窗位图逐位一致，原窗分片位图也相同。1 首＋5 热交错，计 Python prepare + commit，建材、最终快照和渲染不计；仅适用于该合成工作量。

| 刀型 | 去除中心数 | CPU 热中位 ms | CUDA 热中位 ms |
| --- | ---: | ---: | ---: |
| 平底 | 4,446 | 348.124 | 210.109 |
| 球头 | 4,108 | 332.883 | 210.406 |
| 圆角 | 5,954 | 232.333 | 118.639 |
| 锥球 | 6,354 | 223.414 | 258.229 |

锥球在该口径 GPU 更慢。没有降低精度或改变任务以获得更好的数；大毛坯目录筛选、共享时间界、全局队列与 GPU 细化需独立 A/B。

## 阶段限制与下一项

H3.3 仅两条线性分支、中心判定与严格事务子集通过验证，整阶段未验收。下一项：给真实 `vectorInterpolation` 建有界分支与独立验证，先冻结近奇异和翻转用例；完善旋转宽相和设备队列，再以真实 T7 全工步验证未决、性能和可恢复性。当前没有完整 T7 连续回放、生产 AUTO 连续接入、全表面误差、连续碰撞或超实时结论。H3.4 / H3.5 保持未启动。
