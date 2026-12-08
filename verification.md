# 控制语义与操作验证

## 2026-11-19 叶轮 AP238 → DMU75 / 840D 联动仿真（Codex）

在 D:\CNC1 转换 `demo/impeller_alternate_1.238`，原文件SHA256保持 `8f8b4abef275a83f720c942e75d20e768ba50570e4c57532677bf9bbaddd9d1b`。完整输出为 `demo/DMU75_IMPELLER_FULL_SIM.MPF` 与同名 `.bo-cnc.json`，另有 ROUGH / SEMI / FINISH 三组。项目页“STEP-NC 叶轮”可直接打开，配置Ti6Al4V、Ø160×92圆柱、G54和T7/9/8/10。

完整124工步（44/28/52）共255520源CL端点全部保留，按workingstep分度展开，并增加26916个插补点。用独立Three.js双枢轴逆变换逐源点验证；插补另采0.37、0.63位置，通过0.0101mm / 0.0201°阈值。完整程序287765解释点全部通过当前总装滑座支承范围检查。实际界面独立抽检2012点，最大CL偏差0.0000016472mm，刀轴向量差1.20e-8。

浏览器按同一个插补器加速运行完整程序至M30，经历 T1→T7→T9→T7→T8→T10，换刀retract/index/exchange/engage四阶段可见；峰值4775rpm、主轴挂点间隙0，A/C组合姿态通过，终点A0 C0、Z300且主轴停止，无脚本错误。加速只用于测试，未改变输出F/S。三阶段入口、圆角/锥球刀编辑、G54错配后提示与修正启动均通过；同名目录、配额恢复、会话大程序导出和五种T字写法另作浏览器验证。

本轮原Node测试96/96，叶轮专项7/7；UI23/23、教学16/16。Qt原五轴面板与完整叶轮工作区均实际启动通过：完整工作区287765点、圆柱/材质/刀表/导轨及WebGL正确。完整叶轮Qt测试使用项目内隔离profile，不写用户data/web-storage。buildMill/buildTurn与本轮基线逐字一致。详细命令、退出码与日志见 `.codex/testing.md`，运行说明见 `demo/叶轮仿真说明.md`。

源毛坯placement与成品不一致，本次以成品包络建立替代Ø160×92毛坯，统一CL的Z+38.148899254016。原CAM刀具参考点、负S旋向定义未确认，按仿真刀尖和M4约定。未输出784测量与10探针移动工步为切削。当前高度场不能表达叶轮薄叶片/倒扣，配套工作区明确“不去料”；未声称完成精密叶轮体积切削、实机后置或碰撞认证。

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

## 2026-11-17 Haas 精细模型与模型切换交付

执行者：Codex；唯一工作目录：`D:\CNC1`。本轮保留原始 CAD `haas/`，并从旧目录迁入源码后建立 `.codex/baseline-20261117/manifest.json` 和只读源码快照；目标目录无 Git 元数据，因此以文件哈希作为基线。原始 19 个 CAD 文件转换前后 SHA-256 全部一致。

### 已交付

- 模型注册和选择位于 `machine-models.js`、`app.js`、`index.html`、`styles.css`；`mill` 可选原铣床/Haas，`turn` 保留原车床。首次启动、旧工作区和缺失选择均回到原模型。
- 空闲切换只替换装配根节点，保留程序、坐标、偏置、刀具、毛坯、高度场、刀路、切屑、主轴/门状态及 `renderer`/`stock`/`tool`/`path` 引用。AUTO/MDI/REF/JOG/HANDLE 和保持待续期间锁定切换。
- Haas 正式资源为 `assets/machines/haas/haas.glb`、`config.json`、`conversion-report.json`：49 个实体节点、81 个材质 primitive、117326 个三角形、源 STEP `CNC.STEP`。`.codex/haas-calibration-glb-validation.json` 显示 1813 个源面均有三角化、边界误差 0 mm，且 `globalCoordinatesRetained=true`、`worstDifferenceMm=0`；没有采用早期探索 GLB。
- 运行时几何校验：`mountGap=0`、`stockTableGap=0`、刀尖相对工件坐标保持；X/Y/Z 方向与现有控制链一致。`sourceRotor=false`、`manufacturerTravelVerified=false`，碰撞使用显示 AABB 代理，限制已写入 `.codex/haas-assets.md` 和 `.codex/machine-model-integration.md`。
- 资源异常处理覆盖损坏 `config.json`、GLB 读取失败、快速重选和本地存储写失败；候选实例失败会释放并保留当前模型，切换成功但持久化失败会显示“选择未能保存”而不误报载入失败。

### 本轮验证结果

| 验证 | 实际结果 | 证据 |
|---|---:|---|
| JS/Python 语法 | 7 项 JS + 5 项 Python，全部退出码 0 | 本轮命令输出；`.codex/testing.md` |
| NC/程序/边界 | 81/81，退出码 0 | `node --test ...` |
| 浏览器 UI/教学 | 23/23、16/16，页面错误 0 | `data/ui-test-report.json`、`data/teaching-verification.json` |
| 模型烟测/专项 | 8/8、7/7，页面错误 0 | `data/ui-model-smoke-report.json`、`.codex/machine-models-report.json` |
| Haas 实时业务链 | 10/10，页面错误 0；手动切削去除 484 顶点、最大深度 1.257 mm | `data/live-machining-report.json` |
| 资源/持久化异常 | 3/3，页面错误 0 | `.codex/model-resource-failure-report.json` |
| 浏览器闪烁/滚动/独立控制 | 菜单 120 次、滚轮 80 帧、独立控制退出码 0 | `data/ui-flicker-regression.json`、`data/cnc-scroll-browser-report.json` |
| Qt WebEngine | 菜单 120 次、滚轮 80 帧、动态链 6/6，退出码 0 | `data/ui-flicker-qt-regression.json`、`data/cnc-scroll-flicker-diagnostic.json`、`data/live-machining-qt-report.json` |
| Qt 启动 | `desktop.py --quit-after 5` 退出码 0 | 本轮命令输出 |
| 性能/重复切换 | 首次载入 2896 ms、首次 Haas 切换 48 ms；20 次后 GPU geometries 257、textures 3、errors 空 | `.codex/haas-performance.json` |

Qt 回归输出中有 Chromium 磁盘缓存“拒绝访问”警告，但测试报告 errors 为空、功能断言通过；该警告属于当前运行账户的缓存目录权限，不影响本地页面验证。性能数据来自 Edge SwiftShader 软件渲染，单次长帧已保留在报告中，不能外推物理 GPU 帧率。

### 复现

```powershell
Set-Location -LiteralPath 'D:\CNC1'
& 'E:\Python3\python.exe' desktop.py --browser --port 8766
$env:BO_CNC_URL = 'http://127.0.0.1:8766/'
$env:BO_CNC_MODEL = 'haas-mill'
& 'E:\node\node.exe' tests/machine-models.cjs
& 'E:\node\node.exe' tests/live-machining.cjs
& 'E:\node\node.exe' tests/model-resource-failure.cjs
```

设置页进入“机床模型”即可切换；车削系统不显示 Haas。转换只在需要更新资源时运行 `tools/cad_converter/README.md` 中的离线命令，普通启动不依赖 CAD 软件。交付结束时已关闭本轮端口 8766 服务。

### 仍然存在的限制

源 STEP 是单一 PRODUCT 的 49 个实体，未提供完整装配 occurrence、滑鞍/丝杠、独立主轴转子、厂家行程或真实碰撞精度；三个 OCCT 无效实体未删除但其网格已保留。Haas 显示和切削联动已通过仿真状态验证，不能据此宣称真实机床运动学、厂家软限位或碰撞认证。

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

