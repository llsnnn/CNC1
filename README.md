# BO CNC Studio

日期：2026-11-12；执行者：Codex。

BO CNC Studio 提供 SINUMERIK 840D sl 五轴、FANUC 0iM 三轴铣削和 0iT 两轴车削操作环境。

2026-11-23（Codex）。在五轴模块直接打开 `demo/DMU75_STL_AR_DEMO.MPF` 或对应工作区即可载入带毛坯、刀表和程序的示例。要加工自己的毛坯，在五轴工作台打开「设置 → 工件尺寸与材质」，将毛坯形状设为「自定义 STL 毛坯」。导入时保留 CAD 的轴方向，以包围盒顶面中心为工件坐标原点。文件需按毫米导出为封闭网格，各轴尺寸 1–500 mm，文件约 5 MB 以内，最多 10 万个三角面。去料模式还按所选体素尺寸限制最多 8000 万格。工件应用后会从新毛坯开始加工，保留当前加工结果可先在「项目」导出工作区。五轴工作区包含网格、主程序、刀表和体素模式下的材料断点，换一台电脑打开时无需重选 STL。

2026-11-19（Codex）：叶轮示例文件位于 `demo/DMU75_IMPELLER_*_SIM.MPF`，可在五轴模块直接打开 MPF 或对应 `.bo-cnc.json` 工作区。配套工作区自动配置圆柱、G54 与刀具。五轴切削使用 1 mm 默认稀疏体素分块内核，支持 A/C 扫掠、平底/球头/圆角/锥球刀和局部脏块更新；可在工件设置中调整体素尺寸或切换为仅刀路联动。体素结果是离散仿真，不替代源成品 BREP 或实机碰撞认证，详见 [叶轮仿真说明](demo/叶轮仿真说明.md)。

五轴模式可在右上角选择「SINUMERIK 840D sl · DMU 75 五轴」，也可直接打开根目录的 `DMU75_DEMO.MPF`。进入「CNC 操作」，接通电源、按 RESET 并使能伺服。在 JOG 下按 REF POINT，逐个选择 X、Y、Z、A、C 并按参考方向键。打开 MENU SELECT → 程序管理器，选中 `DMU75_DEMO.MPF` 后按「执行」。此时通道就绪，按 CYCLE START 才开始六次换刀与五轴联动。机床画面和操作步骤见 [DMU 75 五轴操作说明](.codex/dmu75-operator.md)。

2026-11-19，Codex。五轴回放按已显示的去料进度更新刀尖和坐标，新切出的侧壁和凹槽用蓝灰色区分。程序较大时，启动画面显示「正在准备程序」，可按 CYCLE STOP 取消。拖动时间轴前跳时，工件表面会在随后几帧逐步追到目标位置。

双击 `启动界面.cmd` 启动。FANUC 三轴铣与车削的首次操作依次为 **电源 → 复位 → 伺服 → REF 回参考点 → JOG/手轮对刀 → 关闭舱门 → MDI/AUTO 循环启动**。打开 CNC 操作后，面板位于左侧，机床模型显示在右侧。对刀结束后选择 OFFSET，按接触轴或实际刀长、刀具几何测量写入偏置。

旋转主轴后会看到主轴/刀具运动及对应声音；真实进给切入毛坯时出现去料、切屑和切削声。面板的“声音 ON/OFF”、音量条和主轴倍率控制听觉反馈。声音由浏览器音频生成，首次使用需要在面板中进行一次用户点击以启动音频。

本轮已加入三平面 G2/G3 圆弧、宏表达式/循环/子程序、工件坐标和刀具补偿。OFFSET 可按轴测量写入 G54–G59、刀长或车刀几何；这些数据直接参与轨迹。单段按 NC 块执行，进给按距离/F 计算，保持与复位保留当前刀位。项目页可打开两份新的教学程序，并导入 M98/G65 子程序库。

