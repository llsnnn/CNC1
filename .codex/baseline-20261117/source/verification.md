# 控制语义与操作验证

日期：2026-11-12；执行者：Codex。范围：0iM 三轴铣削与 0iT 两轴车削。

## 2026-11-12 NC 功能补全：复合车削、固定循环、极坐标/镜像与 G66

本轮已将用户列出的 NC 语义接入同一轨迹、去料和操作执行链：

- **G71/G72 II 型**：检测主切削方向回退的凹槽轮廓，按每个切深沿完整轮廓输出分段粗车路径，保留 `roughType=2` 与轮廓段编号。
- **G76**：解析 P 字头的精加工次数、退尾倒角和刀尖角度；使用第二块 R 值表示锥度，输出斜向进刀、侧刃进给、退尾倒角和退刀路径。
- **固定循环**：0iM 补齐 G73、G74 左攻丝、G76 精镗、G77 反镗、G81–G89，并为攻丝、镗孔、主轴定向停止保留轨迹事件。
- **G15/G16**：在 G17/G18/G19 当前平面进行极坐标开关，X/Y（或平面对应轴）按半径/角度转成笛卡尔轨迹。
- **G50.1/G51.1**：按指定轴和镜像中心启用/取消镜像。
- **G66**：G28/G30 参考点返回、G70/G71/G72 复合车削、G74/G75/G76 特殊循环完成后触发模态宏；宏内部不会递归触发同一 G66。

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| 扩展语义回归 | 20/20；退出码 0 | `node --test tests/nc-extended.test.mjs` |
| 合并 NC 回归 | 79/79；退出码 0 | `node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs` |
| 现有动态链 | 浏览器 9/9、Qt 6/6、UI 23/23、教学 16/16 | `data/nc-extended-delivery.json` |

路径证据和 SHA256 见 `data/nc-extended-delivery.json`。II 型粗车采用离散轮廓路径，G76 已表达刀尖角度和进退刀语义；真实控制器伺服前瞻、PLC 和实体螺纹齿面仍属于模型层后续精化内容。

## 2026-11-12 全局闪烁与刀具颜色

用户反馈范围包括整窗/菜单明暗跳变，修复覆盖整个工作台及 0iM/0iT 两系统。

- 轨迹执行、机床动画、相机和 GPU 绘制统一在 Three.js 帧循环；场景静止后保留最后一帧。浏览器采样 350ms 前后均为 render frame 36，待绘制标记为 false。
- 普通菜单不再进入浏览器模态顶层，改用同一文档层和不透明遮罩；弹窗背景与 CNC 面板共享单一显示路径。桌面 WebEngine 页/宿主背景设为同色不透明底，本地静态资源禁用缓存。
- 0iM 铣刀切削体、刀杆和球头刀尖改成黄色；0iT 车刀刀片与刀杆改成黄色，银灰工件保持不变。

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| 浏览器菜单循环 | 六类菜单各 20 次，共 120 次；静止渲染帧数不变；renderer/canvas 不重建；异常与上下文丢失 0 | `data/ui-flicker-regression.json` |
| Qt 菜单与窗口合成 | 六类菜单各 20 次，共 120 次；原生窗口采样 1,269 次；六类静止整窗各采 6 帧且哈希一致；采样亮度均值 221.152835648153 | `data/ui-flicker-qt-regression.json`、`screenshots/global-render-*-qt.png` |
| 机床与刀具 | UI 23/23，含铣刀、球头刀、车刀黄色材质断言；视口无溢出 | `data/ui-test-report.json` |
| 既有操作链 | 教学 16/16、浏览器动态 9/9、Qt 动态 6/6、NC 79/79 | `data/teaching-verification.json`、`data/live-machining-report.json`、`data/live-machining-qt-report.json` |
| 语法 | JS 活动源码与浏览器测试通过 `node --check`；桌面和 Qt 测试通过 Python 编译 | 本机执行结果 |

代码和记录位于 D 盘。启动修改后的版本前请关闭已经运行的旧窗口，再双击 [启动界面.cmd](启动界面.cmd)。窗口采样覆盖本机 Qt WebEngine 和 Edge；未采集物理显示器硬件刷新周期。