## 2026-11-17 换刀动画与正确联动

执行者：Codex；工作目录：`D:\CNC1`。

已完成 `M6` 换刀状态机和实际刀具联动。原铣床与 Haas 均按 retract → index → exchange → engage 四阶段执行；换刀期间后续轴插补被阻塞，主轴/冷却关闭，进给保持可冻结并继续；复位会把逻辑刀号归一到实际仍装刀具。Haas 刀库仅旋转 CAD 有证据的 21 个重复刀位实体，分度轴为 CAD X。

| 验证 | 结果 | 证据 |
|---|---:|---|
| Node 语义回归 | 85/85，退出码 0 | `.codex/tool-change-node-tests.txt` |
| 浏览器换刀专项 | 7/7，errors=0，退出码 0 | `data/tool-change-report.json` |
| UI/教学/实时加工 | 23/23、16/16、9/9；页面错误 0 | `data/ui-test-report.json`、`data/teaching-verification.json`、`data/live-machining-report.json` |
| 模型/资源异常 | 7/7、3/3，errors=0 | `.codex/machine-models-report.json`、`.codex/model-resource-failure-report.json` |
| 闪烁/滚动/独立控制 | 菜单 120 次、滚轮 80 帧、铣车独立控制均退出码 0 | `data/ui-flicker-regression.json`、`data/cnc-scroll-browser-report.json`、命令输出 |

专项还验证了 Haas 去料高度场换刀前后 FNV 散列保持 `75551:335918d1`；T5 实际刀号、逻辑状态、几何和侧栏一致；T6 长刀 `physicalLength=40` mm 时刀尖 Z 从 50 mm 到 10 mm，主轴机械接口保持不变，挂点间隙为 0。

限制：源 CAD 未提供真实交换臂、厂家换刀轨迹、软限位或碰撞认证，因此 Haas 刀库动作是有几何依据的显示分度，不宣称厂家运动学认证。

## 2026-11-17 SINUMERIK 840D sl 静态分析

对 `D:\Program Files (x86)\Siemens\SinuTrain\SinuTrain Workbench` 做了只读 PE/CLR 分诊和托管程序集反编译。修正后的目录统计为 16 个 CLR PE：12 个 IL-only、4 个 mixed-mode；14 个原生 PE。ILSpy 8.2.0.7535 在 `.codex/tools` 安装成功，对 8 个程序集导出 8 个 `net48` 项目（2357 个文件，13,607,110 字节）。关键词扫描未在导出代码中发现 RTCP、五轴、刀库或换刀语义。WPF 源码只证实机器/版本管理和 MCP 面板命令路由；mixed-mode 输出不能当原生源码使用。

验证输出详见 `.codex/testing.md`，反编译和证据边界详见 `.codex/sinitrain-triage.md`。当前没有从该 Workbench 子目录验证出五轴插补、DMU 75 运动学或换刀模型；不能以此声称已经接入 SINUMERIK 五轴仿真内核。

## 2026-11-19 五轴模块重建

Codex 在 NX 中打开德玛吉-DMU-75mono五轴模型_stp.prt，确认 179 个装配实例（含根）、129 个实体。新 GLB 为 428463 个三角面。逐件网格边界与 NX 实体边界的最大差为 0.079 mm。头罩饰件的一处修剪面有局部开边，范围约 4.21 × 0.35 × 0.08 mm。几何清单、坐标和材料来源见 `assets/machines/dmg75/assembly.json`。

旧版五轴加载了失去装配位置的分体网格，并复用了 Haas 的实体编号和刀库设定。五轴使用的文件现为 `assembly.json` 与 `dmu75-nx-assembly.glb`。旧记录中“DMU 有 21 个槽位”的判断撤回。本地控制器支持 T1–T32，实机刀库容量待核对。M6 演示主轴回缩、刀具更换和复位，厂家换刀机构和 RTCP 尚未标定。

本轮在实际浏览器测量八个运动或静止部件的世界坐标，覆盖 XYZ 单轴、组合移动、A/C 正反向及复零。主轴鼻端环面与刀柄顶面的三维间隙小于 0.001 mm，组合姿态 A20° C80° 时刀尖和轨迹终点重合。舱门沿自身圆弧开闭。关闭 TRAORI 时，显示刀路按每个采样时刻的姿态变换到工件上。材料去除仍采用高度场近似。

| 检查 | 实际结果 |
|---|---|
| Node 全套 | 95/95，退出码 0，记录在 `.codex/dmu75-node.tap` |
| 五轴整机、机构、舱门、六刀、联动轨迹 | 5/5，页面错误 0，数值在 `.codex/sinumerik-five-axis-report.json` |
| 840D 面板和操作 | MPF、五轴实际值、REF、JOG、MDA、复位、近景、资源失败和恢复切换通过 |
| 桌面窗口 | PySide6 实际窗口读取 sinumerik-840dsl、5 轴、428463 面，WebGL 有效，模型挂点间隙为零 |
| 导轨几何 | 两个有效姿态通过。对 XYZ 分别输入远离导轨的目标均返回对应轴的几何错误 |
| 既有模型 | 实时加工 9/9、模型切换 7/7 通过 |

## 2026-11-18 SINUMERIK 840D sl / DMG75 验收（历史版本，已由总装重建替代）

五轴入口使用 `sinumerik-840dsl` profile 和 DMG75 CAD。SINUMERIK 解析器复用 DMG75 的 A(X)/C(Y) 刀轴向量函数；台面、毛坯和刀路在 A/C 轨迹后保持共同姿态矩阵。覆盖范围是项目内显示级联动和已实现的 ISO/NC 子集。

| 检查 | 命令/报告 | 结果 |
|---|---|---|
| Node 全套 | `node --test tests/*.test.mjs` | 92/92，退出码 0；含刀轴函数一致性、六个实际 M6、A/C 增量姿态、槽位边界及不支持指令诊断。 |
| 五轴浏览器 | `node tests/sinumerik-five-axis.cjs` | 3/3，页面错误 0；加载 profile/CAD、六次换刀、刀库动画分度、主轴/冷却关闭、台面/毛坯/刀路共享姿态矩阵。 |
| 机床模型浏览器回归 | `node tests/machine-models.cjs` | 7/7，页面错误 0；模型选择、状态保持、快速切换和 20 次资源上限断言。 |
| 服务清理 | 查询 `.codex/server.pid` 对应 PID 和 8766 监听 | PID 53668 已退出，端口无监听。 |

CAD 配置含 **21 个显示槽位**，现有资料不能确认 DMG MORI 厂家刀库额定容量。六刀样例从仿真默认 T1 开始，依次 T2、T3、T4、T5、T6、T1，执行六个 M6。

剩余边界：STEP 内部多数标识为 DMU65，缺少已核实的 C 轴 datum、方向/枢轴、厂家行程与 RTCP 定义；`TRAORI`/`CYCLE800` 不支持并会返回诊断。SinuTrain Workbench 目录反编译得到 UI/管理代码及 mixed-mode 包装，但未验证到 Siemens 数控内核或五轴仿真实现。以上显示级通过不代表厂家运动学、实机安全或碰撞认证。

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

原机 OEM 键位、PLC 和回参考方向待 DMG MORI 资料确认。本仿真各轴使用正方向键触发参考序列。证据位于 `screenshots/840d-operate-dmu75.png`、`.codex/operate-operator-report.json`、`.codex/operate-program-memory.json`、`.codex/operate-editor-report.json` 和 `.codex/sinumerik-five-axis-report.json`。

## 2026-11-19 编程手册核对与操作提示链

