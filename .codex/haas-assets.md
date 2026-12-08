# Haas CAD 资产调查与转换记录

日期：2026-11-17；执行者：Codex。工作目录：`D:\CNC1`。原始文件目录 `haas/` 只读保留。

## 本轮直接核实的结论

- 显示主来源为 `haas/CNC.STEP`，SHA-256：`3ac997718f0d48a971af0743413808f054562b432a7f6c1b24c3c40f0ff5c093`。STEP 头：AP214、SolidWorks 2017、2018-05-23T06:56:51、产品名 `CNC`；SI 长度单位 `.MILLI.` `.METRE.`，即毫米。
- XCAF 实际读取为单个 `CNC` 根产品，49 个多实体，不是装配组件树。源文件仅 1 个 PRODUCT，0 个 `NEXT_ASSEMBLY_USAGE_OCCURRENCE`，没有外部零件引用、组件实例或原始部件名称。49 实体的全局几何已在源文件内定位，不应再乘入一层推测的装配变换。
- 三格式中仅 STEP 读取、实体分离、三角化、GLB 导出经过本轮完整执行；未同时加载 `.SLDPRT` 或 `.prt`，因此不会把同机床加载三遍。
- `CNC.log` 是 NX V2306.3001 在 2026-11-17 10:18 导入 STEP 的已有日志，源路径为 `D:\机床\haas铣床\CNC.STEP`、输出 `CNC.prt`，记录 49 个有效实体/0 sheet。该历史日志没有源哈希，不能仅靠文件名证明和本轮源完全相同。本轮 OCCT 几何校验为 46/49 有效；`entity-021`、`entity-024`、`entity-026` 失败。未修复或丢弃这些原始几何，其全部面仍完成网格导出。
- 原图片 Render01/02 中有 `VF-2` 铭牌。因此显示名称可注明 VF-2 外观；年份、真实配置、厂家行程和原始建模尺寸精度未知，不以铭牌推定。

## 输入文件清单

| 相对路径 | 格式/用途 | 字节 | 本轮可读性与依赖 |
| --- | --- | ---: | --- |
| `haas/CNC.STEP` | STEP AP214 / 主要显示源 | 6558431 | 已用 STEPCAFControl/XCAF 实际读取；49 多实体、1813 面、颜色保留；源不引用外部零件。 |
| `haas/CNC.SLDPRT` | SolidWorks 单零件 | 3989056 | 文件名为零件，不是 SLDASM；文件头 `77b2abf9...`，未验证原生读取/导出。不宣称支持。 |
| `haas/Part_1.sldprt` | SolidWorks 单零件 | 114176 | OLE compound file 签名 `d0cf11e0a1b11ae1`；未核实与 CNC 的引用关系，未作为显示源。 |
| `haas/CNC.prt` | NX 原生部件 / 候选补充来源 | 3567437 | `SPLMSSTR` 签名，二进制中有 Siemens 与 2306 字符；本机发现 `E:\Siemens\NX2306`。未执行原生读取/导出，不能宣称 `.prt` 动态读取已支持。 |
| `haas/CNC.log` | NX STEP 转换日志 | 5384 | 可读；描述单个 STEP 到 49 solids 的转换，不是本轮新执行结果。 |
| `haas/Render01.JPG` | SolidWorks 渲染参考 | 505697 | 已显示检查，VF-2 铭牌/双门/前控制台/排屑管可见。 |
| `haas/Render02.jpg` | 多视图渲染参考 | 309091 | 已显示检查，附正侧视及加工区，确认槽台与头箱位置。 |
| `haas/11 white kitchen.p2s` | SolidWorks 外观场景 | 1108 | 渲染辅助，不作为几何输入；STEP 不保留该场景。 |
| `haas/black satin finish plastic.p2m` | SolidWorks 外观 | 397 | 未外部上传或加载到运行程序。 |
| `haas/brushed aluminum.p2m` | SolidWorks 外观 | 604 | 同上。 |
| `haas/csmd_lg.p2m` | SolidWorks 外观 | 10866 | 同上；可能含图案/纹理，但本轮没有验证其贴花语义。 |
| `haas/dark grey medium gloss plastic.p2m` | SolidWorks 外观 | 405 | 同上。 |
| `haas/dark grey satin finish plastic.p2m` | SolidWorks 外观 | 415 | 同上。 |
| `haas/light grey medium gloss plastic.p2m` | SolidWorks 外观 | 412 | 同上。 |
| `haas/light grey satin finish plastic.p2m` | SolidWorks 外观 | 422 | 同上。 |
| `haas/polished aluminum.p2m` | SolidWorks 外观 | 418 | 同上。 |
| `haas/satin finish aluminum.p2m` | SolidWorks 外观 | 1012 | 同上。 |
| `haas/shadow floor.p2m` | SolidWorks 外观 | 201 | 同上。 |
| `haas/white satin finish plastic.p2m` | SolidWorks 外观 | 391 | 同上。 |

选用与候选源文件哈希：

