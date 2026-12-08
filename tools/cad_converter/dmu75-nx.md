# DMU 75 总装显示资产

2026-11-19，Codex。运行时读取 `assets/machines/dmg75/assembly.json` 及其中记录的 GLB。

从 `dmg75` 下的 `德玛吉-DMU-75mono五轴模型_stp.prt` 打开完整装配。下列命令在项目根目录执行。NX 2306 的 `run_journal.exe` 接受 journal 路径作为首个位置参数。Python 离线打包使用 NumPy、SciPy 和 trimesh 4.10.0。

```powershell
& "$env:UGII_BASE_DIR/NXBIN/run_journal.exe" "$PWD/tools/cad_converter/inspect_dmu_nx.py"
$env:PYTHONPATH = "$PWD/.codex/dmu-python"
& E:/Python3/python.exe tools/cad_converter/build_dmu_assembly.py
```

NX 导出每个安装实例的总装坐标、实体边界、颜色和三角网格。节点 `occ-141-0` 表示第 141 个实例中的第一个实体，其位置已包含父装配位姿。GLB 顶点采用 CAD 毫米，所有节点初始变换均为单位矩阵。默认曲面公差为 0.08 mm，法线在 28° 以下的相邻面间平滑，锐边保持分离。几何清单按实体列出了刚体分组、三角形数量、包围盒偏差和 NX 诊断。头罩饰件 `2994432_FASE_NEU` 的局部公差取 0.02 mm，该件的开边集中在 4.21 × 0.35 × 0.08 mm 内。

机架承载 Y 滑座，Y 滑座承载 X 导轨与 X 滑座，X 滑座承载 Z 滑块和可升降的主轴总成。Z 导轨随滑枕移动，四个 Z 滑块固定在 X 滑座上。A 轴摆架绕通过 CAD 点 (0, 260.1, 955) 的 X 轴旋转。C 盘位于摆架上，顶面中心为 (15, 190.1, 1025)，零姿态轴向为 CAD +Y。主轴鼻端中心位于 (15, 310.1, 1025)，比盘面高 120 mm。

2999631 舱门沿圆弧导轨绕平行 CAD Y 的轴线运动，轴心 X = −10、Z = 605。55° 为预览采用的开度。机床可编程轴正方向和行程仍需实际机床数据标定。