执行者 Codex。使用根目录 `SINUMERIK_840D_sl_828D基础部分_编程手册.pdf` 的 PDF 文本抽取复核，印刷页 53（PDF 第 55 页）确认新建、编辑、选择、单段、启动是分开的步骤，测试报警须先复位；印刷页 59–67（PDF 第 61–69 页）确认 T 预选、M6 换刀、D 刀补、主轴和冷却的顺序；印刷页 410（PDF 第 412 页）确认增量测量系统开机后必须先回参考点，之后才可编程运行；印刷页 411–412（PDF 第 413–414 页）确认固定点运行前必须完成回参考、行程范围和补偿/转换前提；印刷页 608（PDF 第 610 页）确认 JOG 包含点动与回参考，MDA 是独立程序段并用 NC START 执行；印刷页 623、626（PDF 第 625、628 页）确认 AUTO 先选零件程序以及运行方式和动态软键。

Operate 面板新增“下一步”提示链，覆盖电源、急停、RESET、伺服、REF POINT、逐轴回参考、舱门、AUTO/MDA、MDA 空输入、编译报警、CYCLE STOP 后续行、参数只读、编辑保存和程序选择。专项 `node tests/operate-guidance.cjs` 在干净端口通过 19 项，失败操作不改变轴位置、模式或程序；报告为 `.codex/prompt-chain-report.json`，截图为 `screenshots/operate-next-action.png`。

本轮干净端口回归：`node --test tests/*.test.mjs` 95/95；`node tests/sinumerik-operator.cjs` 通过；`node tests/sinumerik-five-axis.cjs` 5/5、errors=0；`node tests/operate-editor.cjs` 通过；`tests/dmu75_qt.py` 退出码 0，428463 面、5 轴、挂接间隙 0、WebGL 正常。PDF 语义与实现边界见 `.codex/operate-manual-check.md`。测试端口 8775 已在收尾时关闭。


## 2026-11-19　刀具编辑、主轴与 R50 球面（Codex）

车、铣、五轴分别编辑及装入 T12 后重载，名称、刀号、半径、实际刀长差或车刀几何均恢复。三轴 H 长度 7.75 mm 单独核对通过。手动启动时的 800 r/min、正反向角位移、停止后角度恒定和静止的主轴箱已通过帧采样验证。两套样例以程序 S3000 运行至 M30 并停止主轴。

| 程序 | 原刀轴向量端点数 | 反算刀尖最大误差 mm | 去料顶点 | 最大切深 mm |
| --- | ---: | ---: | ---: | ---: |
| AIR_SIM | 1764 | 0.00000129 | 0 | 0 |
| FIN_SIM | 1764 | 0.00000136 | 4320 | 2.150825 |

偏差是当前仿真总装中的逐端点比对。采用高 30 mm 的矩形毛坯与 T2 Ø6 球刀，FIN 的中心剩余高度约 −0.00004 mm，X8 Y8 位置约 −1.297 mm。R50 样例刀具不匹配时显示可操作的修正步骤，更正后可以启动。机床总装使用展示轴线，不包含实机 PLC 或通用 TRAORI。

专项输出见 .codex/tool-library-r50.json。Node 96/96、浏览器 UI 23/23、教学 16/16、DMU 五轴 5/5。本机 Qt 实测 WebGL 正常、428463 个三角面、主轴挂接间距 0，终端退出 0。记录见 .codex/tool-demo-qt.log 与 .codex/testing.md。本轮测试服务 8789 已关闭并复核无监听。

## 2026-11-19 稀疏体素五轴去料内核

执行者 Codex。`sparse-voxel.js` 使用稀疏分块 `Uint8Array` 保存材料，仅重建切削影响的块及其共享边界块；Three.js 只负责分块表面显示。内核支持 box/圆柱毛坯、平底刀、球刀、圆角刀、锥球刀、A/C 姿态插值、局部更新和 reset 重放。五轴场景的刀位与刀轴先经 DMU75 `workLocal` 反变换到工件坐标，再执行扫掠。

| 检查 | 命令或结果 |
| --- | --- |
| 内核单元测试 | `node --test tests/sparse-voxel.test.mjs`，5/5，退出码 0；覆盖四类刀具、圆柱边界、A/C、局部脏块、锥球刀末端包围盒和 reset。 |
| 全量 Node 回归 | `node --test tests/*.test.mjs`，109/109，退出码 0。 |
| 五轴完整叶轮 | `node tests/impeller-simulation.cjs`，124 个工步至 M30，756 个虚拟帧，页面错误 0；默认 1 mm 体素去除 1,167,326 mm³，保留 682,610 个体素。 |
| 侧壁/倒扣 | A90/C90 CAD 反变换样例去除 420 mm³；上方、下方、侧壁及后壁材料保留，回退和重放去料量一致。 |
| 性能 | 120 段倾斜扫掠约 4,061 ms → 212 ms，脏块 305 → 141；当前锥球末端包络修正后的复测为 166,798 个去除体素，见 `.codex/sparse-voxel-current-benchmark.json`。 |
| 桌面工作区 | `tests/impeller_qt.py` 退出码 0，287,765 点、1 mm 体素、WebGL 有效。 |

完整证据见 `.codex/voxel-app-verification.md`、`.codex/impeller-simulation-report.json` 和 `screenshots/impeller-voxel-complete.png`。1 mm 体素是离散近似，显示结果不等同于源成品 BREP；源程序采用替代圆柱毛坯、假设刃长和当前 DMU75 显示运动学，不能作为实机加工或碰撞认证。

## 2026-11-19 材料实时性与三维实体复核

执行者 Codex。`scene.js` 将切削限制在每帧 5 ms、局部网格限制在每帧 3 ms 并保留材料游标继续追赶；暂停及时间轴定位不再同步遍历整段轨迹。用户看到的工件来自每个占用体素的暴露表面网格，工具扫掠会修改材料占用和体积计数。

Radeon D3D11 实播测得帧间隔 p95 12.2 ms、切削 p95 3.1 ms、网格 p95 2.1 ms、绘制 p95 5.3 ms，pendingSegments 峰值为 0。时间轴回退同步 4.7 ms；前跳同步 7.1 ms，之后 326.7 ms 完成追平。全量测试通过 Node 113/113、UI 23/23、体素专项 9/9。完整 287,765 点叶轮程序至 M30，去除 1,167,326 mm³，剩余 682,610 体素；A90/C90 侧切倒扣样例去除 420 mm³，回退重放一致。

表面采用默认 1 mm 体素，是真实体积差集的离散边界而非平滑 BREP；设置页的 0.5 mm 会约增加 8 倍体素数量。现有帧数据不足以证明需要 GPU 计算，桌面 Qt WebEngine 的 WebGPU 适配器也不可用；保持 GPU 用于 WebGL 绘制。本轮报告：`.codex/voxel-optimized-v3-report.json`、`.codex/impeller-simulation-report.json`。最终网格图：`screenshots/impeller-voxel-complete.png`。

## 2026-11-19 严格游标同步与卡顿复测

执行者 Codex。最新 `.codex/voxel-sync-delivery-report.json` 验证 AMD Radeon D3D11 上的 1 mm 稀疏体素加工：刀尖与材料显示进度最大误差为 0，待处理切削段峰值为 0；6 个改变的分块全部绘制且不透明。播放中的一次检查显示 2,519 个体素去除；暂停追平后内核与显示均为 2,706 个体素，网格积压为 0。

同一实播的帧间隔 p95 为 20.9 ms，最大值 118 ms；CPU p95 4.7 ms、渲染 p95 7.0 ms、切削 p95 4.3 ms、网格 p95 3.1 ms。故体素内核耗时不是已证实的最大帧卡顿原因，帧间隔仍有可见停顿，报告没有确定归因。Qt 6.11.2 / Chromium 140 可用 WebGL2，但默认和高性能 WebGPU 计算适配器均不可用；当前机器不能验证 WebGPU 计算加速。