| 文件 | SHA-256 |
| --- | --- |
| `CNC.STEP` | `3ac997718f0d48a971af0743413808f054562b432a7f6c1b24c3c40f0ff5c093` |
| `CNC.SLDPRT` | `33df4777b8b48e982e6d37d49f296c88dd1921244151b15c45bb1aac63d2f064` |
| `Part_1.sldprt` | `e7ecbfbb1e8718905a6ff8af2830d04bd84c26d57e1e731078cfe4b056f10641` |
| `CNC.prt` | `de3feb2faacddafe0fb5f5727b4340a5b9755965cabd7bdb4776b65907500eed` |

完整文件清单、实体边界/体积/面数/颜色/源有效性在 `assets/machines/haas/config.json`。每个原 CAD 文件保留原路径和原字节。

## 转换路线和输出

本轮实际采用 `cadquery-ocp==7.9.3.1.1` 的 Open Cascade STEPCAFControl_Reader + RWGltf_CafWriter，Python 为 `E:\Python3\python.exe` 3.10.11。本机最初没有 OCP/FreeCAD；本轮将转换专用的 OCP wheel 与 VTK 9.6.2 DLL 依赖放入 `tools/cad_converter/vendor/`，普通仿真启动不需要这些包。NX skill 说明存在，但其引用的 bridge/env 脚本和 MCP 工具未提供；发现 NX2306 安装目录不等于已验证 NXOpen 能力。没有更改原始 `.prt`，没有要求安装 NX2512。

可复现脚本：`tools/cad_converter/convert_step.py`；依赖与说明：同目录 `requirements.txt`、`README.md`。实际命令：

```powershell
Set-Location -LiteralPath 'D:\CNC1'
& 'E:\Python3\python.exe' tools/cad_converter/convert_step.py haas/CNC.STEP assets/machines/haas
```

正式输出：

| 文件 | 本轮结果 |
| --- | --- |
| `assets/machines/haas/haas.glb` | 3162408 字节；49 个独立 `entity-NNN` 节点；117326 个三角面；81 个材质 primitives。SHA-256 `fea0abe219e9af22e5bf74f659b43baf89cda3dbeb7b73e489dfe876d245a9e4`。 |
| `assets/machines/haas/config.json` | 单位、源哈希、坐标解释、几何挂接参考、每实体边界/材质/有效性及目录清单。 |
| `assets/machines/haas/conversion-report.json` | 源/转换器/参数/结果哈希；每节点三角面数；OCCT/GLB 逐节点三角网格边界检查结果。 |

线性三角化公差 0.45 mm，角公差 0.25 rad；`SetMergeFaces(True)` 仅在每个实体内部按材质合并面，49 个实体没有焊成整机网格。GLB 顶点保留源全局 CAD mm 数值，单位在 asset extras 和配置中明确；不按默认 glTF 米自动缩放，不编码 `MODEL_SCALE`。源 CAD 图片中的渲染贴图/铭牌/控制面板贴花并未进入 STEP，不能从渲染图断言 GLB 具有这些纹理。

原测试资源 `haas-machine-test.glb` 为早期探索版，实体按空间位置排序，编号与原实体顺序不同；不作为运行或校准来源。正式运行仅用 `haas.glb`，其编号依原 STEP 实体枚举顺序并由哈希锁定。

## 实体角色与几何校准

| 原实体 / 正式 GLB 节点 | 已识别显示角色 | 依据与边界 |
| --- | --- | --- |
| `entity-001` | 底层台板/底盘上板 | 厚25.4 mm的复杂轮廓水平板；与底体/外罩相对位置吻合。 |
| `entity-002` | 槽工作台及其下部支撑 | 13 个共面 CAD +Y 法向顶部槽面，顶面 Y=775.734358546496 mm；完整实体宽1300.225、深573.913 mm。包含下方支撑，未提供独立X/Y滑鞍、导轨、丝杠。 |
| `entity-003` + `entity-006` | 左门+左把手 | 原位分离渲染验证，左门宽571.5 mm；把手紧邻门中缝。 |
| `entity-004` + `entity-007` | 右门+右把手 | 同上，右门宽571.5 mm。源无滑轨限位，不赋予厂家门行程；显示开距可依据门宽另行配置并验证。 |
| `entity-005` | 底盘大壳体 | 原位分离渲染验证。 |
| `entity-008`、`entity-011` + `entity-012`…`032` | 侧部刀库/盘状结构和周向重复件 | 20个小实体围绕横向圆盘分布；与原图吻合。不是主轴竖直转子，不能整组绕竖轴旋转。 |
| `entity-009` | 头箱后竖直背板 | 独立薄板，靠近头箱后侧；无运动副元数据。 |
| `entity-010` | 竖直圆鼻头箱/主轴外壳 | 多个圆柱面共享 CAD -Y 轴线；不能把整个头箱当独立旋转主轴。 |
| `entity-033` | 门下部前挡板 | 几何位置与前挡板吻合。 |
| `entity-034` | 外罩主体 | 原位分离渲染验证；侧窗孔洞在该实体内。 |
| `entity-035` | 外罩顶盖 | 原位分离渲染验证，顶面周边板。 |
| `entity-036` | 后部立柱 | 原位分离渲染验证，位于头箱后下方。 |
| `entity-037`…`040` | 前面板 VF-2 字形几何 | 数值位置与整机前面板吻合。 |
| `entity-041` | 左侧排屑管 | 曲面及整机渲染吻合；BRep 原曲面包围盒因修剪域保守可过宽，实际显示网格边界另记。 |
| `entity-042` + `043` | 控制台外壳及支架 | 原位和原图吻合；无控制面板纹理。 |
| `entity-044`…`049` | 六个支脚 | 重复几何、底面 Y=-50.8、顶面 Y=0 mm。 |

