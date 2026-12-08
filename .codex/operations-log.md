# 本轮操作记录

## 2026-11-21 五轴刀尖与倾斜平面实施（Codex）

| 操作 | 输出与决定 |
| --- | --- |
| 本地 `rg`、`Get-Content`、组件头与哈希检查 | 无 Git；参照项目现有版本与测试。sequential-thinking、shrimp-task-manager、code-index、exa 不可用，使用项目内结构化记录和本地检查。核对原生 x86 文件与随装循环文本，见 `five-axis-local-reference.md`。 |
| `apply_patch`：运动学、编译、播放、去料、坐标面板 | 工件段逐点插补；零退刀分度保持原 XYZ；普通 XYZ 主路径原进给计时保留；同步传递毛坯高并更新断点复算。核对安装文本签名，不复制循环实现。 |
| 样例和本地自动化验证 | 全量 Node 142/142、浏览器专项 6/6、原五轴 5/5、原操作面板与 Qt 退出 0。测试初期修正地址解析和断点测试的操作选择。日志见 `testing.md`、`review-report.md`。 |

## 2026-11-19 叶轮 STEP-NC 转换（Codex）

已读取 AGENTS (2).md 和历史交接，使用 D:\CNC1。工具目录没有 sequential-thinking、shrimp-task-manager、code-index、exa，按文件允许的降级方式用本地结构化计划、rg、Python XML/ZIP、Node 与 Playwright 推进。基线保存 impeller-baseline；未建立新框架、未修改原始 .238 或 CAD。浏览器验证沿用已读 browser-automation SKILL.md。

| 工具与参数范围 | 观察、输出与决定 |
| --- | --- |
| Get-Content / rg：源码、测试、项目指令；Python zipfile/ElementTree：指定.238 | 145183实体、918工步，完整保留重复分度；数据见impeller-toolpaths.json与impeller-intake.json。避免输出全XML。 |
| Python / 来源网页直读：steptools impeller；源BREP/placement实体链 | 成品高度92、约159.5直径；blank映射不一致。替代Ø160×92，CL统一Z+38.148899254016；源CL参考点与负转速含义未获原CAM确认。 |
| collaboration：提取审计、scene、app接入独立分工 | 每人限定文件所有权。scene圆柱/刀具轮廓测试；app会话存储、入口、缓存和提示链；独立Three.js验证后处理。 |
| apply_patch：tools/postprocess_impeller.py | 双轴心反解、连续A/C、递归细分、工步Z300桥接；完整和三阶段MPF/工作区。源S负值映射M4为明确仿真约定。 |
| apply_patch：app.js / operate-machine.js / scene.js | 圆柱、Ti6Al4V、显示用bull/taper-ball、专用刀表字段；大程序会话目录，普通程序持久化。未实现刀型不冒用平底刀去料。 |
| Node / Python / Playwright：语法、全端点数值、实际界面 | Node原测试96/96；新增叶轮7/7。完整287765解释点运行到M30，实际CAD抽检2012点、最大CL误差1.65e-6mm；挂点间隙0。三阶段导入和G54错误修正验证通过。 |
| 本地测试修复记录 | 原生MPF去掉G49；分阶段header修正；Windows默认CRLF使报告SHA不符，改UTF-8 LF并重验。界面测试一次用了不存在的cnc-cycle-stop定位符，改实际cnc-cycle-pause后通过，无产品失败。 |

全部测试仅本地执行；各次命令与验收汇总写入 testing.md 与 verification.md。最后只关闭本轮验证服务。

最终交叉审查追加修复：applyWorkspace成功后同步同名NC目录；persist捕获settings配额并报告会话载入；刀表gate支持带N号、同段M6、等号、命名刀号并核对锥球有效半径；exportWorkspace包含其他会话大程序，避免当前主程序重复。impeller-workspace.cjs实际浏览器覆盖这些边界，退出0。最终代码再跑完整M30，仍为758虚拟帧、挂点0、无脚本错误。新增隔离profile的impeller_qt.py在真实桌面载入完整287765点，通过。

收尾：验证原238 SHA未变，新增/修改源码均可UTF-8解码，buildMill/buildTurn与基线逐字相同；归档本轮UI/教学报告。核实命令行后只关闭8799/PID47236，删除该PID拥有的data/server.json生成元数据，确认8799无监听。未关闭其他进程、未清空data/web-storage。

日期：2026-11-17（Asia/Shanghai）；执行者：Codex。

| 时间 | 工具 | 参数范围、结果与决定 |
| --- | --- | --- |
| 10:49–10:51 | functions.exec / exec_command | 完整读取 `AGENTS (2).md` 和指定旧交接。工具清单查找 sequential-thinking、shrimp、code-index 返回空；按任务文件允许的降级方式使用本地结构化计划、rg 和既有测试。 |
| 10:51 | exec_command / rg | 轻量检索记忆注册表 CNC1/BO CNC/数控仿真/Haas 无匹配，未使用记忆结论。 |
| 10:51–10:53 | exec_command | 检查目标与旧目录源码、依赖、旧验证及 .codex；目标只有 CAD 和任务，无版本冲突。旧/新均无 Git；读取既有启动器/控制/场景/测试。 |
| 10:52 | exec_command | 读取 browser-automation 与 nx 技能。前者适用于现有浏览器验证；其 tool-index 引用缺失，采用已核实的项目 Playwright。NX 仅在必须读取原生 PRT 时使用。 |
| 10:52–10:54 | collaboration.spawn_agent | 并行安排 CAD 只读调查/转换、UI 入口调查和真实基线/业务验证，明确文件所有权与唯一运行目录。 |
| 10:53–10:54 | apply_patch / exec_command | 新建并运行 `.codex/bootstrap-baseline.ps1`；从明确来源无覆盖迁入 4337 文件，逐文件核对 SHA256；保存源码快照、历史记录、迁移清单。保留原目录及目标 CAD。 |
| 10:54–10:56 | exec_command / rg | 确认 `MODEL_SCALE=2.1`、world 毫米映射、table/stock/path 同移及独立去料；scene.load 会重置状态，确定新增无损模型交换接口。读取现有窗口、显示和刀具挂接方法。 |

工作记录后续追加；各并行代理的详细转换/测试命令分别保存在其专项报告，最终汇总到 verification.md。