材料由稀疏体素占用和暴露表面网格表示。默认 1 mm 分辨率会在曲面留下台阶。GPU 能力探测见 `.codex/voxel-qt-gpu-capability.json`，实播与限制见 `.codex/voxel-app-verification.md`。全量 Node 119/119 与体素专项 12/12 通过。最终版本的完整叶轮快进验收见 `.codex/impeller-sync-delivery.json`。287,765 点在 18,025 个虚拟帧后到达 M30，内核和显示均去除 1,167,326 mm³。A90/C90 侧切 420 mm³ 空腔的网格回退及重放精确一致。
## 2026-11-19 叶轮原始毛坯、刀具轮廓与 CUDA

执行者 Codex。以 AP238 `id25329` 的封闭预成形实体代替圆柱。1 mm 初始材料为 812,936 mm³，0.5 mm 为 812,732.75 mm³，源 CAD 为 812,647.703 mm³。源刀路维持既有基准对齐及 A/C 轴心。1 mm 完整回放执行 287,765 点和 124 工步，到达 M30，去除 393,768 mm³，最终剩余 419,168 mm³。中心孔和凸台正确保留，顶部外圈 96 个抽查点均为空。详见 `.codex/impeller-preform-audit.md` 与 `.codex/impeller-preform-final-full.json`。

切削刃统一按标称截面显示和去料。正常切削按体素中心求差，刀杆和刀柄不参与去料。1 mm 的源刀路直接复算与成品 CAD 对照得到过切 259 mm³、余料 3,730 mm³。四个可疑 T8 精加工工步在计入历史去料后共检查 47,416 个姿态，未检出深入所建模刀杆 0.5 mm 以上的剩余体素中心。源刀具有效刃长仍按 35 mm 建模，检查覆盖范围见 `.codex/impeller-contact-after-sweep.json`。

RTX 3070 Laptop 通过 PySide6 本地 CUDA 服务实际提交去料。0.5 mm 浏览器实播最大刀尖与已提交网格同步误差为 0 mm。模拟一次 CUDA HTTP 503 后自动切换 CPU，回放到同一位置的分块与占用哈希一致。抽测帧间隔 p95 为 7.0 ms，最长 104.1 ms，测试关闭外罩、刀路和阴影并降低显示比例。独立测试 576 段 0.5 mm T7 刀路，计入传输和提交后为 CPU 428.9 ms、CUDA 265.4 ms，全部体素一致。并发全量测试中两者接近。详见 `.codex/voxel-cuda-dedicated-final.tap` 和 `.codex/voxel-preform-cuda-final-report.json`。

全量 Node 125/125（含 CUDA 2/2）、原三轴与车削浏览器回归 23/23、完整叶轮至 M30、侧向倒扣与回退、三阶段入口、G54 恢复均通过。Qt 0.5 mm 实际提交 12 批 CUDA 掩码，计算和已显示的结果为 37,777 个去除体素。详细输出见 `.codex/testing.md`。

## 2026-11-20 稳定生命周期与检查点最终验证（Codex）

- `node --check app.js scene.js sparse-voxel.js voxel-gpu.js`：通过；`node --check tests/impeller-workspace.cjs`：通过。
- `node --test --test-concurrency=1`，`BO_CNC_URL=http://127.0.0.1:8875/`：131/131 通过，0 失败/跳过。串行运行使 CUDA admission 用例不与其他测试文件同时争抢设备。
- `node --test tests/sparse-voxel.test.mjs`：18/18。材料差异快照验证往返恢复、原毛坯签名、几何/计数/坐标/位图拒绝及无副作用。
- `BO_CNC_URL=http://127.0.0.1:8875/ node --test tests/voxel-cuda.test.mjs`：5/5。0.50 mm AP238 T7 576 段样本 CPU 432.388 ms、CUDA 212.660 ms（约 2.03 倍），73,488 体素占用 SHA-256 相同；8 请求并发为 1 accepted、7 HTTP 429。
- `BO_CNC_URL=http://127.0.0.1:10979/ node tests/voxel-lifecycle.cjs`：9 项通过、页面异常 0。覆盖 CUDA 在途 feed-hold/reset、M6 index/exchange 暂停、损坏签名/体素位图事务拒绝、待发布网格保存、HTTP 429 CPU 接续、CUDA 自动恢复和检查点继续到 M30。连续运行与恢复运行最终 SHA-256 `6a1989b3faf761bff502c2ec9db40dc2b4a2747fa84b7021fac85376b8cef11e`，均去除 293,096 体素。
- `node tests/ui.cjs`：23/23；`node tests/tool-change.cjs`：7/7；`node tests/impeller-workspace.cjs`：退出码 0。
- Qt `.codex/voxel-cuda-qt.json`：RTX 3070 Laptop，0.50 mm 实际叶轮局部去料 11 批、37,777 体素 / 4,722.125 mm³，约 1.66 s，GPU/网格/待切段队列清空。

并发运行 Node 全套和 CUDA 压力用例时曾出现一次设备 accepted 时序断言失败；隔离 CUDA 5/5 和串行全量 131/131 通过，故以串行全量作为验收。另一个 8822 预览服务由本轮开始前已运行，保留未停止。

当前结果仍是有限分辨率的稀疏体素材料差集，不是 OCCT B-Rep。CUDA 负责刀具扫掠删除掩码，Three.js 局部表面网格仍 CPU 重建。检查点以 `sparse-voxel-v1` 及原毛坯签名保存差异，导入前校验并预编译 NC；后续 OCCT 应使用新的后端格式和精确材料协议，不复用显示网格或 CUDA 位掩码。

## 2026-11-20 追赶批次最终复核（Codex）

追赶批次单测最初未进入 CUDA，是因为测试夹具首批 24 段候选体素为 747,558，低于生产代码的 750,000 CUDA 提交门槛；这不是生产回退错误。夹具已调整为半径 8 mm、有效刃长 18 mm，重新验证 24 段普通实时批次与 96 段时间轴追赶批次的边界。

`BO_CNC_URL=http://127.0.0.1:8875/ node --test --test-concurrency=1`：132/132 通过，0 失败/跳过；`tests/voxel-cuda.test.mjs`：6/6 通过。RTX 3070 Laptop 的 0.50 mm、576 段 T7 测量为 CPU 448.494 ms、CUDA 213.488 ms（约 2.10 倍），73,488 体素占用哈希相同；四路并发 admission 为 1 accepted、3 个 HTTP 429。生命周期 9/9、UI 23/23、车铣换刀 7/7、叶轮工作区退出码 0 均已串行复跑。

本轮交付边界不变：材料是有限分辨率的 `sparse-voxel-v1` 离散差集；CUDA 计算扫掠删除掩码，Three.js 网格仍由 CPU 局部重建；未实现 OCCT B-Rep 精确布尔，也未把 GPU 掩码或显示网格作为持久材料格式。

## 2026-11-21 OCCT B-Rep 性能基线

本机已有 `cadquery-ocp 7.9.3.1.1`，使用 AP238 `id25329` 封闭毛坯和解析圆柱刀具做离线逐刀位 `BRepAlgoAPI_Cut` 基准。1/4/16/32/64/96 个累计刀位耗时分别为 9.46 ms、33.16 ms、1.84 s、9.13 s、35.27 s、53.76 s；96 刀位平均 559.24 ms，P95 933.09 ms，结果通过 `BRepCheck_Analyzer`。

