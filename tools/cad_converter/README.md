# Haas STEP 离线转换

日期：2026-11-17；执行者：Codex。

此目录使用成熟的 Open Cascade STEP/XCAF 读取器与 glTF 写出器。普通 BO CNC Studio 运行只加载已经转换的 `assets/machines/haas/haas.glb` 和 JSON 配置，不依赖 CAD 软件、Python OCP 或网络。

## 复现环境与命令

本轮实际使用 Python 3.10.11、cadquery-ocp 包 7.9.3.1.1（内部 OCCT/OCP 显示 7.9.3.1）。该 Windows wheel 还依赖 VTK 9.6.2 的 DLL。推荐在项目内的独立 venv 安装依赖；不改变全局仿真依赖：

```powershell
Set-Location -LiteralPath 'D:\CNC1'
& 'E:\Python3\python.exe' -m venv .codex\cad-env
& '.\.codex\cad-env\Scripts\python.exe' -m pip install -r tools\cad_converter\requirements.txt
& '.\.codex\cad-env\Scripts\python.exe' tools\cad_converter\convert_step.py haas\CNC.STEP assets\machines\haas
```

本轮现场把可复用的 CAD 读取依赖装到了 `tools/cad_converter/vendor/`。可以直接使用：

```powershell
& 'E:\Python3\python.exe' tools\cad_converter\convert_step.py haas\CNC.STEP assets\machines\haas
& 'E:\Python3\python.exe' tools\cad_converter\test_converter.py
```

## 参数、缓存和失败行为

- 默认线性三角化公差 0.45 mm、角公差 0.25 rad（约 14.32°）；可以传 `--linear-deflection`、`--angular-deflection` 明确修改。
- 输入参数是 STEP 路径与独立输出目录；不会覆盖输入文件。
- 输出 `haas.glb`、`config.json`、`conversion-report.json`。源和参数相同时用 SHA-256 缓存；转换脚本本身变化也会重新转换。
- 使用同盘临时目录构建并校验 49 个节点、49 个三角网格、1813 个原 CAD 面的全部三角化、逐实体 OCCT 三角网格/GLB 边界一致性。全部成功后才替换最后可用资源，失败保留旧资源。
- `--force` 可忽略缓存。手工校准的运动配置与转换资源分开维护，转换器不写 `kinematics.json`。
- 本转换器针对这份 49 实体 Haas 模型；源模型变更后必须重新核对实体角色和运动配置，不能把新文件的第 N 个实体自动当成旧运动组。

## 几何、单位和颜色

- 源为 STEP AP214，原始长度单位 mm，只有一个 `CNC` 产品，没有装配组件、实例变换或原始零件名称。
- 每个实体导出成一个稳定的 `entity-001`…`entity-049` 节点，顺序跟随该源文件的实体枚举，并由源 SHA-256 锁定。不焊成整机网格。
- 顶点保留源文件的 global CAD mm 数值坐标；GLB `asset.extras.vertexCoordinateUnits` 和 `config.json` 写明 mm，应用适配器必须显式应用这一单位。转换器不再自动缩放到“看起来合适”，也不套入 `MODEL_SCALE`。
- 源实体/面颜色保留；同一实体同一材质的面合并成 primitive。49 节点共 81 primitives、117326 三角面；各实体可继续分别分组运动/隐藏。
- 原始 STEP 的曲面保守包围盒可能包括超出修剪域的区域，尤其 `entity-041` 排屑管。配置同时保留 BRep 保守边界与实际三角网格边界；不把差异当成单位变换。
- 原图片的贴图、场景、材质渲染效果没有进入 STEP。模型几何颜色不能等同于 Render01/02 的 SolidWorks 最终渲染材质与印刷贴花。

## 许可和上游来源

本轮 wheel 的 `METADATA` 标注 cadquery-ocp 绑定分发为 Apache-2.0，VTK 分发为 BSD；底层 Open Cascade 使用 LGPL-2.1 及 OCCT 特例。应随实际依赖分发保留相应许可证文件。

- OCP 官方项目：https://github.com/CadQuery/OCP
- OCCT 许可说明：https://dev.opencascade.org/resources/licensing
- OCCT STEP/XCAF 读取器：https://dev.opencascade.org/doc/refman/html/class_s_t_e_p_c_a_f_control___reader.html
- OCCT glTF 写出器（含 `SetMergeFaces`）：https://dev.opencascade.org/doc/refman/html/class_r_w_gltf___caf_writer.html
- VTK 官方项目：https://vtk.org/

## 尚未补齐的 CAD 信息

原 STEP 没有运动副、行程、零位、锥孔量规线或独立主轴转子。显示校准以实体形面和截图为依据；源实体中可辨识槽台、头箱、壳体、门和把手、刀库/外圆盘、立柱、底盘、排屑管与脚垫。外观上的型号铭牌为 VF-2，但年份与配置未知，不能据此写入厂商行程。