| 12:00–12:06 | apply_patch | 新增 `.codex/machine-model-integration.md`、`.codex/testing.md`；补全模型配置、坐标链、运动组、异常恢复、复现命令和限制。 |
| 12:07 | apply_patch | 修复 `scene.js` 模型提交异常回滚：保存并恢复 `controllerFrame` 的 position/target/view/machineMode/aspect；修复 `app.js` 持久化失败误报，将成功切换与存储失败分开返回。 |
| 12:08–12:16 | exec_command | JS 7 项语法、Python 5 项语法、Node NC/程序/边界 81/81、浏览器 UI 23/23、教学 16/16、模型专项 7/7、Haas 动态 10/10、资源异常 3/3、Qt 菜单/滚动/动态与桌面启动均退出码 0。 |
| 12:17 | apply_patch | 新增 `tests/model-resource-failure.cjs`，用路由注入损坏配置、GLB 失败和 Storage 配额失败；报告 `.codex/model-resource-failure-report.json` 为 3/3、页面错误 0。 |
| 12:18 | exec_command | 检查正式 config/conversion/GLB 校准文件：`globalCoordinatesRetained=true`、`worstDifferenceMm=0`，未发现交接中提到的旧诊断矛盾；正式报告以逐三角节点校准为准。 |
| 12:19 | apply_patch | 更新 `.codex/plan.md` 五阶段均完成；更新根 `verification.md`，写入资源、性能、Qt 警告、复现和限制。 |
| 12:20 | exec_command | `Stop-Process -Id 42128 -Force`；输出 `STOPPED_PID_42128`，仅关闭本轮 8766 测试服务。 |
| 12:22 | apply_patch / exec_command | 统一 `machine-models.js` Haas 能力元数据为实际适配器值（axes/spindle=true、requiresCalibration=false、sourceRotor/manufacturerTravelVerified=false）；语法检查与最终 `tests/machine-models.cjs` 7/7 通过。 |
| 12:23 | exec_command | 检查 8765/8766 无监听端口；无残留 CNC 测试服务。README 增加模型选择入口说明。 |

| 12:45–13:20 | exec_command / apply_patch | 完成 M6 换刀状态机、Haas 21 槽 CAD 分度、真实 T1–T32 刀号、主轴/刀具挂点和模型切换锁定。专项初测发现复位刀号、高度场清空、T5 侧栏和长刀机械接口问题。 |
| 13:20–13:38 | apply_patch | 复位归一到 `scene.mountedTool`；MDI/M6 路径替换保留加工高度场；侧栏读取实际装刀；长刀换刀按固定主轴接口与目标刀尖原子同步，取消支持交换前后实际刀具。 |
| 13:39–14:30 | exec_command | Node 85/85；浏览器换刀 7/7；UI 23/23；教学 16/16；实时加工 9/9；模型 7/7；资源异常 3/3；菜单 120 次；滚轮 80 帧；独立控制铣/车均通过。 |
| 2026-11-17 | apply_patch / node | 新增 `assets/programs/TOOL-CHANGE-6.cnc`；按 T1→T2→T3→T4→T5→T6→T1 编排 6 次 M6，解释器验证 issue=null、6 个 toolChange 事件、工具号 1–6。 |

| 23:28–23:37 | exec_command / ILSpy / rg / apply_patch | 固定安装 ILSpy `ilspycmd` 8.2.0.7535 到 `.codex/tools`（最新版 tool manifest runner 无效，8.2 安装退出码 0）；对 8 个托管/混合模式程序集导出 net48 项目到 `.codex/sinitrain-decompiled`，核对 8 个项目、2357 个文件、13,607,110 字节。全量导出源码关键词检索退出码 1（预期：无五轴、RTCP、换刀、刀库等命中）；更新 `.codex/sinitrain-triage.md` 并修正 CLR 分类计数为 12 IL-only / 4 mixed-mode。未执行 Siemens 目标。 |

## 2026-11-18 SINUMERIK / DMG75 验收收尾

| 时间 | 工具 | 参数范围、结果与决定 |
| --- | --- | --- |
| 复核 | `pe-reverse-analyzer` 技能 + 本地文件检索 | 按技能既有静态分析证据复核 `.codex/sinitrain-triage.md`；SinuTrain Workbench 导出的 8 个项目未证明包含数控仿真内核。代码索引/思考/任务规划 MCP 工具当前不可用，使用本地 `rg`、结构化计划和 Node/Playwright 回退；目标目录无 Git 元数据。 |
| 验收 | `node --test tests/*.test.mjs` | **92/92，退出码 0**；含 SINUMERIK 六个 M6、A/C 姿态、21 个模型显示槽位和未实现指令诊断。 |
| 验收 | `node tests/sinumerik-five-axis.cjs` | **3/3，页面错误 0，退出码 0**；DMG75 入口、T1→T2→…→T6→T1、换刀分度与 A/C 台面/毛坯/路径姿态。 |
| 回归 | `node tests/machine-models.cjs` | **7/7，页面错误 0，退出码 0**；兼容模型选择、状态保持和 20 次切换资源上限断言。 |
| 修正 | `sinumerik.js`、`dmg75-kinematics.js`、`tests/sinumerik.test.mjs` | 解析器改为复用 DMG75 配置中的 A(X)+C(Y) 刀轴计算，移除不一致的 A(X)+C(Z) 公式；加入等值断言。修正后 Node 92/92、五轴浏览器 3/3 再次通过。 |
| 收尾 | `.codex/server.pid`、TCP 8766 | 测试后复核 PID 53668 已退出、8766 无监听；无残留本地测试服务。 |

刀库问题的证据结论：CAD 资源配置并显示 21 个重复槽位；没有厂家文档可确认 DMG MORI 实机刀库容量，交付仅称“21 个 CAD 显示槽位”。

## 2026-11-19　DMU 75 与 840D 总装重建（Codex）

从指定 NX PRT 的实际装配实例重新导出几何，由 assembly.json 绑定 Y→X→Z→主轴、A→C 和圆弧门。原 21 槽属于误认，当前控制器逻辑刀表 T1–T32。系统入口已换为 SINUMERIK 840D sl 操作区和原生 MPF 演示。五轴几何验证使用实际顶点，详见 verification.md 中本次验收。
可用工具目录未提供 sequential-thinking、shrimp-task-manager 和 code-index，使用本地 rg、NX、Node、Qt 和 Playwright。修复前以实际 AABB 复现旧刀尖在整机外，见 .codex/dmg75-before-assembly.json。最终以 tests/sinumerik-five-axis.cjs 在 8771 上测量八个实例联动、鼻端挂接、舱门、六次换刀和非零 A/C 轨迹终点。

## 2026-11-19 840D sl Operate

Codex。用本地 rg、Get-Content 和结构化任务文档代替当前未提供的 sequential-thinking、shrimp-task-manager 和 code-index。依据 SinuTrain CHM 和西门子编程手册，保存原面板和原厂说明，复核双软键栏、OP/MCP 以及 NC 操作顺序。用 apply_patch 和 UTF-8 文件写入修改 app.js 和独立 Operate 实现。对 MDA 中断、程序选择、进给状态、实际刀位与材料保持编写并执行本地测试。首轮实际检查发现按钮标识和停止接线不统一，已接回共用通道操作，修正后重跑。测试服务 8772 仅本机监听，结尾确认 PID 33508 已关闭。具体命令、截图和数值见 verification.md 本轮条目。

## 2026-11-19 PDF 核对与受阻提示链

Codex。用 E:/Python3/python.exe 的 pypdf 抽取 `SINUMERIK_840D_sl_828D基础部分_编程手册.pdf`，核对印刷页 53、59–67、410–412、608、623、626；将“选择→单段→启动”“先回参考点再编程”“MDA 用 NC START”落实到 `.codex/operate-manual-check.md`。在 Operate 状态区增加可读的下一步提示，并给受阻控件补充 title/aria-describedby；失败操作保持轴、程序和通道不变。`operate-guidance.cjs` 19 项和干净端口全套回归通过；端口 8775 已关闭。

## 2026-11-19 收尾复核