该基准不是连续五轴扫掠，也不含局部拓扑缓存、后台线程和网格重建。它足以说明全局逐刀位 B-Rep 不能直接替代当前实时 CUDA 体素批处理：粗略与 96 段约 35.6 ms 的 CUDA 批次相比是约 1,500 倍的量级警示，不是最终内核倍率。后续应采用实时稀疏体素 + 后台 OCCT 校核/导出的双后端；若强制纯 B-Rep，需先完成局部布尔、连续扫掠、拓扑修复和增量网格后再评估同步能力。

该基准中 16 刀位结果虽通过 `BRepCheck_Analyzer`，体积估计仍出现约 18.6 mm3 的短暂上浮，因此当前结果仅用于性能量级评估，不作为几何精度验收；生产接入还需增加体积单调性、容差和成品 CAD 对照检查。

## 2026-11-21 默认体素精度与平滑显示

本轮维持 CUDA 扫掠掩码和稀疏体素材料后端，将默认分辨率调整为 0.50 mm、分块边长调整为 32 体素。旧版默认值只迁移一次；用户自定义选项和工作区中明确写入的 1 mm 精度不被覆盖。0.50 mm 体素将材料占用量提高到约原 1 mm 设置的 8 倍，以更细的离散采样表示曲面和侧壁。

平滑显示在分块表面生成时用相邻占用密度估算法线，并缓存跨块采样；它只改善光照过渡，不改写真实体素、去料体积、表面顶点/索引和检查点格式。平滑开关随场景更新；材质减少强反光并加强工件与背景的明暗区分。局部网格生成中位耗时由 9.807 ms 增至 10.531 ms（约 7.38%）。

验证结果：6 个相关 JS 文件语法检查通过；稀疏体素测试 19/19；串行全量 Node/CUDA 测试 133/133，0 失败/跳过。RTX 3070 Laptop 对 0.50 mm、576 段 T7 样本测得 CPU 442.920 ms、CUDA 211.398 ms（约 2.10 倍），两者去除 73,488 体素且最终占用 SHA-256 相同。AP238 毛坯 0.50 mm 体素体积为 812,732.75 mm³，对照 CAD 的 812,647.703 mm³，误差约 0.0105%。浏览器 UI 23/23、生命周期 9/9、换刀 7/7 和叶轮工作区回归通过；截图 `screenshots/impeller-voxel-stock-05mm.png`。

测试原始输出：`.codex/voxel-display-sparse-voxel.tap`、`.codex/voxel-display-full-node.tap`。完整叶轮自动回放到 M30 的证据为 `.codex/impeller-simulation-report.json`，该回归使用工作区显式保存的 1 mm 配置，不能作为 0.50 mm 完整叶轮吞吐数据。0.50 mm 几何仍是体素离散边界，法线平滑不会改变轮廓台阶；CUDA 只加速扫掠掩码计算，局部 Three.js 网格仍由 CPU 构建，未实现 OCCT B-Rep 布尔。

## 2026-11-21 Surface Nets 显示路径复验

显示层现使用 Three.js Surface Nets，从相邻体素占用重建分块等值曲面；稀疏体素占用继续作为材料去除、体积、快照和 CUDA 掩码的唯一真值。专项覆盖分块拼接、切削颜色、对角邻块、薄壁和窄槽；21/21 体素测试及串行全量 Node/CUDA 135/135 通过，原始日志为 `.codex/voxel-surface-net-sparse.tap` 和 `.codex/voxel-surface-net-full-node.tap`。

0.50 mm 预成形毛坯初始网格约 671,612 个三角面，Surface Nets 冷构建约 982 ms，普通体素边界网格约 754 ms，三角面约增加至 3.9 倍。浏览器实播的绘制 P95 为 6.6 ms、帧间隔 P95 为 13.8 ms，出现一次 104.2 ms 间隔。实播设备为 AMD Radeon WebGL，材料后端为 CPU；这不是 RTX 3070 的 GPU 渲染测量。

外观证据仍不足：0.50 mm 实播只到约 0.08% 刀路进度，`screenshots/voxel-surface-net-05mm-realtime.png` 不能代表完工叶轮。条纹和离散轮廓仍可见，故当前 Surface Nets 不应标为外观问题已解决。短期可以将脏块重建放入 Web Worker，并对平整区域做带误差和锁边约束的简化，以减少主线程卡顿和绘制量，但不会增加几何信息。下一条画质路线是保持稀疏体素材料真值，以 WebGL2 GPU 体素场/窄带 SDF 光线投射直接显示；须先验证显卡选择、脏块纹理上传、薄壁保真、体积偏差及实播帧率。CUDA 当前只加速刀具扫掠掩码，尚不负责 GPU 表面提取或绘制。

## 2026-11-21 五轴坐标变换（Codex）

当前 DMU 75 总装支持 `TRAORI`/`TRAFOOF`、A/C 轴角和 A3/B3/C3 刀轴向量，以及 `CYCLE800` 倾斜平面和取消。刀尖插补、实际位置画面、刀路与去料使用同一坐标链。零退刀分度保持机床 XYZ，后续程序使用倾斜坐标。回放与工作区重建都带入毛坯高度。示例见 `demo/FIVE_AXIS_TRANSFORMS.MPF` 和 `demo/五轴坐标变换说明.md`。

- 原始 R50 精加工程序 1764 个方向向量点与独立后置路径逐点核对，XYZ 最大分量差约 `5e-7 mm`，A/C 最大差约 `5e-7°`。
- 全量 Node 回归 142/142，退出 0。Edge 新增业务 6/6：实测 6 个 TCP 中段帧，独立装配计算与实际刀尖在 `1e-6 mm` 容差内一致；末次运行去除 1101 个体素，邻近体素保留。重新打开断点后，去料量、刀尖、回转轴、变换模式及暂停点恢复，随后可继续到取消倾斜平面。另一轮独立播放去除 1102 个体素，不主张跨不同帧划分逐格一致。
- 原五轴浏览器回归 5/5（含六次换刀），操作面板专项退出 0。Qt 实际载入 428463 个三角面，安装间隙输出 0，五轴、8×8 软键及 WebGL 正常，退出 0。

结果按项目装配配置。实机轴方向、软限位、命名倾斜数据组尚未校准，也未取得独立 NCK 输出对照。自动退刀、投影角和直接轴位模式会给出诊断。安装依据见 `.codex/five-axis-local-reference.md`，日志见 `.codex/testing.md`。

## 2026-11-21 玉兔呈祥仿真适配（Codex）

- 原 GBK 程序第 6 行 `DEF REAL _camtolerance` 在当前解释器报错；文件 SHA-256 未改变。
- 输出 `demo/DMU75_RABBIT_SIM.bo-cnc.json` 与同名 MPF，保留 48/55 道工序，共 560,044 个回放点。五道 C 轴截断工序与两道异常重复攻丝工序单独标注。
- Edge 实际文件导入约 6.8 s，面板循环启动完成 560,043 段全量行程预检，约 6.6 s。实播点钻和啄钻后实际去料体素分别为 8 和 68，深孔旁材料保留。自动换刀四阶段均出现，联动切削 A−34.76514°、C−95.46451° 时主轴开启、刀柄挂接间隙为 0。
- Node：145 通过、0 失败、3 个需要 CUDA 专用服务的既有专项跳过。完整记录见 `.codex/rabbit-node.tap`、`.codex/rabbit-workspace-browser.json`。只验收仿真适配及代表性去料，未运行到完工；毛坯与刀具假设见 `demo/玉兔仿真说明.md`。

## 2026-11-21 五轴原生功能验证（Codex）

