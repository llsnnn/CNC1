# 本轮测试记录

## 2026-11-21 五轴坐标变换复验（Codex）

| 本地操作 | 结果与输出 |
| --- | --- |
| `node --check`：运动学、解释器、场景、应用、面板与专项测试 | 退出 0。 |
| `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1` | 142/142，退出 0，0 失败/跳过，30.02 秒。原始输出 `five-axis-transform-full.tap`，含 20 项五轴解释与变换测试。 |
| `node tests/five-axis-transforms.cjs` | 6/6，退出 0。磁盘示例、中段刀尖、实体去料、断点恢复和倾斜取消通过。输出 `five-axis-transforms-browser.log`，测量 `five-axis-transforms-browser.json`。测试初期碰到既有的忙态禁止导入规则和重载后的界面选择器，改按空闲通道导入、真实软键切换后通过。 |
| `node tests/sinumerik-five-axis.cjs` | 5/5，退出 0，页面错误 0；包括六次 M6。输出 `five-axis-transform-sinumerik-five-axis.cjs.log`。 |
| `node tests/sinumerik-operator.cjs` | 退出 0，8×8 软键、轴参考点、程序管理和旧系统切换通过，页面异常 0。输出 `five-axis-transform-sinumerik-operator.cjs.log`。 |
| `E:\Python3\python.exe` 运行 `tests/dmu75_qt.py http://127.0.0.1:8875/`，设置目录独立 | 退出 0，428463 个三角面、刀柄间隙 0、五个轴及 WebGL 正常。输出 `five-axis-transform-qt.log`。 |

浏览器检查使用已有本地服务。Qt 覆盖桌面五轴装配、程序管理和画面启动；TCP 中途切削与断点恢复由 Edge 覆盖。没有实机数据或 NCK 路径可做独立逐点对照。

## 2026-11-19 叶轮 STEP-NC 转换（Codex）

本轮在 D:\CNC1、本机 8799 服务执行，所有列出命令退出码均为 0。没有使用历史通过数替代本轮测试。

| 命令/验证 | 本轮结果 | 证据 |
| --- | --- | --- |
| Node 六个原有 .test.mjs（program、nc、nc-extended、runtime-boundary、tool-change、sinumerik） | 96/96 | impeller-regression.tap |
| node --test tests/impeller.test.mjs | 7/7；全量和三阶段全部源CL/刀轴、独立插补采样、哈希、编译及M30 | impeller-numeric.tap |
| node tests/impeller-simulation.cjs（最终代码复跑） | 完整工作区287765解释点，758虚拟帧经同一插补器消费至M30；5次换刀，峰值4775rpm，挂点间隙0，A/C非零姿态；无脚本错误 | impeller-simulation-report.json |
| 实际CAD坐标链抽检 | 2012点，最大CL误差0.0000016472mm，刀轴向量差1.20e-8；完整轨迹总装导轨校验无异常 | 同上 |
| node tests/impeller-interface.cjs | 粗/半精/精入口78526/55506/153750点，刀型表单、G54错配提示与修正后启动均通过 | impeller-interface-report.json |
| node tests/impeller-workspace.cjs | 普通→大→普通同名程序目录更新；导出包含其他会话大程序；完全拒写存储仍载入；T8/N100 T8/T8 M6/T=8/命名T8均检查错刀 | impeller-workspace-report.json |
| node tests/ui.cjs / node tests/teaching.cjs | 23/23、16/16，错误列表空 | impeller-ui.log、impeller-teaching.log；本轮报告副本 |
| E:\Python3\python.exe tests/dmu75_qt.py URL | 实际桌面428463面、5轴、挂点0、双8软键和WebGL通过 | impeller-qt.log |
| E:\Python3\python.exe tests/impeller_qt.py URL | 隔离用户存储，桌面实际打开完整287765点、Ø160×92/Ti6Al4V/圆柱/不去料工作区，导轨校验与WebGL通过 | impeller-qt-report.json、impeller-qt-full.log |
| node --check app.js / scene.js / operate-machine.js；Python py_compile 两转换脚本与desktop.py | 语法通过 | 本轮终端记录 |
| 圆柱/刀具场景专项 | 0.4mm、160801顶点；圆周法向和复位通过；12组刀型/刀长组合挂点均0 | impeller-stock-check.json、impeller-tool-check.json |
| 原有模型构造逐字对比 | buildMill/buildTurn与impeller-baseline一致 | impeller-validation-summary.json |

首轮界面测试使用不存在的 #cnc-cycle-stop 定位符而超时，改为项目实际的 #cnc-cycle-pause 后通过。首轮数值检查发现Windows换行导致文件SHA不一致，统一UTF-8 LF后重验。最终交叉审查发现同名目录、settings配额、合法T字格式漏检和会话程序导出遗漏，均已修复并用实际浏览器复现验收。

完整程序的加速验收将测试状态中的进给倍率设为1000倍、快速100倍，每虚拟帧250ms；输出程序和用户默认倍率未改。插补误差是递归离散采样及独立非同位采样验证，不是连续误差形式证明。原blank、CL参考点、旋向、厂家软限位/碰撞未获认证；工作区明确不去料，未声称完成叶轮薄叶片体积切削或检测。

日期：2026-11-17；执行者：Codex；所有命令均在 `D:\CNC1` 本地执行，未使用 CI。

## 已完成专项

| 范围 | 命令/入口 | 结果 | 证据 |
|---|---|---:|---|
| 模型选择、忙态锁、失败回退、快速重选、20 次切换 | `E:\node\node.exe .codex/ui-model-smoke.cjs`；`E:\node\node.exe tests/machine-models.cjs` | 8/8；7/7，页面错误 0 | `data/ui-model-smoke-report.json`、`.codex/machine-models-report.json` |
| Haas 真实资源运行与切削 | `$env:BO_CNC_MODEL='haas-mill'; node tests/live-machining.cjs` | 10/10，页面错误 0 | `data/live-machining-report.json` |
| CAD 转换和缓存/损坏输入 | `E:\Python3\python.exe tools/cad_converter/test_convert_step.py` | 3/3 | `.codex/haas-calibration-conversion-tests.txt` |
| Haas 运行时网格、挂点、间隙 | `E:\node\node.exe .codex/inspect-haas-runtime.cjs` | 通过；81 meshes、117326 triangles、mountGap 0、stockTableGap 0 | `.codex/haas-runtime-inspection.json` |
| 配置损坏、GLB 读取失败、存储配额失败 | `$env:BO_CNC_URL='http://127.0.0.1:8766/'; E:\node\node.exe tests/model-resource-failure.cjs` | 3/3，页面错误 0；失败后保留原模型，成功切换但存储失败时保留切换并明确提示 | `.codex/model-resource-failure-report.json` |
| Haas 性能和重复切换 | `E:\node\node.exe .codex/haas-performance.cjs` | pass=true；20 次后 geometries 257、textures 3、errors 空 | `.codex/haas-performance.json` |
| NC 语义 | `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs` | 基线 81/81；扩展 20/20；合并 79/79（以各报告为准） | `verification.md`、测试输出 |

## 最终回归命令

以下命令在修复回滚和持久化异常分支后执行，并将退出码与摘要追加到根目录 `verification.md`：

```powershell
Set-Location -LiteralPath 'D:\CNC1'
node --check app.js
node --check nc.js
node --check program.js
node --check scene.js
node --check machine-models.js
node --check tests/ui.cjs
node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs
& 'E:\Python3\python.exe' -m py_compile desktop.py
$env:BO_CNC_URL = 'http://127.0.0.1:8766/'
node tests/ui.cjs
node tests/teaching.cjs
node tests/live-machining.cjs
node tests/machine-models.cjs
node tests/model-resource-failure.cjs
node tests/ui-flicker.cjs
node tests/cnc-scroll.cjs
node tests/independent-controls-smoke.cjs
& 'E:\Python3\python.exe' tests/ui_flicker_qt.py
& 'E:\Python3\python.exe' tests/cnc_scroll_flicker_qt.py
& 'E:\Python3\python.exe' tests/live_machining_qt.py
& 'E:\Python3\python.exe' desktop.py --quit-after 5
```