Codex。关闭本轮浏览器验证服务 PID 35900（8772）和 PID 53168（8775）；复查两个端口均无监听。对 `app.js`、`operate-panel.js`、`operate-keys.js`、`operate-machine.js`、`operate-data.js` 执行 `node --check`，全部通过。既有 `operate-guidance.cjs` 19/19、`sinumerik-five-axis.cjs` 5/5、`sinumerik-operator.cjs` 与 Qt DMU75 验收记录保持有效。


## 2026-11-19 三系统刀表、主轴及 R50（Codex）

使用 rg、Get-Content、Node 和本地总装定位刀表、去料与主轴驱动。当前工具目录没有 sequential-thinking、shrimp 或 code-index。扫描与实施计划见 context-scan-tool-demo.json。保存本轮源代码快照于 tool-demo-baseline。基线 Node 测试 95/95，随后通过补丁与 UTF-8 文件编辑接通三系统刀表和主轴，按 NX 摇篮与台盘轴心转换两套 R50 轨迹。原始 AIR / FIN 的 SHA256 前缀为 16805C339BE9、98B25BA98FC2，生成适配副本后复核一致。

Edge 的软件 WebGL 并发启动时出现过等待模型载入超时，改为单独运行。主轴试验首次未展开 MCP 的机床功能，改成通过可见的折叠菜单操作。验收过程中发现 H 长度字段与表单集合的 length 属性重名，改用 namedItem，并用 7.75 mm 重载验证。命令与证据见 testing.md 及根 verification.md。

## 2026-11-19 稀疏体素内核接入与验证

| 时间 | 工具 | 参数范围、结果与决定 |
| --- | --- | --- |
| 14:40–15:05 | `rg`、`Get-Content`、`apply_patch` | 读取 `scene.js`、`app.js`、`sparse-voxel.js` 和叶轮测试；确认现有高度场无法表达侧壁/倒扣，导入 `SparseVoxelStock` 并保留车削轮廓与旧高度场路径。 |
| 15:05–15:12 | `apply_patch` | 场景新增稀疏体素生命周期、分块 Three.js 网格、A/C `workLocal` 刀位与刀轴转换、圆角/锥球刀几何、reset、统计和局部更新；修正首段游标分支并修复体素面法向。 |
| 15:02–15:08 | Node | 优化 `removeCutter` 为分块内连续数组访问，预计算刀具轮廓并按共享面批量标脏。120 段倾斜扫掠约 4.06 s 降至 0.21 s，去料占用哈希在锥球末端包络修正前一致。 |
| 15:08–15:13 | Node | 修正锥球刀随锥角增大的末端半径包围盒，并增加 `tests/sparse-voxel.test.mjs` 末端边界断言；当前 benchmark 去除 166,798 个体素。 |
| 15:10–15:30 | Playwright/Edge | `tests/impeller-simulation.cjs` 在默认 1 mm 体素下完成 124 工步至 M30；最终 756 虚拟帧，1,167,326 mm³ 去料，页面错误 0；A/C 侧切倒扣、reset/replay 与换刀阶段均通过。 |
| 15:15 | Node/Qt | `node --test tests/*.test.mjs` 109/109；`tests/impeller_qt.py` 退出码 0。完整证据写入 `.codex/voxel-app-verification.md`、`verification.md` 和 `.codex/testing.md`。 |

## 2026-11-19 稀疏体素实时性与网格复核

当前会话未提供 sequential-thinking、shrimp-task-manager、code-index MCP；使用本地 `rg`、Node、Playwright 和只读网格审查记录，详见 `.codex/context-scan-voxel-performance.json`。

| 操作 | 结果 |
| --- | --- |
| `node --check sparse-voxel.js`、`node --check tests/impeller-simulation.cjs` | 通过，退出码 0。 |
| `node --test tests/sparse-voxel.test.mjs` | 9/9；增加内部整块跳过、孤立体素外法线和非整块毛坯表面积断言。 |
| `node --test tests/*.test.mjs` | 隔离复跑 113/113，退出码 0。一次与快进浏览器测试并发时子进程超时，隔离后通过。 |
| `node tests/ui.cjs`（`BO_CNC_URL=127.0.0.1:8822`） | 隔离复跑 23/23，页面/控制台错误 0，退出码 0。并发压力期间的一轮浏览器用例受资源争用影响，隔离后通过。 |
| `node tests/voxel-realtime.cjs`（输出 `voxel-optimized-v3`） | Radeon D3D11；2,429 帧，帧间隔 p95 12.2 ms、切削 p95 3.1 ms、网格 p95 2.1 ms、绘制 p95 5.3 ms；峰值待切段 0。回退事件 4.7 ms，前跳事件 7.1 ms，326.7 ms 内追平 14,580 mm³ 目标。 |
| `node tests/impeller-simulation.cjs` | 最终隔离运行退出码 0；完整 287,765 点到 M30，17,900 快进虚拟帧，去除 1,167,326 mm³，剩余 682,610 体素；6 个刀号、换刀阶段、A/C 归零通过。单独 A90/C90 倒扣侧切去料 420 mm³，回退/重放一致。 |

快进完整程序的测试入口显式使用不限量帧预算，以确认全程序终态；实际帧预算由独立的 Radeon 粗加工实播测试确认。首次限帧快进在 30,000 帧上限处只到 52%，故测试分层后重跑通过。GPU 用于 WebGL 绘制；此前 GPU 适配调查显示桌面 Qt WebEngine 没有可用 WebGPU 计算适配器。当前实播预算充足，不启用 GPU 计算。服务 PID 36372、端口 8822 在本轮开始前已运行，留作用户预览。

## 2026-11-19 严格显示同步证据归档（Codex）

使用 Get-Content 与 PowerShell JSON 解析核对最新 `.codex/voxel-sync-delivery-report.json`、`.codex/voxel-qt-gpu-capability.json`、`.codex/voxel-sync-volume-node.tap` 和完整叶轮报告。严格实播显示刀尖同步误差为 0，材料/显示最终都去除 2,706 个体素且网格队列清空；6 个更新块均实际绘制。帧间隔 p95 20.9 ms、最大 118 ms，卡顿原因未定位。Qt WebGPU 计算适配器不可用，但 WebGL2 / AMD Radeon D3D11 可绘制。记录保留完整叶轮报告早于严格游标变更的边界，并在 verification、testing、voxel-app-verification 与 review 中同步补充。

工具限制：本轮环境未提供 AGENTS (2).md 指定的 sequential-thinking、shrimp-task-manager、code-index MCP；按项目既有记录使用本地 JSON 解析和报告文件交叉核验。只补充文档，没有改写源代码或测试。

2026-11-19，Codex。最终使用 `node tests/impeller-simulation.cjs` 在端口 8822 验收严格游标版本。完整程序在 18,025 个快进虚拟帧到达 M30，去料为 1,167,326 mm³，A/C 空腔样例在回退重放后仍为 420 mm³，退出码 0。报告 `.codex/impeller-sync-delivery.json`。叶轮界面专项验证了分批准备期间的 CYCLE STOP 取消行为。预览服务重新启动后确认 HTTP 200。

## 2026-11-19 叶轮原始毛坯、标称刀具与 CUDA（Codex）