- 原始玉兔 GBK 文件未改写。全部 168 行变量声明与赋值通过；未配置机床原点时，首错由第 6 行 `DEF REAL` 移至第 31 行 `SUPA`。测试专用设置下，验证原始 CYCLE82 参数和 `N31020–N32320` 的 128 个轮廓点，超 100 段实际应用半径补偿。
- 中文刀名按登记名称匹配，核对本地编程手册 PDF 第 65、68–69 页。D 刀沿分开配置，D0 关闭补偿并保留物理刀长。同步攻丝倍率、TCP 实体去料、断点恢复及已适配玉兔工作区的 Edge 回归通过。
- Node 171 通过、0 失败、3 项既有 CUDA 专项跳过，退出 0。使用方法见 `demo/五轴原生指令说明.md`，细节见 `.codex/testing.md`。
- 新演示工作区在 Edge 840D 面板从启动运行到 M30：原点在“参数 → 零点偏移”编辑，断点重新打开后恢复；消息显示后正常清除，共去除 618 个体素，页面错误 0。报告为 `.codex/sinumerik-native-workspace-report.json`。
- 限制：未实现激活 `CUT3DFF`、变刀轴空间刀补、旋转轴动态压缩及攻丝牙形；代表性程序段通过不等于玉兔原件可直接全程运行。

## 2026-11-23 DMU 75 仿真默认 SUPA 原点（Codex）

- 仿真全零位置的主轴接口在台盘中心正上方 625.048 mm。30 mm 毛坯面板显示 `[0,0,436]`，190 mm 毛坯显示 `[0,0,276]`。CAD Z 导轨上界为距台面 693.25 mm，计入 45.714 mm 换刀抬升后余量 22.488 mm。
- 玉兔适配版 220×200×190 mm 毛坯的保守倾转高度包络为 319.424 mm。按该工作区登记刀具及显示刀柄尺寸，回退终点刀尖比包络高 146.576 mm。此处仅核对回退终点和导轨几何，实机机床零点、软限位、夹具及完整碰撞路径仍未标定。
- 32 项 Node 回归及 Edge 面板验证通过。详情见 `.codex/testing.md`。

## 2026-11-23 通用仿真系统能力报告及首批实现

改动前能力盘点见 `.codex/complete-simulator-gap-report.md`。该报告区分现有专用路径、限制和未验证项。项目目标尚未完成，当前实现属于通用配置的第一批基础。

- `machine-models.js` 为原有铣床、车床、Haas CAD 和 DMU75 配置登记轴类型与单位、行程语义、真实限位、显示范围、来源、验证状态和仿真参考坐标。DMU75 的 750/650/560 mm 保留为用户提供的行程长度，A/C 范围保持仅显示状态，`[0,0,466]` 明确为仿真参考坐标。
- `validateMachineDefinition()` 与 `validateMachineModelRegistry()` 校验机型注册数据，拒绝重复轴、单位不匹配、无来源限位、未知验证状态和畸形参考坐标。
- `sinumerik.js` 接受机床运动学适配器。DMU75 保持默认适配器；`app.js` 普通编译、长程序准备和断点重建均显式传入该配置。独立测试用替代机床坐标变换证明解释器可注入其他运动学。
- 机床配置单测和运动学适配器测试 9/9。串行全量 Node 184 项中 181 项通过，0 项失败，3 项跳过。JS 语法、Python 编译通过。
- 浏览器机型切换 7/7，840D 面板运行与工作区恢复专项退出码均为 0。测试详情、首次 WebGL 上传计数及其预热修复见 `.codex/testing.md`。

尚未完成关节树、刀具/夹具碰撞体、全机连续碰撞、材料精度基准和 840D 完整语义矩阵。现有 AABB 显示代理和离散稀疏体素不能视为精确实体碰撞或 B-Rep 布尔。各阶段详见 `.codex/plan-general-simulator.md`。

## 2026-11-23 通用数控仿真阶段验收（Codex）

- 四台机型具备可校验的运动组和工件、刀具挂接关系。DMU 75 的显示关节按配置装配并驱动，实测 129 个总装实体及五轴运行。其余模型继续使用各自显示驱动。
- 本机有 CUDA 服务时运行串行 Node 全套 204 项全部通过（该批次快照）。上批 192 项中跳过的 3 项 CUDA 专项已在 RTX 3070 Laptop GPU 上补验，通过 CPU/GPU 占用逐块等价、服务并发及叶轮 576 段对照。
- 两条长槽、薄壁和长刃回转建立了材料回归。840D 停留支持按秒及按主轴转数，控制/机床语义边界见 `.codex/840d-semantic-coverage.md`。
- 玉兔适配工作区在 2、1、0.5 mm 下都于第 953 行停机。段末 [51.2,95,-0.5] mm 在三档剩余毛坯内，且落入当前登记刀杆约 1 mm。该工作区 T5 登记为禁切的 Ø6 平底刀，源程序标为倒角刀；实物毛坯、装夹和刀柄数据未核实。全程序到 M30 尚未验收。
- 第二代 DMU 75 公开手册入口的公制行程与用户数据一致。产品页未给出这台机床的现场标定。可复查能力报告、机床配置、手册页码、碰撞测试和 CUDA 记录，见 `.codex/complete-simulator-gap-report.md`、`.codex/general-phase3-full-node.tap`、`.codex/rabbit-collision-precision.json`、`.codex/testing.md`。

## 2026-11-23 接续工作实测（Codex）

交接边界与细节记录见 `.codex/complete-simulator-gap-report.md`、`.codex/testing.md`。

- Node 串行全量 246/246，无失败、无跳过；活跃 GPU 服务为 RTX 3070 Laptop。新增 AR 单测 22/22，Edge 实播弧切削、工作区、示例 M30 与各次碰撞业务日志分别保存在 `.codex`。
- 自定义 STL 浏览器业务 1 套通过：实切 220 格，RESET 保持；坏文件和空体素候选不覆盖工作区；导出五轴断点重开后程序与每块 removedMask/占用计数深度比较一致。mill 导出重开不含失效的 STL 类型或网格。
- 原三轴与 Haas 当前姿态高度场碰撞业务通过，圆柱夹具扫掠解析几何与 50,000 个固定种子样本一致性验证通过。车床碰撞停机及毛坯恢复、DMU 部件姿态则引用 `.codex/resume-collision-verification.md` 的实测。
- PySide6 实际另存 6/6；实际 UI 全量 23/23、页面错误 0；独立教学、活加工、闪烁、滚轮、控制与 840D 圆弧界面均退出 0，汇总 `.codex/resume-checks.json`。
- 本轮初次 `ui.cjs` 因 8765 未监听退出连接错误。先记录并排除此结果，再启动该本地端口重跑。最终页面使用 8765 服务通过；临时服务已退出。8914 原任务服务未被终止。

继续复核：原生几何不是经过实机测绘认证的 CAD。刀杆碰撞检查仍是当前姿态/离散扫掠，三轴连动无自动刀杆停机。体素不表达无限薄特征和真实刃口；示例不等同生产加工程序。840D、NCK/OEM、PLC 和所有控制器语义并非完整等价。

## 2026-11-23 连续碰撞候选补验（Codex）

- `node --test tests/tool-collision.test.mjs tests/machine-definition.test.mjs`：21/21 通过；包括五轴单体素短线段在两端净空、中部擦碰的失败用例及外移净空反例。
- `node tests/mill-stock-clearance-browser.cjs`：Edge 退出码 0，页面错误 0，原铣床/Haas 共 14 项。两台机床都在 AUTO 下先报告毛坯，再对同段 MDI 先报告前置夹具；运行停在段首，碰撞预测未改动毛坯。
- `node --test --test-concurrency=1 tests/*.test.mjs`：248 项，247 通过、0 失败、1 跳过；GPU专项通过。完整 TAP 为 `.codex/collision-order-full-node.tap`。跳过的是依赖 `BO_CNC_OCP_PYTHON` 的离线 OCCT 实体差集用例，当前环境未配置该解释器。
- 当前 8914 服务由原进程 41228 提供，HEAD 返回 200；本轮没有停止该服务。