完整操作、实现范围和剩余边界见 [控制语义与对刀操作](控制语义与对刀操作.md)。原版静态证据、手册检索、逐文件诊断和本地测试报告位于 `data/`。G66/G67、两种宏参数传递、G71/G72 II 型复合车削、G76 刀尖角度斜向进刀/退尾、G73/G74/G76/G77/G81–G89 固定循环、G15/G16 极坐标和 G50.1/G51.1 镜像均已接入；真实控制器伺服前瞻、PLC 信号和螺纹齿面仍属于模型精化范围。

## 本地验证

```powershell
node --check app.js
node --check nc.js
node --check program.js
node --check scene.js
node --test tests/program.test.mjs tests/nc.test.mjs
E:\Python3\python.exe -m py_compile desktop.py
```

界面测试先运行 `E:\Python3\python.exe desktop.py --browser --port 8766`，再运行：

```powershell
$env:BO_CNC_URL='http://127.0.0.1:8766/'
node tests/teaching.cjs
node tests/ui.cjs
node tests/independent-controls-smoke.cjs
```

表达式复用 `expr-eval-fork`，场景复用 Three.js，图标复用 Lucide，桌面外壳复用 PySide6。Three.js 负责分块体素的显示网格。现有材料后端继续由 `sparse-voxel.js` 和 CuPy 服务提供。五轴稀疏体素模式可通过 `desktop.py --voxel-backend native-cuda` 或 `native-cpu` 选择实验性的原生材料事务。构建、独立回放和回退入口见[原生材料内核](native/README.md)。`nc.js` 为现有工作台的 FANUC 语义适配，`app.js` 管理操作和执行，`scene.js` 接收刀尖/刀具状态。

运行边界：`desktop.py` 只托管本地页面并创建独立窗口；浏览器页面不启动、嵌入或连接外部仿真进程。回归所需的 NC 参考样例位于 `assets/reference_programs`，不依赖隔离的参考运行包。旧 WebEngine 缓存已移出当前加载路径，避免历史页面被误加载。

## 对刀与设备动作回归

2026-11-12 的自动回归：浏览器动态功能 9 项、PySide6 实际桌面动态操作 6 项、手动对刀去料与声音、UI 23 项、教学操作 16 项、NC 语义 79 项，以及浏览器/Qt 全部菜单各开关 120 次。Qt 对原生整窗采样 1,269 次，六类菜单的静止画面逐帧一致；静止场景 WebGL 绘制帧数稳定。结果、采样值、声音波形、材料去除和截图路径列在 [verification.md](verification.md)。

本轮 CNC 面板滚动闪烁回归：`python -X utf8 tests/cnc_scroll_flicker_qt.py` 和 `node tests/cnc-scroll.cjs` 均通过 80 帧真实滚轮输入；滚动期间画布布局稳定、WebGL 画面稳定、canvas 缓冲重置为 0。详细数据见 `data/cnc-scroll-delivery.json`。

## 机床模型选择

打开“设置”→“机床模型”即可在铣削系统中选择“原有三轴铣床”或“Haas 精细铣床”；车削系统仅提供“原有两轴车床”。空闲切换会保留程序、坐标、刀具、偏置、毛坯和已加工表面，运动或保持待续期间选择器会锁定。Haas 资源和坐标/运动限制见 `.codex/haas-assets.md`、`.codex/machine-model-integration.md`；模型专项与异常回归命令见 `.codex/testing.md`。

NC 功能补全回归：`node --test tests/nc-extended.test.mjs` 20/20，合并原有程序/NC 测试 79/79；覆盖 G71/G72 II 型、G76 刀尖角度斜向进刀/退尾、G73/G74/G76/G77/G81–G89 固定循环、G15/G16、G50.1/G51.1 和 G66 特殊触发。交付账本见 `data/nc-extended-delivery.json`。

## 刀具管理与五轴球面示例

2026-11-19，Codex。在车削、铣削或五轴系统中点“刀具”，选择 T01–T32，可分别保存刀名、几何与该控制器使用的参数；也可直接保存并装入选中的刀。修改在位刀的实际长度差会同步更新刀尖和机械位置读数。五轴“主轴与刀尖近景”可查看主轴正转、反转及停止。

R50 空运行和精加工示例请直接打开 `demo` 目录中对应的 `_SIM.MPF` 文件；刀位与装夹要求见 [demo/说明.md](demo/说明.md)。