- `rg`、`Get-Content`、`view_image` 核对截图、交接、体素实现、刀具显示和 PySide6 启动路径。工具清单缺少指定 MCP，采用本地自动验证。基线源码副本保存于 `.codex/baseline-20261119-gpu`。
- `nvidia-smi`、CuPy 13.4.1 与 CUDA 12.x 证明 RTX 3070 Laptop 可计算。保留现有 Three.js 与 PySide6 架构。
- `apply_patch`、工作区生成器与 OCCT 转换把 AP238 封闭预成形毛坯、共用刀具轮廓和本机 CUDA 掩码接入已有回放。工作区入口探测 GPU 后选择 0.5 mm，原 1 mm 路径仍可用。撤销或更换毛坯时停止等待旧批次。
- `node --test`、Edge 与 Qt 验证结果记录于 `.codex/testing.md`。按初始假定的刀具尺寸进行接触复算。源刀长和连续路径下的刀柄、夹具干涉验证仍有边界。

## 2026-11-20 五轴稳定生命周期与检查点（Codex）

本轮按用户对 `D:\CNC1` 的任务要求实施。仓库目录不是 Git checkout。工具清单未提供 sequential-thinking、shrimp-task-manager、code-index 或 exa；使用既有源码/测试、`rg`、Node、Edge/Playwright、Qt 和本机 CUDA 服务补足。共享工作区并行代理分别审查 CUDA admission、体素快照、生命周期浏览器测试与实时运行；修改集中在各自文件所有权范围。

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `rg`、`Get-Content`：`app.js`、`scene.js`、`sparse-voxel.js`、NC/体素/CUDA 测试 | 发现暂停不会取消/作废 CUDA 结果，NC 游标会超过已显示材料；工作区未带材料/游标；M6 快照缺少交换阶段；RESET 已保留五轴材料及实体挂刀，保持该语义。 |
| `apply_patch`：`voxel_gpu.py`、`desktop.py`、`voxel-gpu.js` | GPU 设备槽改为非阻塞 admission，忙时 HTTP 429 / Retry-After；服务探测与计算初始化锁分离；JS 暴露 HTTP 状态。 |
| `apply_patch`：`scene.js`、`voxel-gpu.js`、CUDA 测试 | 429 冷却期使用 CPU 接续、之后恢复 CUDA；取消后用任务身份与 AbortSignal 双重阻止迟到掩码提交。 |
| `apply_patch`：`sparse-voxel.js` | 增加 `sparse-voxel-v1` 材料导入/导出及纯预校验；相对不可变毛坯保存删除位图，验证基准占用签名、分辨率、分块、坐标、计数、非毛坯删除和位图后原子替换；CUDA/Three.js 数据不进快照。 |
| `apply_patch`：`app.js` | 暂停时刷新已提交网格、回收显示 NC 游标并取消 GPU 任务；保留可续执行游标；工作区检查点包含程序/控制器签名、基准材料状态、起点刀表/零点/模态、实际挂刀与 M6 交换状态；目标材料与 NC 刀路在应用前预校验/预编译，恢复后循环停止、主轴和冷却关闭。 |
| Node/Edge/Qt/RTX 验证 | 全量串行 Node 131/131；CUDA 专项 5/5；Edge 生命周期 9 项、UI 23 项、换刀 7/7、叶轮工作区专项通过；Qt RTX 实测 11 批/37,777 体素。 |
| 性能和回归观察 | 576 段叶轮 T7、0.50 mm 下 CPU 432.4 ms，CUDA 212.7 ms，约 2.03 倍；CPU/CUDA 占用哈希一致。八请求并发时 1 个进入计算、7 个立即 429。 |

并行 GPU 与全量 Node 的一次联合测试触发并发压力断言时序失败；隔离专测 5/5、全量 `node --test --test-concurrency=1` 131/131，判为测试运行争用而非几何差异。完整本轮验证表、限制和原始证据路径见 `.codex/testing.md`、`verification.md`、`.codex/review-report.md` 与 `.codex/voxel-lifecycle-report.json`。OCCT B-Rep 后端未在本轮实现；材料状态已带后端/版本标签，后续应继续替换内核接口而不是持久化渲染网格或 GPU 掩码。

## 2026-11-20 追赶批次单测修正与复跑

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `rg`、Node 临时夹具核算 | 确认原测试 24 段候选体素为 747,558，低于 750,000 的 CUDA admission 门槛；生产逻辑按设计转 CPU，非生产缺陷。 |
| `apply_patch`：`tests/voxel-cuda.test.mjs` | 将追赶批次夹具改为半径 8 mm、有效刃长 18 mm，首批明确进入 CUDA；生产代码未改动。 |
| `E:\Python3\python.exe desktop.py --browser --port 8875`、Node | 串行全量 Node 132/132、CUDA 专项 6/6、生命周期 9/9、UI 23/23、车铣换刀 7/7、叶轮工作区退出码 0；RTX 3070 Laptop 0.50 mm 576 段 CPU 448.494 ms、CUDA 213.488 ms，约 2.10 倍，SHA-256 一致；四路并发为 1 accepted、3 个 HTTP 429。 |
| `apply_patch`：验证文档 | 更新 `.codex/testing.md`、`verification.md` 和 `.codex/review-report.md`，保留稀疏体素/CPU 网格/未实现 OCCT B-Rep 的边界。 |

## 2026-11-21 OCCT B-Rep 性能测量

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `E:\\Python3\\python.exe -X utf8 .codex\\occt-brep-cut-benchmark.py` | 使用 OCP/OCCT 7.9.3.1.1、AP238 `id25329`、半径 5 mm/刃长 35 mm 解析圆柱刀具，96 个累计刀位全局 Cut 用时 53.755 s，平均 559.24 ms，P95 933.09 ms，拓扑检查 valid。 |
| 对照 `.codex/full-node-cuda-20261120-final.tap` | 当前 0.5 mm CUDA 576 段为 213.488 ms；约 96 段批次约 35.6 ms。两者操作定义不同，只作为量级警示，不宣称最终 OCCT 倍率。 |
| `apply_patch` | 新增 `.codex/occt-brep-performance.md`，更新 `verification.md`；结论为保留实时体素、后台 OCCT 校核/导出，纯 B-Rep 需先实现局部布尔和连续扫掠。 |

## 2026-11-21 体素精度与平滑显示交付复验（Codex）

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `Get-Content`、`rg`、JSON 解析 | 核对 `app.js`、`scene.js`、`sparse-voxel.js`、测试和上下文文件；确认默认迁移边界、显式 1 mm 工作区配置和当前报告路径。指定的 sequential-thinking、shrimp-task-manager、code-index MCP 在本会话不可用，沿用本地检索及自动化测试。 |
| `node --check` | 6 个相关 JS 文件全部通过。 |
| `node --test tests/sparse-voxel.test.mjs` | 19/19 通过；完整输出保存为 `.codex/voxel-display-sparse-voxel.tap`。 |
| `BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1` | 133/133 通过，0 失败、0 跳过；输出保存为 `.codex/voxel-display-full-node.tap`。0.50 mm、576 段 T7 样本 CPU 442.920 ms、CUDA 211.398 ms，约 2.10 倍；两者去除数和占用 SHA-256 相同。 |
| 浏览器/程序报告核对 | `.codex/impeller-simulation-report.json` 到达完整 287,765 点、18,028 帧、100% 终态，报警为空；该文件的项目工作区明确配置 1 mm。界面截图 `screenshots/impeller-voxel-stock-05mm.png` 显示 0.50 mm 的 DMU75 叶轮表面；工作区 8875 服务 HTTP 200，保留 PID 32296 继续运行。 |
| `apply_patch` | 将本轮分辨率、平滑显示、测试结果、性能基线与局限追加到 `.codex/testing.md`、`verification.md`、`.codex/review-report.md` 和本日志。 |