浏览器服务只用于本地回归；完成后关闭本轮启动的 PID。桌面启动测试若受当前 Windows 会话或 Qt WebEngine 环境影响，记录实际错误和退出码，不以进程退出 0 单独判定通过。

## 覆盖边界

测试覆盖正常切换、状态保持、运动锁、异步取消、资源异常、真实 Haas 切削、旧模型回归、窄屏、滚动和 Qt 桌面链。未覆盖物理机床碰撞认证、真实厂家行程和扬声器空气声；这些限制见 `.codex/machine-model-integration.md` 与 `verification.md`。

## 换刀动画与联动回归（2026-11-17）

| 范围 | 命令 | 结果 | 证据 |
|---|---|---:|---|
| NC 换刀语义 + 全套程序/边界 | `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs tests/tool-change.test.mjs` | **85/85，退出码 0** | `.codex/tool-change-node-tests.txt` |
| 浏览器换刀专项 | `$env:BO_CNC_URL='http://127.0.0.1:8767/'; node tests/tool-change.cjs` | **7/7，errors=0，退出码 0** | `data/tool-change-report.json` |
| 浏览器 UI | `$env:BO_CNC_URL='http://127.0.0.1:8767/'; node tests/ui.cjs` | **23/23，页面错误 0，退出码 0** | `data/ui-test-report.json` |
| 浏览器教学链 | `$env:BO_CNC_URL='http://127.0.0.1:8767/'; node tests/teaching.cjs` | **16/16，页面错误 0，退出码 0** | `data/teaching-verification.json` |
| 实时加工链 | `$env:BO_CNC_URL='http://127.0.0.1:8767/'; node tests/live-machining.cjs` | **9/9，页面错误 0，退出码 0** | `data/live-machining-report.json` |
| 模型/资源异常 | `node tests/machine-models.cjs`；`node tests/model-resource-failure.cjs` | **7/7；3/3，errors=0** | `.codex/machine-models-report.json`、`.codex/model-resource-failure-report.json` |
| 菜单/滚动稳定性 | `node tests/ui-flicker.cjs`；`node tests/cnc-scroll.cjs` | **120 次；80 帧，退出码均 0** | `data/ui-flicker-regression.json`、`data/cnc-scroll-browser-report.json` |
| 独立控制 | `node tests/independent-controls-smoke.cjs` | **铣/车均通过，退出码 0** | 命令输出 |

换刀专项观测到 retract/index/exchange/engage 四阶段；Haas 换刀前后真实去料高度场 FNV 散列保持 `75551:335918d1`；T5 侧栏/逻辑刀号/实际几何一致；T6 `physicalLength=40` mm 时刀尖 Z `50→10` mm，主轴接口保持不变。

## SinuTrain Workbench 静态反编译验证（2026-11-17）

本项是只读二进制分析，没有对应的项目单元/界面/功能测试套件。使用 ILSpy 导出和源码审查验证可读托管代码；未启动 SinuTrain，也未修改 Siemens 安装目录。

| 检查 | 命令或依据 | 结果 |
| --- | --- | --- |
| ILSpy 工具 | `dotnet tool install ilspycmd --version 8.2.0.7535 --tool-path .codex\tools`；`.codex\tools\ilspycmd.exe --version` | 安装和版本核验均退出码 0；版本 8.2.0.7535。最新 11.2.0 首次安装因 NuGet runner 元数据无效失败。 |
| 项目导出 | `ilspycmd -p --disable-updatecheck -r <Workbench目录> -o <输出目录> <程序集>`，共 8 个核心程序集 | 8 个 `net48` `.csproj`；2357 个文件，13,607,110 字节，目录为 `.codex/sinitrain-decompiled/`。 |
| 代码证据 | `SiTMachListControlVM.cs`、`SiTMachSettingsDlgProxy.cs`、`SiTMCPCommunication.cs`、`Resources.resx` | 证实机器启动命令路由、SINUMERIK 版本树填充、MCP 输入转发与 UI 显示的 840D sl 版本项。 |
| 五轴/换刀符号扫描 | `rg -n -i 'RTCP|TRAORI|CYCLE800|tool.?change|tool.?magazine|magazine|toolchanger|turret|five[- _]?axis|5[- _]?axis|kinematic|刀库|换刀' .codex\sinitrain-decompiled --glob '*.cs' --glob '*.resx'` | 无命中，rg 退出码 1（预期的空结果）。此结果仅限 8 个导出项目。 |

`sitcontroller.dll` 与 `frameapplication.dll` 为 mixed-mode；ILSpy 输出包含 NativeCppClass 壳、指针和 `Unsafe` 包装，不等于可编译的原生源代码。导出项目未构建成可运行的 Siemens 替代程序。详细文件级依据见 `.codex/sinitrain-triage.md` 和 `.codex/sinitrain-*-analysis.txt`。

## SINUMERIK / DMG75 五轴显示预览（2026-11-18）

| 范围 | 本地命令 | 结果 | 证据 |
|---|---|---:|---|
| Node 全套语义与边界回归 | `node --test tests/*.test.mjs` | **92/92，退出码 0** | 控制台 TAP 输出；包含 `tests/sinumerik.test.mjs` |
| 五轴入口、换刀与 A/C 浏览器联动 | `node tests/sinumerik-five-axis.cjs` | **3/3，errors=0，退出码 0** | `.codex/sinumerik-five-axis-report.json` |
| 既有机床模型切换回归 | `node tests/machine-models.cjs` | **7/7，errors=0，退出码 0** | `.codex/machine-models-report.json` |

刀轴向量复核后，`sinumerik.js` 改为调用 `dmg75-kinematics.js` 的 `toolAxisFromDmg75()`；单元断言比较轨迹点与同一运动学函数的结果。修改后 Node 92/92 和五轴浏览器 3/3 再次通过。模型切换测试在本次刀轴修正前已通过 7/7；该改动不涉及模型交换逻辑。

验证范围是应用内显示链和已实现的 NC 子集。A/C 轴心、方向、行程未由厂家资料确认；`TRAORI`、`CYCLE800` 与 TCP/RTCP 坐标转换明确未实现。因此通过项不等于 SinuTrain 内核复现、实机 NC 认证或碰撞认证。六刀例程依赖仿真初态为 T1；当前应用默认初始装刀为 T1。

## 2026-11-19　DMU 75 与 840D 总装重建（Codex）