解释限制：刀杆与材料判断使用体素支撑包络和半采样步长保守扩张，输出仍是接触候选；高度场位置以离散样本表示，不能给出严格连续接触时刻。运行检查尚未覆盖 DMU 的主轴箱/转台/门、车床夹具及所有机型的旋转扫掠。


## 2026-11-24 DMU 静态 CAD 检查性能边界（Codex）

既有 `.codex/cad-interference-browser-report.json` 为五个姿态的静态人工检查：70 对主轴/转台/夹具，无候选约 0.2 ms、热碰撞姿态约 45-61 ms、首次建 14 棵 BVH 约 84 ms。A90/Y80/Z-20 报告主轴和转台接触；该检查没有接入 AUTO/MDI。计时样本不足以推断长程序性能，但足以说明逐采样同步调用有明显阻塞风险。

## 2026-11-24 连续碰撞最终验收（Codex）

- `node --test tests/tool-collision.test.mjs tests/machine-definition.test.mjs`：本次重跑退出码 0，22/22 通过。
- Edge 浏览器报告 `.codex/mill-stock-fixture-order-browser-report.json`：两机型共 14 项，`pass=true`、页面错误 0；报警候选排序及预测前后材料哈希/去料统计均有记录。
- 串行全量 Node/CUDA 最终日志 `.codex/collision-order-final-node.tap`：249 项、248 通过、0 失败、1 跳过；RTX 3070 CUDA 专项通过。跳过的是依赖 `BO_CNC_OCP_PYTHON` 的离线 OCCT 实体差集用例，当前环境未配置该解释器。
- 最终浏览器 JSON 与 context/question JSON 均解析成功。

本轮碰撞修复与本地验证通过。残余限制：高度场/体素候选仍受离散采样影响，DMU 半步扩张可能保守误报；DMU 整机 CAD 干涉尚未接入 AUTO/MDI，既有热路径约 45-61 ms、冷 BVH 约 84 ms。不得据此视为整机碰撞完成或生产安全认证。

## 2026-11-25 DMU75 示例 ADIS 支持验证（Codex）

- `DMU75_MIXED_SURFACE_SIM.MPF` 第 19 行的 `G641 ADIS=0.05` 可按公制距离解析。Node 定向回归 36/36 通过，覆盖英制换算、负值/独立地址/ADISPOS 诊断、G60/G64/CYCLE832 模式切换和整文件五轴轨迹。
- Edge 在既有 8914 页面实际导入原文件后得到 36,079 个轨迹点，其中 36,076 个点保留 G641 模态；`issue=null`、回放已启用、页面与控制台错误 0。详细结果在 `.codex/sinumerik-adis-import-report.json`。
- 全量串行 Node 共 252 项，247 通过、0 失败、5 项条件跳过：OCCT 依赖未配置 OCP Python，CUDA 专项未给测试命令设置 `BO_CNC_URL`。完整输出 `.codex/adis-full-node.tap`。
- 当前 G641 转角仅为受 ADIS 距离限制的折线近似，不是 NCK 真实动态轨迹；`ADISPOS` 仍未实现。示例源文件本轮未改写。

## 2026-11-25 刀具管理与项目菜单清理复核（Codex）

- `node --check app.js` 退出码 0；布局由 `node tests/tool-edge-layout.cjs` 在 696 px、390 px 两个视口实际检查通过，刀沿标签横排且按钮无重叠。
- `node tests/project-menu.cjs` 退出码 0：通用入口保留 6 个，STEP-NC 叶轮、DMU75/R50、圆弧/宏/刀补、几何补偿、L 形毛坯专用入口及“请从此处重新打开”文案均未出现在当前项目抽屉，页面错误 0。
- 当前 UI 只提供通用项目与文件导入导出；原始 MPF、工作区文件和底层直接导入能力保留。说明文档已改为直接打开文件，不再引导通过已删除的专用入口。
- 完整 `node tests/impeller-simulation.cjs` 回放本轮运行到约 8.9% 后因 CPU 耗时主动中断并返回 1，不能宣称通过；叶轮接口/工作区导入专项仍以既有报告为准。

## 2026-11-25 DMU75_MIXED_SURFACE_SIM.MPF 刀路核验（Codex）

独立解释结果：`issue=null`，36,079 个轨迹点、36,078 个解释块、36,072 个工作段；方向向量 36,078 个，单位长度误差 0；所有坐标为有限值。A 轴范围 0–82.675°，C 轴范围 -132.561–259.815°，末点对应源程序 M30。G641 ADIS=0.05 mm 只产生 1 条仿真子集诊断，327 个轨迹点发生受 ADIS 距离约束的过渡偏移。

浏览器真实导入 `node tests/sinumerik-adis-import.cjs` 退出码 0：36,079 点、`issue=null`、回放已启用、页面/控制台/HTTP 错误 0。原文件 SHA-256 为 `E2291075DE24A9205657EC0B09D5F7BFBCA20CC96FA34A4A9CCE01A375E98EBC`。

刀路审查发现原文件把换层/换道移动也写成 `G1`：最长非快速段约 223.595 mm（源行 20072→20073），首段安全起点到首点约 161.474 mm。仿真忠实保留源语义，没有自动插入 G0、退刀或碰撞规避；因此本核验结论是“可解析、可导入、五轴姿态数据连续”，不是“可直接上机”。

## 2026-11-25 DMU75_MIXED_SURFACE_SIM_FIXED.MPF 修正版交付核验（Codex）

已生成独立文件 [DMU75_MIXED_SURFACE_SIM_FIXED.MPF](D:/CNC1/demo/DMU75_MIXED_SURFACE_SIM_FIXED.MPF)，原始 [DMU75_MIXED_SURFACE_SIM.MPF](D:/CNC1/demo/DMU75_MIXED_SURFACE_SIM.MPF) 保持不变。修正版只将 7 组已定位的退刀/换层过渡共 14 行从 `G1` 改为 `G0`；加工端点和刀轴向量未改写，并保留原文件“从首点附近经确认的安全位置开始”的约定。

修正版复核结果：`diffMatchesPlan=true`、`issue=null`、36,079 个轨迹点、18 个快移点、方向向量单位误差 0、无坐标错误、无超过 50 mm 的非快速段。实际页面导入退出码 0，回放启用，浏览器错误 0。报告为 `.codex/verify-mixed-surface-fixed.json` 和 `.codex/sinumerik-fixed-import-report.json`。

该文件仍仅用于仿真验证；原文件头注明 CAM/机床设置来源含 Spinner U5-600，与 DMU75 机型标注存在来源待核实项。未据此宣称实机软限位、TCP、夹具/刀柄净空或加工安全已认证。


## 2026-11-25 CNC 操作面板最终专项验证（Codex）

工作目录 D:\CNC1；服务 http://127.0.0.1:8914/，继续使用既有 PID 41228。所有验证在本机执行。