显示验收边界：平滑法线降低体素面的明暗断层，不改变材料几何；0.50 mm 仍可看见离散轮廓。CUDA 不负责 Three.js 网格重建，本轮没有替换为 OCCT B-Rep。

## 2026-11-21 Surface Nets 显示复核与下一步评估（Codex）

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `rg`、`Get-Content`、`view_image` | 核对 `sparse-voxel.js`、`scene.js`、21 项体素测试及浏览器截图/报告。此前记录的“只改法线”已过时，当前显示路径实际使用 Three.js Surface Nets；0.50 mm 实播截图仅约 0.08% 进度，不能作为完工件外观验收。 |
| 本地测试日志 | `.codex/voxel-surface-net-sparse.tap` 为 21/21；`.codex/voxel-surface-net-full-node.tap` 为串行全量 135/135。引用已有执行结果，未把部分进度实播描述成完整加工。 |
| 浏览器报告与曲面基准 | `.codex/voxel-surface-net-05mm-realtime-report.json` 显示 AMD Radeon WebGL、CPU 材料后端，绘制 P95 6.6 ms、帧间隔 P95 13.8 ms、最大 104.2 ms；初始曲面 671,612 三角面，Surface Nets 冷构建约 982 ms，对照原网格约 754 ms。 |
| 方案决定 | 短期可将脏块重建移入 Web Worker，并用锁边网格简化减小绘制量；这不增加几何精度。画质路线评估 GPU 体素场/窄带 SDF 光线投射，保留稀疏体素材料真值。必须先解决 WebGL 设备选择与增量上传，并测量 0.50 mm 完工件、薄壁/窄槽保真和帧率，再决定是否接入。 |

当前 Surface Nets 通过拓扑专项测试，但外观尚未验收通过；CUDA 仅用于既有扫掠掩码路径，不承担截图中的 CPU 切削后端、三角化或 WebGL 绘制。

## 2026-11-21 TRAORI/CYCLE800 支持范围核对（Codex）

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `Get-Content`、`rg`：`sinumerik.js`、`dmg75-kinematics.js`、`machine-models.js`、测试与验证记录 | 当前仿真器显式拒绝 `TRAORI`/`CYCLE800`；DMU75 A/C 轴 datum、方向、回转中心和行程尚未由机床参数验证。只放行指令或将其视为无操作会令轨迹/去料不可靠。 |
| PDF 手册与本地 SinuTrain 安装清单核对 | 基础编程手册列有 `CYCLE800` 旋转平面示例及 `TRAORI` 四/五轴转换说明（PDF 页 54、438、534、578；PDF 来源：`SINUMERIK_840D_sl_828D基础部分_编程手册.pdf`）。本机 840D sl 4.95 HF1 `versions.xml` 列有 NCK 与 Cycles 组件；这不能单独证明所选 DMU75 配置已启用这些功能。Workbench 反编译结果未确认可调用的 Siemens 五轴仿真内核。 |
| 实现边界 | 可按当前 DMU75 A/C 机床数据实现经验证的指令子集；前置工作是核实旋转中心/坐标基准/轴正向与机床参数，再实现 CYCLE800 坐标框架变换及 TRAORI 刀尖点保持，最后对照 SinuTrain 参考点验证回放和材料去除。此次为现状核对，未修改 NC 解释器。 |

## 2026-11-21 玉兔呈祥程序适配（Codex）

- `rg`、`Get-Content`、Edge 文件选择器：核对已有后置、控制器、场景和测试，以真实文件导入复现首错。指定的思考、规划、代码检索和网络检索 MCP 在本会话不可用，改用本地检索与分工。
- 按 GBK 解码原程序、核对本地安装循环参数及动作（`vncksl/siemens/sinumerik/cycles/cyc/tcycles.txt` 36680–36706、37135–37277、38318–38551 行）；识别并排除五处 C 轴截断影响及两次异常重复攻丝。
- `apply_patch`、`node tools/postprocess_rabbit.mjs`：复用已有刀尖坐标变换，展开钻攻和刀补；生成独立仿真件和逐工序报告。原文件未修改。
- `node --test tests/*.test.mjs`、`node tests/rabbit-workspace.cjs`：本地回归、面板启动预检及有代表性的实体去料实播。临时测试服务已停止。

## 2026-11-21 五轴原生编程语义补全（Codex）

- `rg`、`Get-Content`、本地 PDF 提取：定位原 GBK 程序的变量、T/D、SUPA、钻攻、CUT3DC 与 CYCLE832。基础编程手册 PDF 第 65 页给出中文刀名；随装 4.95 编程手册第 1107 页明确 CYCLE832 模式 0 为取消。指定思考、规划、索引和检索 MCP 未挂载，采用本地检索、原始手册和子任务交叉核查。
- `apply_patch`：复用既有坐标变换、刀补相交和体素去料链；加入 UTF-8/GB18030 读取、逐刀沿补偿、消息、钻削/同步攻丝、定轴刀补、精确停和公差内的轮廓处理。新增验证工作区，原件保持不变。
- Node 与 Edge 本地验证：缺机床原点时首错为原文件第 31 行 SUPA。验证 CUT3DC 原始轮廓、钻削、换刀、刀尖跟随、去料和断点。首次静态测试服务器未以 JavaScript MIME 返回 `.mjs`，修正本地服务后复跑成功。

## 2026-11-23 DMU 75 仿真默认 SUPA 原点（Codex）

- 用 `rg` 和本地脚本读取 `dmg75-model.js`、NX `assembly.json`、玉兔工作区和既有 SUPA 回归。指定思考、规划和索引 MCP 未挂载，采用本地检索和子任务复核。750/650/560 mm 登记为用户提供的轴行程长度，实际软限位位置仍待实机参数。
- 用 `apply_patch` 接入以台面为基准的默认原点、面板恢复默认动作和断点有效原点快照。保留历史工作区内的手动覆盖。修正 Operate 参数页的刷新条件，使设置切换后立即更新。
- Node 与 Edge 测试最终均退出 0。首次浏览器启动因通用 HTTP 服务器模块 MIME 不正确而超时，切换到项目的 `QuietHandler` 后又定位并修复参数页刷新问题。详见 `.codex/testing.md`。

## 2026-11-23 通用仿真能力盘点与首批配置实现（Codex）

