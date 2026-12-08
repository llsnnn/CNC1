# H3.2 固定刀轴 CPU 实验记录

日期 2026-12-07，执行者 Codex，开发和验证目录 `D:\CNC1`。这是可重复的 CPU 数学参照验证，GPU、生产材料事务和 H3.2 阶段门槛未验收。

[测试前合同](fixed-axis-contract.md)（SHA-256 `53e40e1e973eefd420254a06a2d5207a8c7076958471a0f0aa2c7003598d7a72`）限定固定刀轴、直线原始参数窗及中心点分类。`bo::experiment::classify_fixed_sweep` 分开计算轴向可行外包、可证轴向区间、径向下界和命中见证。圆柱、限位球冠、锥段走二次最小值；圆角走带预算的外扩区间分解。时间裁剪、驻点分析和区间上下界用于真正连续的存在性判定，不把扫描更多姿态用于证明。未决保留原因、参数区间和工作量；当前没有自动材料提交。

独立 Python 参照用 `Fraction` 计算已知有理单位轴。它将圆角原形转成受轴向限域约束的二次/四次式，使用精确 Sturm 根计数判定闭区间命中，包含偶重相切根。它逐项检查 C++ 确定分类、确定去除点的实际见证及命中未决区间。直槽另用每层二维胶囊和整数网格距离分类，核对项目闭式与既有独立 OCCT 实体差集记录。 [C++ 实验](../../../native/src/fixed_axis_sweep.cpp) · [公开类型](../../../native/include/bo/fixed_axis_sweep.hpp) · [测试入口](../../../native/tests/fixed_axis_sweep_test.cpp) · [Python 独立参照](fixed-axis-oracle.py)

| 精确有理用例 | 去除 | 保留 | 未决 |
| --- | ---: | ---: | ---: |
| 平底 | 37 | 697 | 4 |
| 球头 | 27 | 705 | 6 |
| 圆角 | 61 | 673 | 5 |
| 锥球 | 174 | 560 | 4 |
| 合计 | 299 | 2,635 | 19 |

2,953 个几何查询无确定误分类。720 组随机倾轴案例分别运行全窗、同原始轨迹随机分片和反向，逐项通过。19 个未决值的精确参考均有接触，实际命中能在返回参数外包内找到。其中 18 个触及数值边界，另 1 个是单节点预算耗尽的专设用例。未决不算成功去除。合同输入限值附近的大坐标、零宽时间窗、零位移、斜向/轴向、极短切入、切线、端面和轮廓接缝均有覆盖。 [Release 原始结果](raw/fixed-axis-release-final/fixed-axis-oracle.json) · [Debug 原始结果](raw/fixed-axis-debug-final/fixed-axis-oracle.json)

四刀各三档直槽覆盖 420,480 个体素中心，43,192 个确定去除、377,288 个确定保留，0 个未决，逐位匹配独立二维分层分类。0.25 mm 档的去除中心数为平底 10,176、球头 8,640、圆角 9,776、锥球 9,304。此范围的既有 OCCT 闭体体积与解析参考独立一致，不等于中心计数体积等于连续实体体积。 [原始逐中心输出](raw/fixed-axis-release-final/fixed-axis-slot-results.txt) · [H2 原始 OCP 和直槽参考](../raw/h0-regression-20261207T093637813671Z/node.tap)

构建使用 Visual Studio 2022 x64 MSVC 19.44、C++20、`/utf-8 /fp:strict /EHsc /W4 /WX`，Release `/O2 /DNDEBUG`，Debug `/Od /MTd`。两套独立编译及 Python 用例退出 0，输入、分类、见证、未决区间和逐中心输出文件逐字节一致。 [Release 构建](raw/fixed-axis-release-build.log) · [Debug 构建](raw/fixed-axis-debug-build.log) · [两套字节比较](raw/fixed-axis-parity.log)

从 `D:\CNC1` 在 PowerShell 重新运行 Release：

```powershell
$stage = '.codex/native-hpc/h3'
New-Item -ItemType Directory -Force -Path "$stage/build/fixed-axis-release" | Out-Null
cmd.exe /d /c 'call D:\VisualStudio\VC\Auxiliary\Build\vcvars64.bat && cl /nologo /std:c++20 /utf-8 /fp:strict /EHsc /O2 /W4 /WX /DNDEBUG /Inative\include /Fo.codex\native-hpc\h3\build\fixed-axis-release\ /Fe.codex\native-hpc\h3\build\fixed-axis-release\bo_fixed_axis_test.exe native\src\fixed_axis_sweep.cpp native\tests\fixed_axis_sweep_test.cpp'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python -B -X utf8 "$stage/fixed-axis-oracle.py" "$stage/build/fixed-axis-release/bo_fixed_axis_test.exe" "$stage/raw/fixed-axis-release-reproduction"
```

首次构建通过，最初的单节点冒烟输入在区间中点已取得实际命中见证，预期不应为未决。实际失败输出保存在 `raw/fixed-axis-smoke.log`。将夹具点移至偏离中点的真实命中位置后，一节点未决由精确参照确认，并在最终两套构建通过。未调整原测试或登记的数值预算。

适用范围不含变轴的真实五轴曲线、整个体素、接触最早时间、表面 Hausdorff 界、实际机床误差和机械碰撞。未决结果目前只能返回时间区间外包，不能用于确认净空或自动推进。下一步是把同一受支持运动输入接入项目无界面回放契约，再加独立 CUDA 实现；临界点需保留 CPU 精化或可验证的不确定性策略。旧 GPU 内核、`Stock`、服务及界面在此实验中保持原路径。