| 命令/专项 | 实测结果 | 日志/报告 |
| --- | --- | --- |
| 9 个 JS/测试文件 node --check；Python py_compile | 全部退出 0 | 语法检查无错误输出 |
| node --test tests/sinumerik-capabilities.test.mjs tests/runtime-boundary.test.mjs | 7/7 通过；含真实 G4、转数同步、G0、0% 与空运行状态 | .codex/operate-panel-node.tap |
| node --test --test-concurrency=1 tests/*.test.mjs | 254 项，249 通过、0 失败、5 环境跳过 | .codex/operate-full-node.tap |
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

## 2026-12-07 BO CNC Studio 原生 HPC H0–H2（Codex）

- H0 冻结原有 JS/CuPy 的体素工况，建立完整 MPF 名义时间账本，基线在同一台 RTX 3070 Laptop 上运行。既有 28 份 Node 用例在升级后重新执行为 254/254，0 失败、0 跳过，含真实 CuPy HTTP 和 OCCT 实体差集。0.25 mm 四刀型直槽最大体积相对误差 2.1540%，抽查边缘最大误差 0.105837 mm，冻结 576 段 T7 去除 73,487 个体素。原始 TAP、独立几何口径及运行编号见 [基线回归](.codex/native-hpc/h0-regression.md) 和 [最终回归](.codex/native-hpc/h2-regression.md)。
- H1 独立 C++20 静态库、CLI、pybind11 和 CPU Debug/Release 各实际构建并验证。H2 两套 CUDA Release CTest 各 2/2。使用 MSVC 19.44、CMake 3.31、CUDA 12.6、RTX 3070 Laptop、CPython 3.10 x64、pybind11 2.13.6。GPU 持有当前材料，CUB 并行归约实际删除位，完成事件后才提交版本，日常回传版本、计数和差量。CPU 和 GPU 的独立 CLI 在九组工况逐字节匹配 JS。 [构建与运行说明](native/README.md) · [原始工具链与 Nsight](.codex/native-hpc/environment.md)
- 完整 T7 工步在同一 0.50 mm 毛坯上四后端去除 217,648 个体素，完整位图 SHA-256 一致。包含本机 HTTP 和 JS 镜像的热计算提交中位数 B0/B1/B2/B3 为 5,988.169 / 1,390.929 / 3,435.054 / 578.766 ms。全量 MPF 另取得 287,764 个解释段时间账本。 [性能、测量范围及原始数据](.codex/native-hpc/performance.md)
- Edge P01 四后端各实际完成六次，包含碰撞和末帧发布，均去除 607,968 个体素、终态位图一致。热墙钟中位为 10.2174 / 10.1349 / 10.4834 / 10.2330 s，未观察到交互加速。Qt 13 次原生 GPU 事务后去除 37,777 个体素并完成 681,036 三角形渲染，与旧后端同目标结果一致。实测覆盖暂停、迟到结果、旧工作区往返、429 后重新接入、丢响应后 CPU 接管、刀杆碰撞和 RESET。 [前端报告](.codex/native-hpc/h2-ui.md)
- `desktop.py` 新增 `--voxel-backend native-cuda` 与 `native-cpu`。用独立 profile 调用实际桌面入口，核对默认和 `native-cuda` 两种启动各返回 0，WebEngine 页面加载实际工作台与 canvas，选择参数正确透传。 [默认启动原始结果](.codex/native-hpc/raw/h2-desktop-launch-default/launch.json) · [CUDA 启动原始结果](.codex/native-hpc/raw/h2-desktop-launch-native-cuda/launch.json)
- 原生 HTTP 实际触发材料实例上限 429，释放后重试成功，幂等重复返回相同差量，乱序和撤销身份按协议拒绝。缺失扩展时工作台仍可启动。192 项原先冻结的源码/配置/测试文件中仅 `app.js`、`desktop.py`、`scene.js` 和 `voxel-gpu.js` 有接线变更。 [HTTP 原始结果](.codex/native-hpc/raw/h2-native-http-final.json) · [源码 SHA-256](.codex/native-hpc/raw/source-after.json)

原生后端保持实验开关。真实设备 OOM/设备丢失未复现，503 为提交后注入的可控响应丢失。Nsight Compute 硬件计数器权限不足，保留旧、新实跑 Nsight Systems 追踪。CPU 镜像继续供碰撞和显示，完整 124 工步的材料计算、运行期碰撞和最终显示尚未做整程组合实测。本轮为本地仿真。 [阶段状态、限制与下一项](.codex/native-hpc/status.md) · [自动复核汇总](.codex/native-hpc/raw/acceptance.json)

## 2026-12-07 BO CNC Studio H3.0 与定轴 CPU 实验（Codex）

- [H3 验收与原始证据](.codex/native-hpc/h3/acceptance.md)：本机 CPU/CUDA CTest 1/1、2/2。Edge P01 12 次通过等价终态核对，关联 1,050 笔切削和 6 笔建材；五次热测网格积压帧预算约 5.7–5.9 s，在途请求 33–50 ms。保持原碰撞、倍率、体素与终态显示。R0 冻结九组四后端 216 条样本逐位等价。 Nsight Systems 实际关联六笔 T7；Nsight Compute 缺计数器权限。
- 固定刀轴的 C++20 CPU 数学实验覆盖平底、球头、圆角、锥球。2,953 条精确独立参照无错误确定分类，19 条保持未决；四刀三档 420,480 个中心验证通过。该实验尚未进入 CUDA 或现有 Stock 更新路径。 [数学合同与实测](.codex/native-hpc/h3/fixed-axis-report.md)
- H3.0 四后端正常 AUTO、Qt 和独立 P01 发布消融复测通过。后者保留相同切前碰撞、差量和末帧，逐次变化发布／仅末帧发布热中位数 1,308.1／904.2 ms；不用于推算正常 AUTO 加速。H3.1 Block-centric、H3.2 CUDA、H3.3 五轴及 H3.4/H3.5 未验收。 [阶段状态](.codex/native-hpc/h3/status.md)
- H3.1 B3s 独立 CLI/Python 已编译运行，CUDA CTest 3/3，CPU 1/1。R0 九组 A/B 逐事务记录和最终快照一致。完整 T7 热中位 B3/B3s 为 171.825 / 270.106 ms。保持实验选择，默认不变。 [源码、测量与限制](.codex/native-hpc/h3/block-scheduler.md)
- H3.1 后续四字 CTA 版验收：九组逐事务、CUDA CTest 3/3、真实 P01 末帧与材料、浏览器生命周期和故障通过。完整 T7 / 576 段 CLI 热中位 171.513→126.609 / 57.340→40.649 ms（20 热）；P01 保留原碰撞、倍率和显示，热中位 10.134 / 10.167 s，没有证据表明 AUTO 加速。沿用默认 H2 和 FP64；CUB 微基准未优于线性 CSR。 [原始记录与限制](.codex/native-hpc/h3/block-scheduler.md)
- H3.2 固定轴 CPU/CUDA 真实核与版本事务通过：CTest 2/2、5/5；独立精确参照 2,953 点零错误确定分类、19 未决，12 槽 420,480 中心一致。四刀型、三块尺寸的三后端驻留事务逐位匹配；未决拒绝、保留已确认回执及恢复/重试通过。没有替换原 AUTO 和 v1。 [集成与原始数据](.codex/native-hpc/h3/fixed-axis-integration.md)
- H3.3 A/C 线性两分支实跑：CPU CTest 2/2、CUDA 5/5；22 个独立探针（8 去除、12 保留、2 相切未决）、四刀型各 11,774 个半圆工况中心及时间分片通过。实际 T7 第 47 行短窗通过 2 个独立探针，未整步回放。合成锥球 CPU 223.414 ms、CUDA 258.229 ms，性能退化留档。向量模式显式拒绝；H3.3 全阶段未验收，H3.4/H3.5 未启动。 [实现边界与原始数据](.codex/native-hpc/h3/dmu75-continuous.md)
- 最终 Node 回归 254 项：249 通过、5 跳过、0 失败。 [原始 TAP](.codex/native-hpc/h3/raw/h33-node-regression.log) · [源码/产物 SHA-256](.codex/native-hpc/h3/raw/h33-source-sha256.json)