| 工具/操作 | 输出摘要与决定 |
| --- | --- |
| `Get-Content`、`rg`：源码、AGENTS、当前手册记录和测试 | 确认 4 类已注册机型，840D 解释器此前直接调用 DMU 75 运动学，材料占用为稀疏体素，整机碰撞能力是 AABB/显示代理。项目没有 Git 元数据。 |
| 子任务只读审查 | NC、几何和 DMU 资产审计均未修改源码。STEP 文本主要指向 DMU65；DMU75 XYZ 行程来自用户，A/C 显示角范围与 SUPA 均保留各自验证含义。 |
| DMG MORI 页面和 Bing 查询 | 官方产品页返回 200，但静态内容无可核实的 DMU75 参数；搜索结果未得到可靠型号资料。因此未增加推测的轴限位或台盘参数。 |
| `.codex/complete-simulator-gap-report.md` | 在改代码前完成能力矩阵、DMU75 数据证据边界、优先级和分阶段实施计划。另建结构化请求、上下文扫描及 `.codex/plan-general-simulator.md`。 |
| `apply_patch`：`machine-models.js`、新机床配置测试 | 为现有机型增加轴类型/单位、行程长度、机床限位、显示范围、参数来源、验证状态和仿真参考坐标；校验器拒绝无效值、畸形定义及缺来源的限位。 |
| `apply_patch`：`dmg75-kinematics.js`、`sinumerik.js`、`app.js` | 将运动学函数装入可注入适配器，解释器仍默认 DMU75；普通编译、长程序和断点恢复显式传入 DMU75 适配器。 |
| `apply_patch`：`tests/machine-models.cjs` | 记录完整切换前后内存快照，并在比较20次切换前等待两个动画帧，避免首次 WebGL 几何上传影响基线。 |
| Node/Python 回归 | 新增配置与适配器测试 9/9；串行 Node 184 项中 181 通过、0 失败、3 跳过；JS 语法检查和 Python 编译通过。 |
| 浏览器回归 | `machine-models.cjs` 7/7；`sinumerik-native.cjs` 和 `sinumerik-native-workspace.cjs` 退出 0。第一次与其他浏览器任务并行时内存基线检测失败，独立复跑通过。后续确认是首次 WebGL 上传时机，测试已加入两帧预热并复验通过。 |

首批实现只建立通用配置和运动学注入基础。碰撞精确化、关节树、完整控制器语义和材料后端增强仍按计划推进，未将现状表述为完整仿真系统。

## 2026-11-23 通用仿真阶段接续（Codex）

依据既有差距报告，先补列当前开发前的缺口，再实施。工具发现没有 sequential-thinking、code-index、shrimp 或 Exa。用 PowerShell、rg、本地 Node/Edge 测试和制造商网页完成查证，机械零点与软限位保留来源标记。第一次网页抽取缺少 bs4，改用 Python 标准库，定位至制造商第二代的具体型号页。副本为 `.codex/dmg75-2nd-page-source.html`。本地 840D 基础手册第 14.10 节对照 PDF 第 432–433 页。

以 apply_patch 修改注册、装配、840D 解释、材料扫掠、扫掠不可用状态、碰撞检查缓存及浏览器测试。对长槽与长刃回转先重现漏切，再验证修复。用现有 Python 服务 8914/RTX 3070 Laptop 测逐块材料等价，以 Playwright 实际导入玉兔前缀和验收五轴运行，另检查独立页面恢复碰撞停机。各次通过、跳过、攻丝时序波动及重跑见同目录 testing.md。

## 2026-11-23 接续已中断的 STL、碰撞与控制器任务（Codex）

| 工具/操作 | 结果及证据 |
| --- | --- |
| 读取历史任务及 AGENTS (2).md、交接文档 | 恢复目标为通用可配置仿真阶段。确认 D:\CNC1 是活动目录，文档中的 D:\数控仿真系统 仅供读取；工作树没有 Git 元数据。本轮既有工作和用户数据均原地保留。 |
| 独立源码检查、Node 配置测试 | 从自定义网格导入与毛坯占用开始，查出坏 STL 失败状态、空网格工作区事务和跨系统保存契约的回归点；无损去料检查其后补入完整浏览器回归。 |
| 对照西门子本地手册 PDF 印刷页 220–222 | 原 AR 张角是已明示不支持的 840D 语义，不需猜测：按指定平面和 G2/G3 计算 AR 终点/圆心两种形式，扩充语法地址、能力矩阵与源行错误。 |
| apply_patch | 实施自定义毛坯预校验传递、跨系统无效 STL 清理、AR 弧、项目示例入口和 Qt 导出提示；并行修复三轴夹具圆柱角部误报、接通暂停姿态刀杆/刀柄与剩余高度场查询。 |
| 多代理专项 | 自定义 STL 核心、Edge 五轴/三轴实际文件工作流、碰撞和项目页加工示例分别独立实施与复核；详细各见 custom-stock-browser-report.json、resume-collision-verification.md、DMU75_STL_AR_DEMO-browser.json、qt-files-resume.json。 |
| Node、Playwright Edge、PySide6 | 串行全量 Node 246/246；UI 23/23、模型切换 7/7、教学 16/16、活切 6/6、闪烁/滚轮/独立控制专项通过；五轴例到 N100/M30，去 2,976 体素；STL 断点独立恢复 220/220。日志列在 testing.md。 |
| 桌面工作区 | 本地服务 8914 始终对应原进程 41228，本轮页面源码 SHA-256 与工作区相同。额外的 UI 服务仅本轮在 8765 启动，UI 测试完后已用 Ctrl-C 关闭；当前 8765 无监听服务。8914 未停止。 |
| 检查及回填失败退出 | 第一次 UI 运行时 8765 尚未启动，得到 `ERR_CONNECTION_REFUSED`；旧汇总误将 PowerShell 外层无错误记作退出 0。随后启动本轮服务并实际重跑，数据/ui-test-report.json 为 23/23 且无控制台错；resume-checks.json 已更正，不引用首次退出作为通过。STL 浏览器测试一处最初把无扩展名 Playwright 临时文件送入 NC 解码；显式以 five-axis.bo-cnc.json 上传后通过。 |

## 2026-11-23 碰撞排序与短段扫掠（Codex）

| 工具/操作 | 参数与输出摘要 |
| --- | --- |
| 只读代理审查 | `collision_test_design` 复现三轴毛坯候选 0.1625、后置夹具 0.775 及前置夹具 0.05625；`dmu_collision_scope` 复现 0.396 mm 五轴线段两端 clear、中点 collision、原扫掠 clear。另核实 DMU 当前姿态 CAD 部件交叠未接入运行检查。 |
| `apply_patch`：`scene.js` | 三轴保留解析夹具候选并与采样高度场接触顺序比较；Haas 固定轴无需回转枢轴，真实回转但无枢轴数据时返回 unavailable。 |
| `apply_patch`：`tool-collision.js`、`scene.js` | 体素非切削检查接受非负 `margin`，在窄相与 broad phase 加入扫掠余量；样本接触记录 `sweepMarginMm`。 |
| `apply_patch`：测试 | `tests/tool-collision.test.mjs` 新增长段内体素角部候选与外移净空；`tests/mill-stock-clearance-browser.cjs` 增加两机型 AUTO/MDI 碰撞先后次序及状态保持。 |
| Node、Edge、CUDA | 相关单测 21/21；Edge 14 项退出码 0、页面错误 0；串行 Node 248 项中 247 通过、0 失败、1 项 OCP 离线测试跳过。CUDA 专项在既有 8914/RTX 3070 服务通过。日志 `.codex/collision-order-full-node.tap`，浏览器报告 `.codex/mill-stock-fixture-order-browser-report.json`。 |
| 环境检查 | 工作区无 Git 元数据；本地 8914 的 HEAD 返回 200，归属既有进程 41228，本轮未终止。sequential-thinking、shrimp-task-manager、code-index、Exa MCP 未挂载，继续使用本地检索、Node/Edge 和只读子代理。 |