几何参考：

- 源 CAD 竖直为 +Y；横跨槽台宽度为 +X；前后为 Z。用于仿真的轴向映射选 `[X,Y,Z]machine=[X,-Z,Y]cad`，尚需适配层按已验证运动关系应用平移，而不是同时改 NC 坐标和显示。
- 工作台顶面几何中心约 `[2446.900,775.734358546496,-519.073]`。这只是台面中心，不是控制器工件零点。
- `entity-010` 的竖直圆柱轴线精确通过 `[2416.195980208405,2202.1800000000003,-740.6766110912208]`，方向 `[0,-1,0]`，半径约211.325332566984 mm；同轴另有R213.865332566984 mm表面。这个大半径圆柱属于头箱外壳，非实际锥孔或独立转子。
- 该轴线与头箱底水平面 Y=1186.18 mm 的交点定义为**显示用几何主轴接口**：`[2416.195980208405,1186.18,-740.6766110912208]`。它有形面证据，但不称为厂商量规线或量测鼻端。
- 同轴投影到工作台顶面为 `[2416.195980208405,775.734358546496,-740.6766110912208]`，可作为显示装夹参考。它距离槽台后边界约65.35 mm，因此默认100 mm深毛坯居中放置几何上能落在台面内；不能据此得出可移动行程。
- 尚无足够几何/资料推导X/Y/Z真实行程、机械零位或各滑鞍导向约束。转换配置保持行程/门行程为 null；运行适配的显示范围与厂家行程应严格区分。没有从 VF-2 公布规格任填行程。

本轮实际查看的分实体证据：`.codex/haas-calibration-render-2-10-36-iso.png`、`haas-calibration-render-3-4-6-7-iso.png`、`haas-calibration-render-5-34-35-36-iso.png`、`haas-calibration-render-all-iso.png`，对应 JSON 保留 GLTFLoader 实际包围盒、可见节点、绘制调用和三角形数。

## 本轮执行验证

| 实际命令 / 方法 | 退出码与结果 |
| --- | --- |
| `python -m py_compile tools/cad_converter/convert_step.py` | 0，语法通过。 |
| `python tools/cad_converter/convert_step.py haas/CNC.STEP assets/machines/haas` | 0，正式49节点GLB成功输出。 |
| `python tools/cad_converter/test_converter.py` | 0，3/3通过。源与GLB哈希一致、1813源面全部三角化、49节点独立且每实体OCCT三角节点/GLB边界误差0 mm；同源同参数缓存命中不重写；坏STEP失败保留旧文件字节。 |
| `node tools/cad_converter/render-entities.cjs 2,10,36 iso` | 0；实际GLTFLoader渲染，3 calls / 732 triangles，工作台/头箱/立柱识别通过。 |
| `node tools/cad_converter/render-entities.cjs 3,4,6,7 iso` | 0；4 calls / 4792 triangles，左右门与把手识别通过。 |
| `node tools/cad_converter/render-entities.cjs 5,34,35,36 iso` | 0；8 calls / 3770 triangles，外壳/顶盖/底盘/立柱识别通过。 |
| `node tools/cad_converter/render-entities.cjs all iso` | 0；81 calls / 117326 triangles，整机实际显示。 |

转换测试完整输出：`.codex/haas-calibration-conversion-tests.txt`。这些结果证明离线转换与资源一致性，不等于整机三轴控制/切削已通过；动态闭环结果由运行适配与业务测试另记。

原始资料保护复核：本轮开始与转换后对 `haas/` 的全部19个原始文件逐项比对 SHA-256，19/19 原字节保持一致；结果见 `.codex/haas-calibration-source-hashes.json`。

## 上游说明与工具降级

源码读取使用 `rg`、本地文件与官方 Python/OCP API；本会话未提供 sequential-thinking、shrimp-task-manager、code-index、exa，因此如实使用本地计划和脚本，没有伪造 MCP 调用。

许可/官方资料现场读取记录：OCCT许可页与STEP/glTF API页HTTP200并保存在 `.codex/haas-calibration-source-*.html`；OCP GitHub页请求超时，许可版本来自实际 wheel METADATA。cadquery-ocp绑定包声明Apache-2.0，底层OCCT为LGPL-2.1及OCCT特例，VTK分发BSD。来源URL列在 `tools/cad_converter/README.md`。没有向第三方服务上传源模型。