## 2026-11-12 CNC 面板滚动闪烁修复

执行者：Codex。用户确认闪烁时机为打开或滚动 CNC 面板，本轮针对实际 Qt WebEngine 窗口和浏览器滚轮路径验证。

根因证据是 `MachineScene.resize()` 每次调用都会执行 Three.js `renderer.setSize()`，即使画布尺寸没有变化也会重置 `canvas.width/height` 并清空缓冲；原 CNC 面板还覆盖在透明 WebGL 画布上，滚动时两层持续参与合成。

修复内容：`scene.js` 改为不透明 WebGL 背景，只有真实 CSS 尺寸变化才 `setSize()`，布局变化后同一回调补帧；`styles.css` 将 CNC 面板与机床画布分到左右互不重叠区域，窄屏分为上方机床和下方面板；`app.js` 的窗口尺寸变化按刀尖聚焦状态只走一次必要的 resize/恢复路径。

| 实测 | 结果 | 证据 |
| --- | --- | --- |
| 实际 Qt 窗口真实滚轮 | 80 帧；滚动位置变化 80 次；静止 WebGL/Qt 合成画面各 1 种；滚动期间画布重置 0 次；上下文丢失 0 次 | `python -X utf8 tests/cnc_scroll_flicker_qt.py`；`data/cnc-scroll-flicker-diagnostic.json`；`screenshots/cnc-scroll-qt.png` |
| Edge 真实滚轮 | 80 帧；scroll 位置 2 种；画布布局 1 种；WebGL 画面 1 种；canvas 属性重置 0 次；上下文丢失 0 次 | `node tests/cnc-scroll.cjs`；`data/cnc-scroll-browser-report.json` |
| 既有动态链 | 浏览器 9/9、Qt 6/6；对刀、点动、主轴/刀具/工件动画、去料、切屑、声音、急停保持通过 | `data/live-machining-report.json`、`data/live-machining-qt-report.json` |
| 既有界面/语义 | UI 23/23、教学 16/16、NC 59/59；浏览器/Qt 菜单各 120 次通过 | `data/ui-test-report.json`、`data/teaching-verification.json`、`data/ui-flicker-regression.json`、`data/ui-flicker-qt-regression.json` |

本轮覆盖当前 Qt WebEngine、Edge SwiftShader 和本机桌面布局，未采集物理显示器每一次硬件刷新。打开面板允许发生一次真实布局 resize；正文滚动期间不再发生 resize 或画布缓冲重置。

## 当前交付：同屏对刀、模型动作与声音

CNC 面板改为非模态停靠；桌面左侧面板、右侧机床；窄屏为上方机床、下方面板。机床画布保留鼠标旋转、缩放和工具栏操作。标题下方机械坐标条不随面板正文滚动，JOG、手轮、MDI、AUTO、刀具与工作台位置同步。

主轴/铣刀、车床卡盘/工件、冷却喷流及切屑由实际控制状态驱动。手动进给和程序插补发生材料去除时才生成切削反馈。主轴、切削、冷却、进给声音复用 Web Audio；主轴倍率、声音开关和音量有效。保持停止进给/切削，主轴继续运转；M5/M30、急停、掉电关闭相关动作与声音。首次点击机床面板解锁音频。

| 本地验证 | 结果及证据 |
| --- | --- |
| 浏览器动态链 | `node tests/live-machining.cjs`：9/9，退出码 0；包括手动接触进给、模型轴联动、机床可见/鼠标操作、主轴/刀具/工件旋转、切削/冷却、倍率/静音/掉电、窄屏及系统切换；`data/live-machining-report.json` |
| 实际 Qt 桌面动态链 | `python -X utf8 tests/live_machining_qt.py`：6/6，退出码 0；使用 WebEngine 渲染子控件接收真实鼠标事件，验证点击、模型、去料、声音波形、保持、急停；`data/live-machining-qt-report.json` |
| NC、UI、教学回归 | NC 59/59、UI 23/23、教学 16/16，退出码均为 0；日志 `data/live-machining-nc.log`、`data/live-machining-ui.log`、`data/live-machining-teaching.log` |
| 菜单闪烁回归 | 浏览器 120 次、实际 Qt 120 次，均退出码 0；renderer/canvas/既有图标节点保留、静态标题各六帧一致、错误与上下文丢失为 0；`data/ui-flicker-regression.json`、`data/ui-flicker-qt-regression.json` |
| 语法 | `node --check app.js`、`scene.js`、`tests/live-machining.cjs`；`python -m py_compile desktop.py tests/live_machining_qt.py tests/ui_flicker_qt.py` 均通过 |