## 2026-11-24 DMU 静态 CAD 碰撞成本复核（Codex）

| 工具/操作 | 参数与输出摘要 |
| --- | --- |
| 读取既有 `.codex/cad-interference-browser-report.json` | 只读检查 70 对主轴/转台/夹具五姿态数据：冷 BVH 83.9 ms，热碰撞姿态 45.4–61.4 ms，无候选姿态 0.2 ms；A90/Y80/Z-20 有三角面接触。未运行或覆写报告。 |
| 源码调用链复核 | `dmg75-model.js` CAD 检查是异步适配器；`app.js` 的段检查同步执行。按当前成本不能把 CAD 窄相直接放入每个运行样本。 |

## 2026-11-24 连续碰撞最终回归与记录复核（Codex）

| 工具/操作 | 参数与输出摘要 |
| --- | --- |
| 相关 Node 单测 | `node --test tests/tool-collision.test.mjs tests/machine-definition.test.mjs`，本次重跑退出码 0，22/22 通过。 |
| 最终全量 TAP 复核 | `.codex/collision-order-final-node.tap` 汇总为 249 项、248 通过、0 失败、1 跳过；离线 OCCT 差集用例因未配置 `BO_CNC_OCP_PYTHON` 被条件跳过。CUDA 专项记录为 RTX 3070 通过。 |
| Edge 浏览器报告复核 | `.codex/mill-stock-fixture-order-browser-report.json` 解析通过，`pass=true`、错误 0、两模型共 14 项；此前浏览器执行退出码 0。 |
| 文档与结构化记录 | 更新最新审查依据和 `latestCollisionAudit`，并在 testing、verification、plan 与本日志中追加最终批次；保留 11 月 23 日早期批次统计。JSON 复解析通过。 |
| 未完成边界 | DMU 整机 CAD 接触尚未进入 AUTO/MDI。既有热碰撞检查约 45-61 ms、冷 BVH 约 84 ms，须先设计有预算的预检并验证恢复和长程序耗时。 |

## 2026-11-25 DMU75 示例 G641 ADIS 修复验收（Codex）

| 工具/操作 | 参数与输出摘要 |
| --- | --- |
| 读取任务交接、源码与既有测试 | 确认前序改动已支持 `G641 ADIS` 距离单位转换和仿真近似，并针对完整 `DMU75_MIXED_SURFACE_SIM.MPF` 建有回归；原 MPF 未在本轮修改。 |
| `ALL_TOOLS`、本地 `rg`、PowerShell | 确认 sequential-thinking、shrimp-task-manager、code-index、Exa MCP 未挂载；按项目已用的本地检索方式继续。确认 8914 由原 PID 41228 提供，本轮未重启或停止服务。 |
| 只读代理审查 | 审查未发现单位换算及路径模式对象隔离问题；建议覆盖 G641 与 G60/G64/CYCLE832 切换。本轮新增边界用例，断言过渡不跨模式。 |
| `apply_patch`：SINUMERIK 回归与 Edge 测试 | 新增路径模式切换测试和 `tests/sinumerik-adis-import.cjs`；浏览器结果写入 `.codex/sinumerik-adis-import-report.json`。 |
| 定向测试与语法检查 | `node --test tests/sinumerik-capabilities.test.mjs tests/sinumerik-native-semantics.test.mjs tests/sinumerik.test.mjs`：36/36 通过；五个受影响 JS/测试文件 `node --check` 全部退出 0。新增断言初版误用源行序号，修正索引后最终回归通过。 |
| Edge/Playwright 实际导入 | `node tests/sinumerik-adis-import.cjs` 退出 0；36,079 点、36,076 点保留 G641 模态、`issue=null`、回放启用、页面/控制台/HTTP 错误 0。 |
| 串行全量 Node | `.codex/adis-full-node.tap`：252 项、247 通过、0 失败、5 跳过。1 项因未配置 OCP Python 跳过；4 项因未设置 `BO_CNC_URL` 而跳过 CUDA 端点专项。 |
| 语义与质量记录 | 更新 `840d-semantic-coverage.md`、`testing.md`、`verification.md` 和本审查报告，列明本地手册依据、模拟范围及未实现的 ADISPOS。 |

## 2026-11-25 刀具管理与项目菜单清理复核（Codex）

| 工具/操作 | 结果及证据 |
| --- | --- |
| 读取 AGENTS (2).md、现有源码和历史记录 | 确认唯一工作目录为 `D:\CNC1`；工作区无 Git 元数据，因此以当前文件、测试输出和 SHA-256 作为留痕，不生成提交差异。sequential-thinking、shrimp-task-manager、code-index、Exa 未挂载，继续使用 PowerShell、rg、Node 和 Edge。 |
| `apply_patch`：刀具管理 | `app.js` 新增 `.tool-edge-create-row`，`styles.css` 将“新建 D 刀沿”按钮按内容宽度布局，避免窄屏把“新建刀沿号”标签逐字竖排。 |
| `apply_patch`：项目入口 | `showProjects()` 只保留三轴铣削、去料演示、车削、程序/工作区导入导出和子程序库；移除 STEP-NC 叶轮、DMU75/R50、圆弧/宏/刀补、几何补偿和 L 形毛坯专用入口及“请从此处重新打开”提示。底层工作区文件和 `applyWorkspace()` 能力仍可直接使用。 |
| `apply_patch`：当前说明 | `README.md`、`控制语义与对刀操作.md`、`demo/说明.md`、`demo/叶轮仿真说明.md` 改为直接打开 MPF/工作区文件的路径；历史 `verification.md` 仅保留审计事实。 |
| 定向验证 | `node --check app.js` 退出 0；`node tests/tool-edge-layout.cjs` 在 696/390 px 均通过；`node tests/project-menu.cjs` 保留入口 6 个、删除入口 0 个、页面错误 0；当前说明与 UI 源码静态扫描未发现已移除入口文案。 |
| ADIS 实际回归 | `node --test tests/sinumerik-capabilities.test.mjs tests/sinumerik-native-semantics.test.mjs tests/sinumerik.test.mjs` 为 36/36；`node tests/sinumerik-adis-import.cjs` 退出 0，`DMU75_MIXED_SURFACE_SIM.MPF` 生成 36,079 点、`issue=null`、回放启用、浏览器错误 0。 |
| 运行服务 | `http://127.0.0.1:8914/` 返回 200，PID 41228 为既有服务；本轮未重启或停止。 |
| 未完成验证 | `tests/impeller-simulation.cjs` 的完整 CPU 回放曾运行至约 8.9% 后因耗时主动中断，退出码 1；不作为本轮通过项。叶轮接口/工作区导入专项仍通过。 |

## 2026-11-25 收尾复核（Codex）