从指定 NX PRT 的实际装配实例重新导出几何，由 assembly.json 绑定 Y→X→Z→主轴、A→C 和圆弧门。原 21 槽属于误认，当前控制器逻辑刀表 T1–T32。系统入口已换为 SINUMERIK 840D sl 操作区和原生 MPF 演示。五轴几何验证使用实际顶点，详见 verification.md 中本次验收。
node --test tests/*.test.mjs 95/95。五轴浏览器 5/5，检查图见 screenshots/dmu75-*.png。node tests/sinumerik-operator.cjs 通过。PySide6 配合 tests/dmu75_qt.py 载入 428463 个三角面并显示五个实际位置。实时加工 9/9 与模型切换 7/7 通过。

## 2026-11-19 五轴 SINUMERIK Operate 面板校正

执行者 Codex。原面板使用 FANUC 固定页签和 EDIT 方式，新面板按本机 SinuTrain 实例区分 Operate 屏幕、OP 键盘和 MCP。对照来源和版本见 `.codex/operate-reference.md`。

| 实际运行的本地检查 | 结果 |
| --- | --- |
| `node --test tests/*.test.mjs` | 95/95，退出码 0。 |
| `node tests/sinumerik-operator.cjs` | 已验证 8 个横向及 8 个纵向软键、五轴逐轴 REF、A/C 点动、MDA 多行停止续行、目录选 MPF 后按 CYCLE START、切回 FANUC 和模型不可用时禁止运动。1500×950 能同屏启动，460 像素窗口无横向溢出。 |
| `node tests/operate-program-memory.cjs` | MDA 切至 X6 Y0 Z−2，864 个网格顶点已去料，切深 2 mm。RESET 和选另一程序后测量一致，页面重载恢复 KEEP_STOCK.MPF 与目录，脚本异常 0。 |
| `node tests/operate-editor.cjs` | F10 进入菜单，编辑保存 MPF、打开参数区并返回机床区通过，页面异常 0。 |
| `node tests/sinumerik-five-axis.cjs` | 5/5，页面错误 0。连续六次 M6 结束回到 T1。A/C 姿态、刀尖挂接、舱门和台面联动正常。 |
| `node tests/teaching.cjs` | FANUC 铣、车示教 16/16，退出码 0。 |
| `E:/Python3/python.exe -X utf8 tests/dmu75_qt.py http://127.0.0.1:8772/` | Qt WebEngine 退出码 0。五轴、8+8 个软键、主程序选中、AUTO 待启动，WebGL 正常。主轴挂接间距 0，网格 428463 个三角面。 |
| 补充面板操作 | 已实际用 F10、F4、Shift+F2 选程序，再用 MCP 启动和停止。A 轴 0.01° 增量点动和冷却开关通过。 |

## 2026-11-19 提示链与 PDF 复核

`node tests/operate-guidance.cjs`：19 项通过，覆盖电源、急停、复位、伺服、逐轴回参考、模式、门锁、MDA、编译报警、暂停续行、参数和编辑锁定；浏览器异常 0。`node --test tests/*.test.mjs`：95/95。干净端口 8775 的 `sinumerik-operator.cjs`、`sinumerik-five-axis.cjs`、`operate-editor.cjs` 和 `tests/dmu75_qt.py` 均通过。PDF 页码与语义对应关系记录于 `.codex/operate-manual-check.md`。

原机 OEM 键位、PLC 和回参考方向待 DMG MORI 资料确认。本仿真各轴使用正方向键触发参考序列。证据位于 `screenshots/840d-operate-dmu75.png`、`.codex/operate-operator-report.json`、`.codex/operate-program-memory.json`、`.codex/operate-editor-report.json` 和 `.codex/sinumerik-five-axis-report.json`。


## 2026-11-19 三系统刀表和 R50（Codex）

- `node --test tests/*.test.mjs` 共 96 项通过，含非固定刀号的球头/平底切换（tool-demo-node.tap）。
- 本机浏览器 `tests/ui.cjs` 23/23、`tests/teaching.cjs` 16/16、`tests/sinumerik-five-axis.cjs` 5/5。分别覆盖原操作、FANUC 的对刀/刀补和 DMU 总装/六次 M6。
- `tests/tool-library-r50.cjs` 通过可见刀表、机床主轴按键和项目入口进行验收。选择 AIR 时临时把 T2 改为 R4 确认启动受阻并提示修正为 R3；修正后同一程序可运行。用同一插补器的加速帧时钟跑至 M30，同时记录真实刀位、转子与刀柄角度、去料顶点。详细数据见 tool-library-r50.json。

桌面专项 `E:/Python3/python.exe -X utf8 tests/dmu75_qt.py http://127.0.0.1:8789/` 通过，实际输出见 tool-demo-qt.log，退出 0。

## 2026-11-19 稀疏体素内核回归

- `node --test tests/sparse-voxel.test.mjs`：5/5，覆盖 box/圆柱毛坯、平底/球/圆角/锥球刀、A/C 插值、局部脏块、末端包围盒和 reset 重放。
- `node --test tests/*.test.mjs`：109/109，退出码 0。
- `node tests/impeller-simulation.cjs`：完整叶轮 124 工步至 M30，756 虚拟帧，页面错误 0；1 mm 体素去除 1,167,326 mm³，侧切倒扣样例 420 mm³，回退/重放一致。
- `node tests/sparse-voxel.bench.mjs`：当前锥球末端包络修正后 120 段倾斜扫掠去除 166,798 个体素、840 个采样，141 个脏块；历史优化对照见 `.codex/sparse-voxel-benchmark.json`。
- `E:/Python3/python.exe tests/impeller_qt.py http://127.0.0.1:8806/`：退出码 0；完整工作区 287,765 点、1 mm 体素、WebGL 有效。测试结束关闭 8806 监听。

## 2026-11-19 严格游标同步最终复测

| 检查 | 结果 |
|---|---|
| `node tests/voxel-realtime.cjs` | 最新严格显示报告 `.codex/voxel-sync-delivery-report.json` 无页面错误；`maxTipErrorMm=0`、`peakPendingSegments=0`、`peakDirtyChunks=5`。6/6 改变分块实际绘制且不透明；暂停后 removed/displayed 均为 2,706，`meshPending=0`。 |
| `node --test tests/*.test.mjs` | 全量 119/119 通过，退出码 0；完整 TAP 输出 `.codex/voxel-sync-volume-node.tap`。 |
| 体素体积校验 | 专项 12/12 通过；从局部更新后组合的可见网格执行有向体积积分，并与内核占用及去料量独立比对。结果包含于 `.codex/voxel-sync-volume-node.tap`。 |
| 实播性能 | 帧间隔 p95 20.9 ms、最大 118 ms；CPU p95 4.7 ms、切削 p95 4.3 ms、网格 p95 3.1 ms、render p95 7.0 ms。最大间隔及 6 个缓冲长任务的因果关系未确定。 |
| GPU 能力探测 | `.codex/voxel-qt-gpu-capability.json`：WebGL2 可用，AMD Radeon D3D11；WebGPU 默认及高性能适配器均不可用。 |

最终版本完整叶轮快进报告 `.codex/impeller-sync-delivery.json`，退出码 0。287,765 点、18,025 个虚拟帧，M30 时显示和内核去料均为 1,167,326 mm³，剩余 682,610 个体素，切削与网格队列均清空。A90/C90 侧切 420 mm³，回退及重放网格签名精确一致。叶轮界面功能验收也通过，验证了大型程序准备期间 CYCLE STOP 可取消，报告为 `.codex/impeller-interface-report.json`。通用 UI 23/23 通过，刀尖与工件同步由上表的专项覆盖。

桌面宿主运行 `E:/Python3/python.exe -X utf8 tests/impeller_qt.py http://127.0.0.1:8822/` 退出码 0。真实 Qt 窗口载入全部 287,765 点，WebGL 正常，初始圆柱体素与网格均就绪。输出见 `.codex/voxel-sync-qt.log`。完整程序的运行验收使用浏览器，Qt 用例覆盖载入与初始表面。

对照运行 `node tests/sparse-voxel.bench.mjs .codex/sparse-voxel.pre-optimization-20261119.js` 退出码 0。1 mm 圆柱毛坯优化前后均去除 166,798 个体素，整块占用 SHA-256 一致。当前耗时 237.6 ms，基线 234.0 ms，未观察到该代表性扫掠计算加速。报告位于 `.codex/voxel-sync-kernel-benchmark.json`。卡顿修复集中在长程序准备、刀路绘制和局部表面提交。

## 2026-11-19 体素实时性复核

| 检查 | 本轮结果 |
| --- | --- |
| `node --check sparse-voxel.js` | 通过。 |
| `node --check tests/impeller-simulation.cjs` | 通过。 |
| `node --test tests/sparse-voxel.test.mjs` | 9/9 通过；核对六面外法线、内部完整块省略和 10×9×11 非整块边界面积。 |
| `node --test tests/*.test.mjs` | 收尾复跑 **114/114**，退出码 0；体素专项 10/10。 |
| `node tests/ui.cjs` | 23/23 通过，页面异常和控制台错误均为 0，退出码 0。并发压力期间首轮浏览器上下文重置，隔离复跑通过。 |
| `node tests/voxel-realtime.cjs` | AMD Radeon D3D11；最新实播 `.codex/voxel-optimized-v6-report.json` 有 2,109 样本，帧间隔 p95 12.2 ms、切削 p95 3.8 ms、网格更新 p95 2.7 ms、绘制 p95 6.9 ms；峰值 pendingSegments=0、dirtyChunks=4。仍观测到 7 个长任务（66–1,186 ms）和 478.7 ms 最大帧间隔，PerformanceObserver 归因是 self/unknown，未证明由体素切削引起。暂停去除 2,747 mm³ 且网格追平。 |
| `node tests/impeller-simulation.cjs` | 最新完整报告记录 287,765 点到 M30、17,898 个快进虚拟帧；去除 1,167,326 mm³、保留 682,610 体素，A/C 最终回零。A90/C90 倒扣侧切去除 420 mm³，回退/重放一致。报告 `.codex/impeller-simulation-report.json`。 |

## 2026-11-19 原始预成形毛坯与 CUDA（Codex）

| 本地检查 | 结果与原始输出 |
| --- | --- |
| `node --check` 与 `python -m py_compile` | 相关前端模块、桌面宿主、CUDA 服务和 CAD 转换脚本通过。 |
| `node --test tests/*.test.mjs` | 125/125，退出码 0，`.codex/voxel-preform-all-tests.tap`。取消扩刀后，原先按膨胀量设计的外切测试改为断言相切保留、真实内部相交去料。 |
| `node --test tests/voxel-cuda.test.mjs` | 2/2，退出码 0，`.codex/voxel-cuda-dedicated-final.tap`。四种刀具和真实 AP238 T7 的 CPU/CUDA 占用逐块相同。 |
| `node tests/impeller-simulation.cjs` | 退出码 0，`.codex/impeller-preform-final-full.json`。124 工步至 M30，顶部 96 点全部为空，CAD 坐标与倒扣回放断言通过。首轮使用 rAF 等待时遇到页面初始化超时，换成 100 ms 轮询后通过。 |
| `node tests/voxel-realtime.cjs` | 退出码 0，`.codex/voxel-preform-cuda-final-report.json`。0.50 mm 实播与可见网格同步，时间轴回退、继续与故障回落一致。 |
| `node tests/ui.cjs` | 23 项均通过，`.codex/preform-ui-regression.log`。 |
| `node tests/impeller-interface.cjs`、`node tests/impeller-workspace.cjs` | 均退出 0，`.codex/impeller-interface-report.json`、`.codex/impeller-preform-workspace-final.log`。 |
| `python tests/impeller_qt.py`、`python tests/voxel_cuda_qt.py` | 均退出 0，`.codex/impeller-qt-report.json`、`.codex/voxel-cuda-qt.json`。RTX 3070 Laptop 完成 12 批计算，提交刀路游标与 37,777 个去除体素。 |
| 逐步复算 T8 刀杆干涉 | `.codex/impeller-contact-after-sweep.json`。四个可疑工步共检查 47,416 个姿态，未发现深入所建模刀杆 0.5 mm 以上的剩余体素中心。 |

## 2026-11-20 五轴生命周期、检查点与 GPU 回归

执行者：Codex。所有测试在本机运行；CUDA 目标为 NVIDIA GeForce RTX 3070 Laptop GPU。详细浏览器断言及逐项状态见 `.codex/voxel-lifecycle-report.json` 和 `.codex/voxel-lifecycle-run.log`；CUDA admission/性能证据见 `.codex/stable-cuda-scene.tap`、`.codex/stable-cuda-admission.tap`；桌面实际叶轮提交见 `.codex/voxel-cuda-qt.json`。

| 检查 | 结果 |
| --- | --- |
| JS 语法 | `node --check app.js scene.js sparse-voxel.js voxel-gpu.js`，退出码 0。 |
| 全量 Node | `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1`，131/131 通过，0 失败/跳过。无 CUDA endpoint 时的基础全量为 128 通过、3 CUDA 用例跳过。 |
| 稀疏材料快照 | `node --test tests/sparse-voxel.test.mjs`，18/18。往返、变化块脏标记、基准签名/计数/坐标/位图拒绝无副作用、预校验隔离通过。 |
| CUDA 专项 | `BO_CNC_URL=http://127.0.0.1:8875/ node --test tests/voxel-cuda.test.mjs`，5/5；覆盖 CPU 接续/恢复 CUDA、迟到响应取消、刀型和边界一致性、并发 admission、AP238 T7 性能。 |
| 浏览器生命周期 | `BO_CNC_URL=http://127.0.0.1:10979/ node tests/voxel-lifecycle.cjs`，9 个 PASS、页面错误 0：在途 CUDA 暂停/复位、暂停 M6、交换阶段检查点、错误材料版本事务拒绝、待发布网格保存、429 降级恢复、继续 M30 终态哈希一致。 |
| Edge 通用 UI | `node tests/ui.cjs`，23/23；布局视口与控制台检查通过。 |
| 车铣换刀 | `node tests/tool-change.cjs`，7/7；原铣床与 Haas 分阶段换刀、暂停继续、复位和实际刀长通过。 |
| 叶轮工作区 | `node tests/impeller-workspace.cjs`，退出码 0；普通/超大同名 MPF、会话目录导出、本地配额失败恢复和五种 T 字语法通过。检查点引入后，测试在编辑 program.text/name 的非断点工作区中显式删除继承的 checkpoint；直接修改 NC 内容时保留旧检查点应被签名校验拒绝。 |
| Qt 本地实播 | `python tests/voxel_cuda_qt.py http://127.0.0.1:10979/`，报告 `passed=true`，0.50 mm 原始叶轮、11 批 RTX CUDA、37,777 个已显示去除体素（4,722.125 mm³），耗时约 1.66 s，切削/网格/GPU pending 均为 0。 |
| RTX 性能与数值一致性 | 576 段 T7、0.50 mm：串行全量实测 CPU 432.388 ms，GPU 212.660 ms，约 2.03 倍；CPU 与 CUDA 占用 SHA-256 均为 `f6aec3bdde50087e07b9d9eaaecfb791a17debb63eb6d1ced3280d9006d0131a`，去除 73,488 体素。8 个并发 CUDA 请求观察到 1 个 accepted、7 个 HTTP 429；下一批成功。 |
| 暂态测试失败及复核 | 全量 Node 与 CUDA endpoint 并行时，CUDA 压力断言偶发未观察到 accepted 请求。单独 CUDA 专项 5/5，并以 `--test-concurrency=1` 复跑全量 131/131；保留并行时序失败记录，不把它报告为通过。 |

本轮不声称完成 OCCT B-Rep 布尔运算，也未测出 GPU 加速 Three.js 网格生成；CUDA 仅负责体素扫掠掩码计算。`.5 mm` 离散体素仍有阶梯误差，后续 B-Rep 应作为新材料后端接入版本化材料状态协议。

## 2026-11-20 追赶批次用例修正与最终复跑

执行者：Codex。追赶批次单测首轮使用的测试刀具包络在 24 段时产生 747,558 个候选体素，低于生产代码 750,000 的 CUDA 提交门槛，因而按设计走 CPU 时间预算并只推进到 0.04。将该测试夹具调整为半径 8 mm、有效刃长 18 mm，使首批明确进入 CUDA；生产实现未改动。

| 检查 | 结果 |
| --- | --- |
| CUDA 全量 Node | `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1`，132/132 通过，0 失败/跳过。追赶批次 24 段首批和 96 段追赶批次均通过；CUDA/CPU 占用一致性通过。 |
| CUDA 专项 | `BO_CNC_URL=http://127.0.0.1:8875/ node --test tests/voxel-cuda.test.mjs`，6/6 通过；576 段、0.50 mm T7 样本 CPU 448.494 ms、CUDA 213.488 ms，约 2.10 倍，73,488 体素占用哈希 `f6aec3bdde50087e07b9d9eaaecfb791a17debb63eb6d1ced3280d9006d0131a` 相同；四路并发为 1 accepted、3 个 HTTP 429。详见 `.codex/full-node-cuda-20261120-final.tap`。 |
| 浏览器生命周期 | `BO_CNC_URL=http://127.0.0.1:8875/ node tests/voxel-lifecycle.cjs`，9 项通过；覆盖在途 CUDA 停止/复位、M6 检查点、429 CPU 接续、损坏材料拒绝及 M30 恢复。 |
| 串行浏览器专项 | `node tests/ui.cjs` 23/23、`node tests/tool-change.cjs` 7/7、`node tests/impeller-workspace.cjs` 退出码 0。浏览器专项按串行执行，避免共享页面存储造成环境争用。 |

本次仍只验证稀疏体素材料差集和 CUDA 扫掠掩码；Three.js 局部表面网格由 CPU 派生，OCCT B-Rep 精确布尔未在本轮实现。

## 2026-11-21 体素精度与平滑显示复验（Codex）

默认稀疏体素设置为 0.50 mm、32³ 分块；仅迁移旧版默认值，用户自定义和工作区显式的 1 mm 设置保持不变。平滑显示由相邻体素占用密度生成并缓存显示法线，只影响光照，不改变占用、去料统计、网格顶点/索引或材料检查点。网格材质降低金属反光并加深底色。

| 检查 | 结果 |
| --- | --- |
| JS 语法 | `node --check` 对 `app.js`、`scene.js`、`sparse-voxel.js` 及三份相关测试文件 6/6 通过。 |
| 稀疏体素专项 | `node --test tests/sparse-voxel.test.mjs`，19/19 通过；完整输出 `.codex/voxel-display-sparse-voxel.tap`，包含平滑法线跨分块连续、单位长度和材料几何保持不变断言。 |
| 全量 Node 与 CUDA | `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1`，133/133 通过，0 失败/跳过；完整输出 `.codex/voxel-display-full-node.tap`。 |
| RTX 数值一致性与性能 | RTX 3070 Laptop、0.50 mm、576 段 T7：CPU 442.920 ms，CUDA 211.398 ms，约 2.10 倍；均去除 73,488 个体素，占用 SHA-256 完全一致（`f6aec3bdde50087e07b9d9eaaecfb791a17debb63eb6d1ced3280d9006d0131a`）。 |
| 浏览器与程序回归 | UI 23/23、生命周期 9/9、换刀 7/7、叶轮工作区通过；完整叶轮报告 `.codex/impeller-simulation-report.json` 到达 100% / M30，287,765 点、18,028 帧、去除 393,768 mm³。它使用工作区明确保存的 1 mm 设置。 |
| 几何/显示基准 | AP238 原毛坯在 0.50 mm 体素下约 812,732.75 mm³，对照 CAD 812,647.703 mm³，差约 0.0105%；27 块平滑网格中位生成耗时 9.807 → 10.531 ms，增加约 7.38%。效果截图为 `screenshots/impeller-voxel-stock-05mm.png`。 |

保留边界：材料仍是有限分辨率稀疏体素，0.50 mm 轮廓仍会有可见离散阶梯；平滑法线不移动网格顶点。CUDA 加速刀具扫掠掩码，Three.js 局部网格重建仍在 CPU；本轮未实现或声称实现 OCCT B-Rep。

## 2026-11-21 五轴原生编程语义本地回归（Codex）

| 检查 | 观测结果 |
| --- | --- |
| `node --test --test-reporter=spec tests/*.test.mjs` | 174 项：171 通过，0 失败，3 个依赖专用 CUDA 服务的既有测试跳过；退出 0。包含 168 行真实变量语句、原始点钻参数和 CUT3DC 轮廓、中文名称匹配和精确停。 |
| `node tests/sinumerik-native.cjs` | 原生 CYCLE82/83/84 实播。主轴倍率 50% 且进给倍率 200% 时，攻丝显示 300 rpm，8 mm 同步进刀约 1.45 秒，未产生错误去料。`sinumerik-native-report.json`。 |
| `node tests/five-axis-transforms.cjs` | 6 项通过、退出 0：TCP 实际刀尖、去除 1,101 个体素、倾斜平面、断点恢复。`five-axis-transforms-browser.json`。 |
| `node tests/rabbit-workspace.cjs` | 退出 0：560,043 段预检、48 道工序、点钻 8/深钻 68 体素、换刀四阶段、A/C 联动。无浏览器错误。`rabbit-workspace-browser.json`。 |
| `node tests/sinumerik-native-workspace.cjs` | 退出 0：原文件 GBK 导入、缺原点提示、面板原点编辑、中文 MSG、保存/刷新/恢复断点并到 M30。实播去除 618 个体素，页面错误 0。`sinumerik-native-workspace-report.json`。 |

测试边界：没有实机轴和刀沿校准值；没有验证原始玉兔全程加工。攻丝验证同步动作，未建立牙形；高速轮廓处理采用有界近似。原件 SHA-256 为 `5FB9ED4A345E53124772C9238CF0B269B6B70A1834787251E5B47AA47CB1D61F`。

## 2026-11-21 Surface Nets 显示重建复验（Codex）

玉兔适配复验另见 `verification.md` 的同名章节；输出日志 `.codex/rabbit-node.tap`，浏览器实测 `.codex/rabbit-workspace-browser.json`。最终工件工作区 SHA-256：`8c0e2ddfcf307e8b15305e7a74d090e990f23a1c379278a923390e12873f0b80`。

平滑显示现已从“只平滑法线”改为 Three.js Surface Nets 曲面重建；切削真值仍是稀疏体素占用。分块接缝、外法线、切削面着色、薄壁/窄槽和对角邻块更新由专项测试覆盖，体素统计、CUDA 掩码和检查点不依赖显示曲面。

| 检查 | 结果 |
| --- | --- |
| 稀疏体素专项 | `node --test tests/sparse-voxel.test.mjs`，21/21 通过；原始输出 `.codex/voxel-surface-net-sparse.tap`。 |
| 串行全量 Node/CUDA | `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1`，135/135 通过；原始输出 `.codex/voxel-surface-net-full-node.tap`。 |
| 0.50 mm 浏览器实播 | AMD Radeon WebGL 视图：帧间隔 P95 13.8 ms、绘制 P95 6.6 ms，最大帧间隔 104.2 ms；该报告后端为 CPU，RTX 没有参与此视图。报告 `.codex/voxel-surface-net-05mm-realtime-report.json`。 |
| 曲面构建 | AP238 0.50 mm 预成形毛坯初始网格约 671,612 个三角形；Surface Nets 冷构建约 982 ms，对照原体素表面网格约 754 ms，三角面数约为 3.9 倍。此数据是 CPU 网格构建，不等同于端到端帧耗。 |

显示验收限制：0.50 mm 浏览器实播只到约 0.08% 刀路进度，截图 `screenshots/voxel-surface-net-05mm-realtime.png` 不是完工叶轮；尚无完工件在 0.50 mm 下的外观验收。因此不能据此声称模型观感已解决。截图呈现的条纹/台阶仍需要修正或替换显示路径。近期可先将脏块重建移出主线程并做带锁边约束的网格简化；它能减少卡顿和绘制量，但不会增加几何信息。后续更值得评估的是保留稀疏体素为材料真值，使用 GPU 体素场光线投射与窄带距离场法线直接显示，避免 CPU 逐块三角化。CUDA 只覆盖现有扫掠掩码计算，不会自动加速 Three.js 网格或绘制。

## 2026-11-23 DMU 75 仿真默认 SUPA 原点验证（Codex）

- `node --check app.js`、`node --check dmg75-kinematics.js`、`node --check operate-panel.js` 通过。`node --test tests/sinumerik-native-semantics.test.mjs tests/sinumerik-rabbit-native.test.mjs tests/sinumerik.test.mjs tests/sinumerik-tool-edges.test.mjs` 32 项通过，退出 0。
- 用 `desktop.QuietHandler` 在 `127.0.0.1:18976` 提供本地应用。`node tests/sinumerik-native-workspace.cjs` 退出 0，页面错误 0。确认原件越过第 31 行 SUPA 后提示第 32 行缺 D14，面板手动保存和恢复默认正常，CAD 校验含 96 场景单位换刀抬升，断点恢复并运行至 M30，共去除 618 个体素。报告 `.codex/sinumerik-native-workspace-report.json`。

## 2026-11-23 通用仿真系统首批实现验证（Codex）

| 验证 | 实际结果 | 证据 |
| --- | --- | --- |
| 机床配置与运动学注入单测 | 9/9 通过，退出 0 | `node --test tests/machine-definition.test.mjs tests/sinumerik-machine-profile.test.mjs` |
| 串行全量 Node | 184 项，181 通过、0 失败、3 跳过 | `node --test --test-concurrency=1 tests\*.test.mjs`；输出 `.codex/general-phase1-full-node.tap` |
| JavaScript 语法检查 | `app.js`、`sinumerik.js`、`dmg75-kinematics.js`、`machine-models.js` 均通过 | `node --check` |
| Python 语法编译 | 退出 0 | `E:\Python3\python.exe -m py_compile desktop.py` |
| 浏览器机型切换 | 7/7 通过，页面错误 0；20 次往返切换的预热后几何数量稳定 | `node tests\machine-models.cjs`；报告 `.codex/machine-models-report.json` |
| 840D 面板运行 | 退出 0；主轴倍率、进给倍率、同步攻丝和运行时间检查通过 | `node tests\sinumerik-native.cjs`；报告 `.codex/sinumerik-native-report.json` |
| 840D 保存恢复 | 退出 0；原点提示、工作区保存/恢复、断点执行及去料通过 | `node tests\sinumerik-native-workspace.cjs`；报告 `.codex/sinumerik-native-workspace-report.json` |

首次将机型切换测试与两个浏览器任务并行运行时，几何计数从 176 变为 257，单次失败。随后确认计数增长来自 Haas 模型首次实际渲染时 WebGL 上传 81 个几何体，后续切换稳定。测试已等待两个动画帧后读取基线，并以独立浏览器复验 7/7。三项 CUDA 专用跳过没有作为 GPU 通过结果。

## 2026-11-23 通用化、材料扫掠与碰撞回归（Codex）

上一批串行 Node 为 192 项，189 通过、0 失败、3 CUDA 专用项跳过。浏览器机床切换 7/7、五轴变换 6/6、通用 UI 23 项、碰撞报警及断点重开后 RESET 通过。玉兔 560117 行解码、560043 段准备成功，播放在第 953 行停止。原始输出见 `.codex/general-phase2-full-node.tap`、`.codex/rabbit-workspace-browser.json`、`.codex/tool-collision-browser-report.json`。

本批对长槽和旋转长刃先运行失败用例（实际仍有材料），修正后用解析内外点复验。接入本机服务的串行全量 204/204 全过，含 RTX 3070 Laptop GPU 的三项硬件测试，详见 `.codex/general-phase3-full-node.tap`。840D 专项 55/55 和机型结构专项 12/12 通过。五轴浏览器 5/5 验证总装关节、主轴挂接、舱门及六次换刀，见 `.codex/sinumerik-five-axis-report.json`。同一台机床、刀具及毛坯的三档玉兔精度验证见 `.codex/rabbit-collision-precision.md`。

攻丝测试此前以跨边界的两个渲染帧计时，曾出现 1.340 s、1.361 s 未过 1.4 s 门槛，独立重跑亦曾测得 1.479 s 通过。实测帧可能遗漏段首或把段后的余时算入另一段。现用运行时刀轨中同步段的实际索引及同段内两帧进度测整段速度，并分别核对逻辑时间和墙钟。50% 主轴倍率、300 rpm、8 mm 同步进刀的逻辑时长 1.600 s。另以固定帧时钟检查 G4 S 在 50%、0% 的进度和 G4 F 的独立计时。见 `.codex/sinumerik-native-report.json`。

## 2026-11-23 接续专项验证（Codex）

| 验证 | 命令/方法 | 结果 |
| --- | --- | --- |
| 840D AR 几何与源诊断 | `node --test tests/sinumerik-arcs.test.mjs tests/sinumerik-syntax.test.mjs tests/sinumerik-capabilities.test.mjs` | 22/22。手册示例的终点与圆心输入得到同一终点/弧长且下一段连续；G17/G18/G19 的 G2/G3 270° 英制长弧；非法/冲突写法产生源行诊断。记录 `.codex/resume-arcs.tap`。 |
| 840D 加工材料实播 | `node tests/sinumerik-arc-stock.cjs` | 退出 0。AR 90° 实际 AUTO 弧上探点从实体变为空，弦中点仍实体；程序到末段，去除 1,563 格，无报警。详见 `.codex/840d-arc-stock.json`。 |
| 全量 Node | `node --test --test-concurrency=1 tests/*.test.mjs`，CUDA 8914 服务在线 | `.codex/resume-final-node.tap`：246 通过、0 失败、0 跳过，41.32 s；含 GPU CPU/CUDA 等价专项。 |
| 自定义 STL Node | `node --test tests/custom-stock.test.mjs tests/sparse-voxel.test.mjs`；按项目 OCCT 条件单独补验 | 核心记录 `.codex/custom-stock-core-resume.tap` 42 通过、0 失败、1 条件跳过；安装项目内 OCCT 后，`.codex/custom-stock-occt-resume.tap` 1/1 通过。覆盖闭合/内腔、壳向错误、文本/BOM、分块断点、不同原毛坯拒绝与复位。 |
| 自定义 STL 浏览器事务 | `node tests/custom-stock-browser.cjs`，8914/Edge；真实文件输入及下载 | `custom-stock-browser-report.json` 通过，页面错误 0。NC 切除 220 格；RESET 不复原材料；坏 STL 及无材料的 4 mm 导入均保留程序/旧快照/旧网格；五轴导出工作区在独立页重开后逐块材料检查点一致（220 格）；工作区跨切至 mill 导出重开为 box 与 `mill-original`，不带 STL。 |
| 三轴夹具几何 | 碰撞单测、固定种子 50,000 个解析/数值扫掠对照 | 单测 11/11；两种算法均检出 3,621/50,000 接触，首次接触参数最大差约 6.67e-16。原角部 0.427847 mm 净空误报消失；详情 `.codex/resume-collision-verification.md`。 |
| 三轴剩余毛坯 | Edge 原铣床与 Haas 暂停姿态面板、偏心方坯及 Ø40 圆坯 | 两机型各 7 个业务结果通过：开槽前显示刀杆/刀柄重叠；切槽后槽内净空，槽壁与圆柱实体边沿仍可查；圆坯外侧不误报。不是连续运行停机检测。 |
| 自定义 STL 弧加工样例 | 真实项目按钮「DMU 75 · L 形毛坯圆弧加工」，REF 后逐段 AUTO 到 M30 | `.codex/DMU75_STL_AR_DEMO-browser.json`：0.25 mm、2,976 体素/46.5 mm³、0 报警。弧顶空、弦内探点仍实、原凹口仍空；独立双截图通过 PNG 解码，画面经目视复核。 |
| 桌面真实导入/另存 | `E:\Python3\python.exe -X utf8 tests/qt_files.py`，隔离 WebEngine 目录、真实 Qt 对话框 | `.codex/qt-files-resume.log/json` 6/6。BOM 与 GB18030 中文 NC 导入；NC 57 字节、工作区 11,063 字节与序列化结果逐字节相同；覆盖、取消、路径不可写反馈符合终态。未使用用户 `data/web-storage`。 |
| 既有浏览器回归 | `sinumerik-arc-stock`、`machine-models`、`teaching`、`live-machining`、`ui-flicker`、`cnc-scroll`、`independent-controls-smoke`、`ui` | `.codex/resume-checks.json` 汇总实际退出码；UI 23/23、错误 0。第一轮 UI 未起 8765，连接失败，已启动测试服务后重跑，不使用首次结果作为通过。 |

受影响源码语法检查：`node --check app.js scene.js sinumerik.js sinumerik-syntax.js tests/sinumerik-arc-stock.cjs` 与 `E:\Python3\python.exe -m py_compile desktop.py tests/qt_files.py` 均退出 0。8765 为本轮临时 UI 服务，验证结束已 Ctrl-C 关闭；8914 为任务开始前已有服务，本轮仅核对使用，未关闭。

## 2026-11-23 碰撞候选顺序及短段扫掠补验（Codex）

| 验证 | 方法 | 结果 |
| --- | --- | --- |
| 碰撞与机型配置单测 | `node --test tests/tool-collision.test.mjs tests/machine-definition.test.mjs` | 21/21 通过。包含真实稀疏体素短线段：起终点静态净空、中间角部擦碰触发候选；两个 XY 坐标同向平移 0.5 mm 后净空。旧的零扫掠余量逻辑会按预期漏报。 |
| 三轴工件/夹具顺序 | `node tests/mill-stock-clearance-browser.cjs`，Edge、本地 8914 | 退出码 0，错误 0。原铣床和 Haas 各 7 个运行/业务结果；AUTO 毛坯先于后置夹具时报告 0.123333，MDI 前置夹具先于毛坯时报告 0.037833。四个新增报警场景均在段首停止。 |
| 预测事务完整性 | 同一浏览器报告 | 四个新增碰撞用例的高度场 SHA-256、去料计数和最大切深前后相同；RESET 保持停机锁语义。详细位置和材料哈希见 `.codex/mill-stock-fixture-order-browser-report.json`。 |
| 受影响 JavaScript 语法 | `node --check scene.js tool-collision.js app.js machine-models.js tests/tool-collision.test.mjs tests/mill-stock-clearance-browser.cjs` | 全部退出码 0。 |
| 串行全量 Node/CUDA | `BO_CNC_URL=http://127.0.0.1:8914/ node --test --test-concurrency=1 tests/*.test.mjs` | `.codex/collision-order-full-node.tap`：248 项，247 通过、0 失败、1 跳过。CUDA 服务在 RTX 3070 Laptop 上通过。离线 OCCT 实体差集因未配置 `BO_CNC_OCP_PYTHON` 条件跳过；非碰撞的可选内核专项未作为本批通过项。 |

碰撞接触仍为高度场/体素采样候选；DMU 半步余量是保守扩张，近净空几何可能被标为候选。三轴毛坯 fraction 以样本位置量化，因此与解析夹具接触落在同一采样区间时无法证明连续时间上的严格先后。未覆盖门、卡盘、主轴箱和整机连续碰撞。


## 2026-11-24 既有 DMU CAD 检查性能复核（Codex）

只读读取 `.codex/cad-interference-browser-report.json`：70 对主轴/转台/夹具；无 AABB 候选姿态约 0.2 ms，热碰撞姿态约 45.4–61.4 ms，首次建 14 棵 BVH 约 83.9 ms。A90/Y80/Z-20 检出主轴与转台三角面接触。此报告是当前姿态人工检查，不是 AUTO/MDI 实测；本次没有运行或覆写该浏览器报告。

## 2026-11-24 连续碰撞最终回归（Codex）

| 验证 | 方法 | 结果 |
| --- | --- | --- |
| 碰撞与机型配置单测 | `node --test tests/tool-collision.test.mjs tests/machine-definition.test.mjs` | 本次重跑退出码 0，22/22 通过。 |
| 三轴工件/夹具浏览器业务 | Edge 报告 `.codex/mill-stock-fixture-order-browser-report.json` | 报告 `pass=true`、页面错误 0，原铣床和 Haas 共 14 项；AUTO 毛坯先、MDI 夹具先的候选顺序及报警前后材料状态均已覆盖。 |
| 串行全量 Node/CUDA | 最终日志 `.codex/collision-order-final-node.tap` | 249 项，248 通过、0 失败、1 跳过；RTX 3070 CUDA 专项通过。跳过项为未配置 `BO_CNC_OCP_PYTHON` 时的离线 OCCT 实体差集用例。 |
| 结构化记录 | Node JSON 解析 `.codex/context-scan.json`、问题记录 5/6 与浏览器报告 | 均可解析；报告含两机型、14 项运行结果和零页面错误。 |

整机 DMU CAD 干涉检查仍未接入 AUTO/MDI。该项继续受异步检查接口和热碰撞姿态约 45-61 ms、冷建 BVH 约 84 ms 的成本约束，需先处理预检预算、接触/不确定语义、段首停止和工作区恢复。

## 2026-11-25 DMU75 mixed-surface 的 G641 ADIS 导入验证（Codex）

| 验证 | 命令/方法 | 结果 |
| --- | --- | --- |
| 语法检查 | 对 `sinumerik.js`、`sinumerik-syntax.js`、`sinumerik-capabilities.js`、两个受影响测试文件执行 `node --check` | 全部退出码 0。 |
| SINUMERIK 定向回归 | `node --test tests/sinumerik-capabilities.test.mjs tests/sinumerik-native-semantics.test.mjs tests/sinumerik.test.mjs` | 36/36 通过，0 失败。含公英制、非法 ADIS/ADISPOS、G641 与 G60/G64/CYCLE832 模态切换及完整示例。 |
| 项目串行全量 Node | `node --test --test-concurrency=1 tests/*.test.mjs` | `.codex/adis-full-node.tap`：252 项，247 通过、0 失败、5 跳过。1 项离线 OCCT 用例缺少 OCP Python；4 项 CUDA 用例因本次未设置 `BO_CNC_URL` 未执行。 |
| Edge 实际文件导入 | `node tests/sinumerik-adis-import.cjs`，访问既有 `http://127.0.0.1:8914/` | 退出码 0；加载 `DMU75_MIXED_SURFACE_SIM.MPF`，轨迹 36,079 点，其中 36,076 点保留 G641 模态；`issue=null`、回放按钮启用、页面错误 0。报告 `.codex/sinumerik-adis-import-report.json`。 |

本地手册《SINUMERIK 840D sl/828D 基础部分编程手册》§3.11.2（印刷页 295–297）记载 G641 距离准则的连续路径平滑和 ADIS 用途。当前解释器把 ADIS 按当前单位换算为毫米，并采用受距离约束的折线过渡近似，不等于 NCK 动态轨迹；`ADISPOS` 快速路径平滑未实现并会诊断。示例原文件未修改。新增模式切换用例首轮因测试选错 0 基源行索引失败，修正断言后定向回归和全量回归均通过；没有因此改动解释器逻辑。

## 2026-11-25 刀具管理与项目模块清理验证（Codex）

| 验证 | 命令/方法 | 结果 |
| --- | --- | --- |
| JavaScript 语法 | `node --check app.js` | 退出码 0。CSS 通过浏览器布局专项验证，不使用 `node --check` 判定样式。 |
| 刀具管理布局 | `node tests/tool-edge-layout.cjs` | 696 px 与 390 px 视口均通过；“新建刀沿号”标签保持横排，按钮与输入区域无重叠。 |
| 项目菜单 | `node tests/project-menu.cjs` | 退出码 0；保留通用入口 6 个，已删除的 STEP-NC/DMU75/R50/圆弧示教/L 形毛坯文案与入口均为 0 个，页面错误 0。 |
| ADIS 回归 | `node --test tests/sinumerik-capabilities.test.mjs tests/sinumerik-native-semantics.test.mjs tests/sinumerik.test.mjs`；`node tests/sinumerik-adis-import.cjs` | 定向 36/36；实际导入 `DMU75_MIXED_SURFACE_SIM.MPF` 为 36,079 点，`issue=null`，回放启用，浏览器错误 0。 |

当前项目菜单只保留通用程序/工作区导入导出与通用示例入口。原始 MPF、工作区文件及底层 `applyWorkspace()` 直接导入能力保留；相关文件仍可从文件导入打开。`tests/impeller-simulation.cjs` 的完整 CPU 回放本轮运行到约 8.9% 后因耗时主动中断，退出码 1，因此不计为本轮通过；叶轮接口与直接工作区导入专项仍按已有报告通过。

## 2026-11-25 DMU75 mixed-surface 刀路独立核验（Codex）

| 核验 | 方法 | 结果 |
| --- | --- | --- |
| 原文件一致性 | 读取 `demo/DMU75_MIXED_SURFACE_SIM.MPF`，SHA-256 `E2291075DE24A9205657EC0B09D5F7BFBCA20CC96FA34A4A9CCE01A375E98EBC` | 文件未被验证脚本改写。 |
| 解释完整性 | `interpretSinumerikAsync`，DMU75 A/C、G54、T1 半径 6 mm、起点 `[0,0,50]` | `issue=null`；36,079 个轨迹点、36,078 个解释块、36,072 个工作段；到源末段 M30。 |
| 五轴姿态 | 检查全部 36,078 个方向向量和 A/C 模态 | 方向向量单位误差 0；A 轴范围 0–82.675°，C 轴范围 -132.561–259.815°；无非有限坐标。 |
| G641/ADIS | 检查路径模态及过渡点 | 仅 1 条 `G641_SIMULATION_SUBSET` 诊断；ADIS=0.05 mm；327 个点出现仿真过渡偏移，路径模式保持 G641。 |
| 浏览器实际导入 | `node tests/sinumerik-adis-import.cjs` | 退出码 0；36,079 点、`issue=null`、回放启用、浏览器错误 0。 |

发现的刀路风险：原文件所有加工块均写成 `G1`，最长非快速段约 223.595 mm（源行 20072→20073，`X157.2100 Y-142.7875 Z2.4898` → `X-115.2524 Y63.7400 Z49.3290`）；首段从安全起点到首点约 161.474 mm。仿真按源文件语义保留这些进给段，没有自动改成 G0 或插入退刀。该结果证明文件可解释和可在页面回放，不证明已完成机床软限位、夹具/刀柄净空、进给速度或实机加工安全验证。

## 2026-11-25 DMU75 mixed-surface 修正版刀路验证（Codex）

| 验证 | 方法 | 结果 |
| --- | --- | --- |
| 修正版生成 | `.codex/generate-mixed-surface-fixed.mjs` | 生成 `demo/DMU75_MIXED_SURFACE_SIM_FIXED.MPF`；原文件未覆盖；仅转换源行 2037/2038、8049/8050、10053/10054、20073/20074、22077/22078、24081/24082、26085/26086 为 G0，保留原文件要求的首点附近安全起始位置。 |
| 差异封闭性 | `.codex/verify-mixed-surface-fixed.mjs` | `diffMatchesPlan=true`；仅包含上述计划的 G1→G0 转换和首个点前的 G0。 |
| 修正版解释 | 同一 DMU75 A/C、G54、T1 配置重新解释 | `issue=null`；36,079 点、36,078 块、36,072 个工作段；18 个快移点；方向向量单位误差 0；无坐标错误；最长非快速段超过 50 mm 的数量为 0。 |
| 修正版页面导入 | `.codex/import-mixed-fixed.cjs` | 退出码 0；36,079 点、18 个快移点、回放启用、浏览器错误 0；报告 `.codex/sinumerik-fixed-import-report.json`。 |

修正版仍是仿真文件，不包含机床专用回零、刀长/TCP 校准、夹具/刀柄碰撞验证或厂家软限位证明；原文件头注明其设置源自 Spinner U5-600，因此还须确认与实际 DMU75 配置相符后才能讨论实机使用。

## 2026-11-25 CNC 操作面板最终专项验证（Codex）

工作目录 D:\CNC1；服务 http://127.0.0.1:8914/，继续使用既有 PID 41228。所有验证在本机执行。

| 命令/专项 | 实测结果 | 日志/报告 |
| --- | --- | --- |
| 9 个 JS/测试文件 node --check；Python py_compile | 全部退出 0 | 语法检查无错误输出 |
| node --test tests/sinumerik-capabilities.test.mjs tests/runtime-boundary.test.mjs | 7/7 通过；含真实 G4、转数同步、G0、0% 与空运行状态 | operate-panel-node.tap |
| node --test --test-concurrency=1 tests/*.test.mjs | 254 项，249 通过、0 失败、5 环境跳过 | operate-full-node.tap |
| node tests/sinumerik-operator.cjs | 退出 0；8×8软键、逐轴REF、HANDLE、JOG持按/松手/RESET/改轴/改增量、倍率同步和0%停留、G/M实时更新、键盘编辑/只读、MDA暂停续跑、AUTO选择启动、FANUC切回与资源失败处理 | operate-operator-run.log；operate-operator-report.json |
| node tests/operate-guidance.cjs | 退出 0；20 项提示及受阻无动作，急停释放不自动上电/使能/恢复循环 | operate-guidance-run.log；prompt-chain-report.json |
| node tests/operate-editor.cjs | 最后紧凑样式调整后退出0；NC键盘写入编辑稿，1500/460/390 px面板宽/内容宽分别684/684、418/418、348/348；关键按钮可滚动到达 | operate-editor-run.log；operate-editor-report.json |
| node tests/operate-program-memory.cjs | 退出0；终点[6,0,-2]，去除2224体素/278mm³，显示数一致；RESET/导入选程序保持刀位和材料，刷新恢复KEEP_STOCK.MPF | operate-memory-run.log；operate-program-memory.json |
| E:\Python3\python.exe tests/dmu75_qt.py http://127.0.0.1:8914/ | 退出0；60键输入G90、3倍率、8×8软键、五轴坐标、428463三角面、挂接gap=0、WebGL有效 | operate-qt-run.log；operate-qt-report.json |

5 项跳过为1项缺OCP Python的离线OCCT实体基准、4项未设置BO_CNC_URL的CUDA条件用例；未将跳过计为通过。GPU/实体去料内核本轮未修改。

中途失败与处理：JOG断言原先混用绝对轴值和连续运动后的增量，已改为相对差值；低帧率MDA终点等待放宽为60秒且保留暂停/恢复断言。新增键盘后START超出950px，调整控制顺序及紧凑布局。程序记忆专项原用已过时的高度场maxDepthMm/removedVertices，且未等待体素基准就启动；修为等待voxelBaselineReady并验证真实体素统计，生产启动条件没有绕过。

页面专项错误均为0。已实际查看截图：screenshots/operate-layout-1500-20261125.png、operate-layout-460-20261125.png、operate-layout-390-20261125.png、operate-qt-20261125.png。桌面普通高度和窄屏使用既有滚动区域；1500×950下主面板START可与HMI同屏。未做具体DMU75 OEM PLC、电气回路或逐键硬件认证。

## 2026-11-25 CNC 面板最终收尾（Codex）

- 原有界面兼容回归 `node tests/ui.cjs` 最终退出0，23/23通过，浏览器/控制台错误0；日志 `.codex/operate-ui-run.log`，报告 `data/ui-test-report.json`。
- 交叉复核最终专项JSON、Node日志、界面报告，并生成 `.codex/operate-acceptance-20261125.json`；聚合断言退出0。
- 最后CSS紧凑调整后，`operate-editor.cjs`再次退出0；真实Qt退出0。语法复核9个JS/测试与Qt Python均退出0。
- 手册说明、context/structured-request、plan、testing、verification、review均已更新。既有8914/PID41228服务保留；本轮Playwright与Qt验证实例已退出，用户web-storage未清理。


## 2026-12-07 数字孪生开发 Agent（Codex）

本轮完成可复用开发 Agent：主入口 `agents/cnc-digital-twin/AGENT.md`，使用说明 README，六份引用覆盖整套架构、当前接口、材料/GPU、运动学/碰撞、预测/补偿路线、依据与验收；附源码哈希/符号索引及 `.cursor/agents/cnc-digital-twin.md`。Codex 采用显式读取主入口，未验证客户端自动注册。

本地文档检查通过：9份UTF-8 Markdown、2个frontmatter、24个本地链接、153处源码行号、43个源/资源配置哈希、58个关键符号；188个运行源码/配置/工具/测试文件基线保持一致。独立试读通过，示例路径问题已修复。具体证据 `.codex/agent-20261207/document-validation.json`、`testing.md`、`trial-read.md`、`review-report.md`。

本轮为文档与Agent整理，未运行UI/Qt/CUDA/几何回归，未修改运行源码、用户数据和原始CAD；未声称已实现超实时/全机CCD/力或变形预测/实机补偿。当前、历史、拟议、待标定四种依据在文档中分开。
## 2026-12-07 原生 HPC H0–H2（Codex）

原始构建、CTest、Node、OCCT、Edge、Qt、HTTP、独立回放和 Nsight 输出集中在 `native-hpc/raw`。逐阶段证据见 [阶段状态](native-hpc/status.md)、[工具链与 Nsight](native-hpc/environment.md)、[性能](native-hpc/performance.md)、[前端](native-hpc/h2-ui.md) 和 [聚合验证](native-hpc/raw/acceptance.json)。聚合脚本重新解析 6 套构建日志、9 个逐位比较工况、24 次 AUTO 实跑、Qt 和最终 Node TAP，退出 0。生产变更和验证入口的 7 份 JS 与 6 份 Python 文件语法检查通过。