实际桌面采样：主轴 RMS=0.002236，切削 RMS=0.002635，切削采样去除深度=0.57147 mm，可见切屑=6；保持后切削增益=0、主轴继续运转，急停后 RMS=0。波形采样位于连接系统音频输出的混音节点；没有采集扬声器的空气声。声音为合成反馈。去料沿用铣削高度场和车削轴对称轮廓，旋转为便于观察的显示速度。

Qt 截图：`screenshots/live-cnc-qt.png`、`screenshots/live-cnc-qt-cutting.png`；浏览器截图：`screenshots/live-cnc-mill.png`、`screenshots/live-cnc-turn.png`、`screenshots/live-cnc-mobile.png`。关闭旧窗口后双击本目录的 `启动界面.cmd` 加载本轮结果；详见 [控制语义与对刀操作](控制语义与对刀操作.md)。

本轮验收账本：`data/live-machining-delivery.json`。以下保留此前的菜单修复和控制语义记录。

## 二级菜单闪烁修复

已处理全局 Lucide 反复替换 SVG，以及弹窗/遮罩/悬浮面板背景模糊与 WebGL 叠加的合成问题。已转换的图标移除转换标记，后续只处理新占位节点；弹窗和面板使用实色背景，保留 Z 轴强调色及原有仿真动画。

浏览器与实际 PySide6 Qt 桌面分别完成 120 次菜单开关，覆盖 CNC、项目、程序、刀具、设置及其工件子页、视窗视图。已有图标身份、renderer、画布尺寸/布局稳定，未发生脚本错误或上下文丢失；Qt 每次验证画布保有可见像素。两种宿主静态标题各 6 帧像素一致。既有 UI23、教学16、NC59 项全部通过。

复现命令：`node tests/ui-flicker.cjs`（使用 `BO_CNC_URL` 指定本地资源服务）；`python tests/ui_flicker_qt.py`（独立启动实际桌面窗口，测试完成自动关闭）。报告：`data/ui-flicker-regression.json`、`data/ui-flicker-qt-regression.json`；截图：`screenshots/ui-flicker-menu.png`、`screenshots/ui-flicker-qt-menu.png`。物理显示器逐帧输出未采集。

关闭已打开的旧版本窗口，再运行本目录的 `启动界面.cmd` 加载修复。以下为控制语义原有验证记录。

本轮交付将块解释、机械坐标、刀尖坐标、偏置表、操作面板和场景执行接通。启动顺序为电源、复位、伺服、REF 回参考点、JOG/HANDLE 对刀、关闭舱门、MDI/AUTO 运行。详细操作见 [控制语义与对刀操作](控制语义与对刀操作.md)。

## 结果与证据

| 检查 | 本地命令/报告 | 结果 |
| --- | --- | --- |
| 数学与语义单元回归 | `node --test tests/program.test.mjs tests/nc.test.mjs`；`data/nc-tests.log` | 59/59，退出码 0 |
| 面板示教链 | `node tests/teaching.cjs`；`data/teaching-verification.json` | 16/16，退出码 0；上电、按轴对刀、实际刀长、REF 机械点、AUTO 模态继承、辅助状态、MDI/AUTO 切换、单段圆弧、宏/G66、子程序库、保持/复位、车刀几何 |
| 工作台功能回归 | `node tests/ui.cjs`；`data/ui-test-report.json` | 23 项，含模型净空、去料、系统切换与 7 种视口 |
| 主轴动作 | `node tests/independent-controls-smoke.cjs`；`data/controls-final.log` | 0iM 转角 5.5、0iT 转角 3，退出码 0 |
| JS 与 Python 语法 | `node --check` 活动模块与测试；`python -m py_compile desktop.py` | 退出码 0 |
| PySide6 桌面 | `desktop.py --screenshot screenshots/desktop-semantics-smoke.png --quit-after 18` | 退出码 0，stderr 为空，画面已查看 |
| 原版静态输入 | `data/original-program-intake.json` | 铣 67/82、车 60/72；记录 SHA256、点数与诊断 |