| 工具/操作 | 结果及输出摘要 |
| --- | --- |
| `node --check app.js`、定向 SINUMERIK 回归 | 语法退出 0；ADIS、G641 模态切换和完整 mixed-surface 轨迹 36/36 通过。 |
| `node tests/tool-edge-layout.cjs` | 696 px、390 px 均通过，标签保持横排且按钮不与输入区域重叠。 |
| `node tests/project-menu.cjs` | 退出 0；通用入口 6 个，删除入口 0 个，页面错误 0。 |
| `node tests/sinumerik-adis-import.cjs` | 退出 0；`DMU75_MIXED_SURFACE_SIM.MPF` 36,079 点、`issue=null`、回放启用、浏览器错误 0；报告 `.codex/sinumerik-adis-import-report.json` 已复解析。 |
| 静态文案与服务状态 | 当前源码/说明未发现指定删除入口文案；8914 仍由既有 PID 41228 监听，本轮未停止。 |
| 最终语法复核 | `node --check` 检查 8 个受影响 JS/测试文件，全部退出 0。 |

## 2026-11-25 DMU75_MIXED_SURFACE_SIM.MPF 刀路核验（Codex）

| 工具/操作 | 结果及输出摘要 |
| --- | --- |
| 独立解释脚本 | `.codex/verify-mixed-surface.json`：`issue=null`、36,079 点、36,078 块、36,072 工作段；方向向量单位误差 0；A 0–82.675°、C -132.561–259.815°；有限值错误 0。 |
| G641/ADIS | ADIS=0.05 mm；327 个过渡点；仅 1 条 `G641_SIMULATION_SUBSET` 诊断。 |
| 浏览器导入 | `node tests/sinumerik-adis-import.cjs` 退出 0，回放启用、浏览器错误 0。 |
| 刀路风险审查 | 源行 20072→20073 存在约 223.595 mm 的 `G1` 长进给段；未自动改写为 G0/退刀，故只确认仿真可用性，不作实机安全结论。 |

独立脚本最终复跑：`node .codex/verify-mixed-surface.mjs` 退出 0，报告 `passed=true`；临时点检查脚本已删除，保留 `.codex/verify-mixed-surface.mjs` 与 `.codex/verify-mixed-surface.json` 作为可复现证据。

## 2026-11-25 DMU75 mixed-surface 修正版刀路生成与验证（Codex）

| 工具/操作 | 结果及输出摘要 |
| --- | --- |
| `.codex/generate-mixed-surface-fixed.mjs` | 生成 `demo/DMU75_MIXED_SURFACE_SIM_FIXED.MPF`，原文件未覆盖；7 组过渡共 14 行 G1→G0，保留原首点附近安全起始约定。 |
| `.codex/verify-mixed-surface-fixed.mjs` | `passed=true`、`diffMatchesPlan=true`、`issue=null`；36,079 点、18 个快移点、无超过 50 mm 的非快速段；方向向量单位误差 0。 |
| `.codex/import-mixed-fixed.cjs` | Edge 实际导入退出 0；回放启用、浏览器错误 0；报告 `.codex/sinumerik-fixed-import-report.json`。 |
| 原文件校验 | 原始 MPF SHA-256 仍为 `E2291075DE24A9205657EC0B09D5F7BFBCA20CC96FA34A4A9CCE01A375E98EBC`。 |

修正版 SHA-256：`22811F70CA0F899C1ABC0E52D94584A454790DB7393E2E58FA3B7D14F72A712E`。原始程序头标注机床设置来源含 Spinner U5-600，已在验证记录中列为实机使用前需核实的配置风险。

## 2026-11-25 CNC 操作面板续作（Codex）

- 工作目录 D:\CNC1；已读取 AGENTS (2).md、原项目交接、Operate 手册对照与当前实现。现场目录没有 Git 元数据，保留既有 .codex 基线及所有源/CAD/用户存储。
- 工具发现：当前未提供 sequential-thinking、shrimp-task-manager、code-index，使用本地计划、rg 和源码/测试验证替代。MEMORY.md 关键词查询无命中，未依据记忆推断当前实现。
- functions/exec_command 分批读取 operate-keys/panel/machine、app、CSS、现有操作测试；view_image 核对用户 ERGOline 附图及实际页面截图。并行只读审查确认控制分区、手册范围、JOG 停止和键盘边界。
- apply_patch：补齐 HANDLE/连续与增量 JOG、倍率0%、动态 G/M/T/F/S 和通道原因。复用现有执行器和草稿。stopJog 统一取消面板持按定时器，改轴/改增量时停止。
- apply_patch：附图关系改为左侧电气/倍率、右侧 OP/通道键/字母数字键盘；INPUT 换行且不启动，INSERT 覆盖不吞换行；只读允许光标导航。
- 已执行 8 个相关 JS/测试语法检查退出0；定向 Node 7/7通过，日志 operate-panel-node.tap。
- 浏览器首轮在增加键盘前完整操作已通过；新增布局首两次发现 NC START 超出950px，调整键盘在通道键下方并分离音量附件后修正。新增连续 JOG 有一次测试取坐标时尚未稳定滚动，改为显式滚动并记录事件；新增只读导航测试因运行时重建输入框使光标回首位，改为先指定光标位置再断言。当前正在最终重跑，不将这些中途结果当作最终通过。
- 浏览器本地服务沿用 http://127.0.0.1:8914/；不重启、不停止既有进程。当前回归逐个运行，未使用 CI。

## 2026-11-25 CNC 面板最终收尾（Codex）

- 原有界面兼容回归 `node tests/ui.cjs` 最终退出0，23/23通过，浏览器/控制台错误0；日志 `.codex/operate-ui-run.log`，报告 `data/ui-test-report.json`。
- 交叉复核最终专项JSON、Node日志、界面报告，并生成 `.codex/operate-acceptance-20261125.json`；聚合断言退出0。
- 最后CSS紧凑调整后，`operate-editor.cjs`再次退出0；真实Qt退出0。语法复核9个JS/测试与Qt Python均退出0。
- 手册说明、context/structured-request、plan、testing、verification、review均已更新。既有8914/PID41228服务保留；本轮Playwright与Qt验证实例已退出，用户web-storage未清理。


## 2026-12-07 数字孪生开发 Agent（Codex）

本轮完成可复用开发 Agent：主入口 `agents/cnc-digital-twin/AGENT.md`，使用说明 README，六份引用覆盖整套架构、当前接口、材料/GPU、运动学/碰撞、预测/补偿路线、依据与验收；附源码哈希/符号索引及 `.cursor/agents/cnc-digital-twin.md`。Codex 采用显式读取主入口，未验证客户端自动注册。

本地文档检查通过：9份UTF-8 Markdown、2个frontmatter、24个本地链接、153处源码行号、43个源/资源配置哈希、58个关键符号；188个运行源码/配置/工具/测试文件基线保持一致。独立试读通过，示例路径问题已修复。具体证据 `.codex/agent-20261207/document-validation.json`、`testing.md`、`trial-read.md`、`review-report.md`。

本轮为文档与Agent整理，未运行UI/Qt/CUDA/几何回归，未修改运行源码、用户数据和原始CAD；未声称已实现超实时/全机CCD/力或变形预测/实机补偿。当前、历史、拟议、待标定四种依据在文档中分开。
## 2026-12-07 原生 HPC 升级专项（Codex）

实际按 H0、H1、H2 顺序开展。前置阅读、可用工具降级、原始命令及结果索引见 [专项合同](native-hpc/contract.md)、[决策](native-hpc/decisions.md)、[状态](native-hpc/status.md) 和 [项目验证](../verification.md)。阶段记录集中在 `.codex/native-hpc/`，工作根目录为 `D:\CNC1`。
