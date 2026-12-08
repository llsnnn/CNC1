# BO CNC Studio

日期：2026-11-12；执行者：Codex。

BO CNC Studio 提供 FANUC 0iM 三轴铣床与 0iT 两轴车床的示教工作台，包含机床装配、NC 编辑、控制面板、刀路和材料去除。

双击 `启动界面.cmd` 启动。首次操作依次为：**电源 → 复位 → 伺服 → REF 回参考点 → JOG/手轮对刀 → 关闭舱门 → MDI/AUTO 循环启动**。打开 CNC 操作菜单后，实体面板停靠在画面左侧，机床模型持续显示在右侧；机械坐标、主轴、刀位和工件变化实时同步。对刀结束后选择 OFFSET，按接触轴或实际刀长/刀具几何测量写入偏置。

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

表达式复用 `expr-eval-fork`，场景复用 Three.js，图标复用 Lucide，桌面外壳复用 PySide6。`nc.js` 为现有工作台的 FANUC 语义适配，`app.js` 管理操作和执行，`scene.js` 接收刀尖/刀具状态。

运行边界：`desktop.py` 只托管本地页面并创建独立窗口；浏览器页面不启动、嵌入或连接外部仿真进程。回归所需的 NC 参考样例位于 `assets/reference_programs`，不依赖隔离的参考运行包。旧 WebEngine 缓存已移出当前加载路径，避免历史页面被误加载。

## 对刀与设备动作回归

2026-11-12 的自动回归：浏览器动态功能 9 项、PySide6 实际桌面动态操作 6 项、手动对刀去料与声音、UI 23 项、教学操作 16 项、NC 语义 79 项，以及浏览器/Qt 全部菜单各开关 120 次。Qt 对原生整窗采样 1,269 次，六类菜单的静止画面逐帧一致；静止场景 WebGL 绘制帧数稳定。结果、采样值、声音波形、材料去除和截图路径列在 [verification.md](verification.md)。

本轮 CNC 面板滚动闪烁回归：`python -X utf8 tests/cnc_scroll_flicker_qt.py` 和 `node tests/cnc-scroll.cjs` 均通过 80 帧真实滚轮输入；滚动期间画布布局稳定、WebGL 画面稳定、canvas 缓冲重置为 0。详细数据见 `data/cnc-scroll-delivery.json`。

NC 功能补全回归：`node --test tests/nc-extended.test.mjs` 20/20，合并原有程序/NC 测试 79/79；覆盖 G71/G72 II 型、G76 刀尖角度斜向进刀/退尾、G73/G74/G76/G77/G81–G89 固定循环、G15/G16、G50.1/G51.1 和 G66 特殊触发。交付账本见 `data/nc-extended-delivery.json`。