单元测试包括三平面恒定半径、弧方向/短长弧/整圆/螺旋、直径 X 与半径 I、工件系、长度/磨损、半径拐角、空变量、间接变量、角度函数、位运算、循环跳转、两种宏传参、局部变量栈、G66 定位触发/取消、钻孔/粗车/切槽/螺纹路径与非法输入。原版 EX10 的 5,803 个坐标与已保存坐标逐项一致。

## 原版依据

既有反编译 `00489050.c`（G 分派与模态）、`004e8220.c`（宏控制流）、`0048e840.c`（401×4 偏置布局）用于语义适配；直接使用原版 G41/G42/G51/G81/G82/G83、O9000/O9012 输入回归。路径和哈希在 `data/semantics-sources.json`。本地 `0i-m.pdf` 是维护手册 B-64310CM/01，手册证据在 `data/manual-semantics-evidence.json`。

## 验收范围

本轮已完成可操作的启动、坐标/刀补和手动接触测量链，并补入 G71/G72 II 型凹槽轮廓、G76 刀尖角度进刀与退尾路径、0iM G73/G74/G76/G77/G81–G89 固定循环、G15/G16 极坐标、G50.1/G51.1 镜像及 G66 特殊触发。扩展语义 20/20、合并 NC 回归 79/79。对刀通过操作者把刀尖移到已知接触点再测量写入，当前没有自动接触捕获。

原版静态输入接受数只反映解析结果；未执行所有原版程序的动态坐标差分，不能据此计算整套软件完成比例。模型净空采用采样包围盒，材料去除分别采用铣削高度场与车削轴对称轮廓。

审查记录：[.codex/review-report.md](.codex/review-report.md)；命令留痕：[.codex/operations-log.md](.codex/operations-log.md)。

最终交付账本：`data/semantics-delivery.json`，包含测试数量、退出码、桌面 stderr 大小和活动源码 SHA256。测试临时服务已关闭，使用 `启动界面.cmd` 启动桌面版。

## 2026-11-16 运行边界复核

当前桌面入口只启动本地 HTTP 服务和 PySide6 页面，浏览器页面只读取工作区自身资产；没有外部仿真进程启动、窗口注入或消息转发链。测试使用 `assets/reference_programs` 中的 9 份 NC 参考样例，旧缓存已移出当前加载目录。`node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs` 结果为 81/81，边界测试 2/2；活动源码扫描未发现目标品牌标识。
桌面短启动命令 `E:\Python3\python.exe desktop.py --quit-after 5` 退出码为 0；活动缓存目录由启动器重新生成，约 856 KB，内容扫描无目标标识。

## 2026-11-16 切削表面连续性与精度

常用120×100 mm铣削毛坯高度场网格间距0.4 mm，超大毛坯根据220,000顶点上限自适应放宽采样。平底刀按当前已走过子段的扫掠范围取最低切削面，球头刀按球冠包络计算；竖直下刀在回放过程中渐进增加切深。去料计数与最大切深改为增量维护，`inspectMaterialRemoval()` 不再逐帧扫描整个高度场。车削轮廓轴向步距0.5 mm，回放复用原 `LatheGeometry` 并只上传变更轮廓带及相邻法线。

验证命令：`node --check scene.js app.js tests/ui.cjs`；NC/程序/边界测试 81/81；`node tests/ui.cjs` 浏览器回归 23/23；`E:\Python3\python.exe -m py_compile desktop.py`；桌面截图冒烟命令 `E:\Python3\python.exe desktop.py --screenshot screenshots\cutting-fidelity-desktop.png --quit-after 18` 退出码0。新增回归记录接触切深0 mm，进度1%/5%/10%时切深0.05/0.25/0.50 mm；球头中心切深大于距中心2 mm处的1.8倍；铣车统计与全量轮廓扫描一致，几何对象保持复用。浏览器明细见 `data/ui-test-report.json`，执行记录见 `.codex/testing.md`，审查见 `.codex/review-report.md`。
