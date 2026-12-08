# H0 浏览器与 Qt 基线

日期：2026-12-07（Asia/Shanghai）。执行者：Codex。执行目录 `D:\CNC1`。

真实 `desktop.py` 在 127.0.0.1 的临时端口提供源文件和 CuPy 服务。Edge 按原脚本启动，Qt 使用临时 profile。`h0-ui.py` 将原浏览器测试逐字节复制到每次运行的产物目录，核对 SHA-256 后执行。Qt 只将既有脚本的两个固定输出路径指向本轮目录，页面执行和业务断言沿用原脚本。源文件、历史测试产物和用户 profile 无写入。退出时关闭本次创建的服务。

```powershell
python -B .codex/native-hpc/h0-ui.py --run ui-h0-default realtime-cuda qt lifecycle transforms tool-collision fixture-collision turn-collision ui
python -B .codex/native-hpc/h0-ui.py --run ui-h0-lifecycle lifecycle
```

- Edge 真实 0.50 mm 原叶轮粗加工工作区以 AMD Radeon D3D11 渲染，CUDA 计算设备为 RTX 3070 Laptop GPU。载入 78,526 点、671,612 初始三角形，AUTO 观测窗口有 77 次连续去料变化，动画刀尖与已发布游标误差在 `1e-7 mm` 内。暂停后排空显示与材料统计一致；时间轴从 0 到 0.002 的真实回传有 2 批，去除 22,453 体素（2,806.625 mm³），事件处理 5.3 ms，至材料及网格排空 336.7 ms，累计请求墙钟 123.6 ms。注入一次 HTTP 503 后 CPU 回退占用完全一致。AUTO 观测窗口内采用旧后端的 CPU 小批次策略，0 个 CUDA 批次。1,170 个运行帧间隔的 P50/P95 为 16.7/16.8 ms。该测试观测一个窗口和时间轴操作，不是全程序端到端计时。证据 `raw/ui-h0-default/realtime-cuda/.codex/voxel-realtime-report.json`。
- 真实 Qt 0.50 mm 原叶轮工作区，切后剩余占用和实际画面排空一致。去除 37,777 体素（4,722.125 mm³），真正执行 12 批 CUDA，累计请求墙钟 631.3 ms，自目标开始排空至发布 2,283.2 ms，显示网格 681,036 三角形。证据 `raw/ui-h0-default/qt/voxel-cuda-qt.json` 与同目录 `command.log`。
- 同一服务串联 Qt 后，首跑生命周期在期待 200 处收到真实 429，留存失败 `raw/ui-h0-default/lifecycle/.codex/voxel-lifecycle-report.json`。换成全新端口的独立服务，原用例 9 个场景全部通过，退出码 0，总执行 48.25 s。覆盖真实在途 CUDA 暂停、M6 暂停/续走、磁盘下载工作区后重载恢复至 M30、注入 429 后 CPU 推进且恢复 GPU、损坏快照拒绝、换刀中保存/恢复、迟到 CUDA 与积压显示的工作区快照、RESET 忽略迟到结果。服务内 429 触发的具体先行请求未单独追踪。证据 `raw/ui-h0-lifecycle/lifecycle/.codex/voxel-lifecycle-report.json` 与同目录 `command.log`。
- 五轴坐标原用例验证六项检查，包含 TCP 中段与终点、实体 1,102 体素去料、暂存工作区恢复、分度、倾斜平面和取消。已有 DMU 刀柄/夹具及原车床碰撞用例通过；夹具报警保留候选分数，原车削至终点去除 157 轮廓采样点，MDI 车刀碰撞停止并验证 RESET。详细数值在 `raw/ui-h0-default/*/command.log` 与各用例 JSON。
- 原 `ui.cjs` 23/23，通过，页面与控制台错误均为 0。覆盖原三轴去料/刀具和机床动作、0iT 系统切换、程序和项目文件导入导出、375 至 1920 像素的主要布局。总执行 229.66 s，证据 `raw/ui-h0-default/ui/data/ui-test-report.json`。

完整短程 Edge AUTO 对照 `python -B .codex/native-hpc/h0-ui.py --run ui-h0-interactive interactive`，退出 0。工况 `P01-native-hpc-auto-short-v1` 在 112×96×32 mm 毛坯、0.50 mm 体素、16³ 块、平底 R17 刀、100% 倍率下完成全程序至 M30，运行 10 次碰撞查询。物理账本 4.140959106 s。工作区 SHA-256 `05b3b53847fa3faff8c785bc79b8a15ee36b7665e187b14b333b7709111058c1`。每条路径首次运行各一次，随后交错执行五次热运行，浏览器进程和实际服务持续运行，每次使用新浏览器上下文。

- B0 首次 11.5221 s，热墙钟依次为 10.0668 / 10.0002 / 10.2174 / 10.6669 / 10.5522 s，中位 10.2174 s，`R=0.4053`。
- B1 首次 10.0182 s，热墙钟依次为 10.1349 / 13.0575 / 10.1206 / 10.1999 / 10.0497 s，中位 10.1349 s，`R=0.4086`。全部六次实际执行 159–161 批 CuPy。13.0575 s 慢样本纳入分布。
- 两路径全部 12 次输出一致，去除 607,968 体素（75,996 mm³），终态占用 SHA-256 `feffd062553da61430ee52ecc94c005dbfd6c36b345d5e6bacbe3c49a4f93d71`。最终排空约 2.5–5.4 ms；录像无需求，完整帧和阶段采样、模型及原始物理账本可复算。墙钟量起点为真实播放按钮事件，终点为对应材料与显示已排空且提交实际绘制。工作区准备计时单列，测试工具初始化和按键准备不包括在 AUTO 墙钟。CPU、网格、碰撞、绘制、HTTP 等阶段存在嵌套。仅将同工况两后的墙钟对照，短工况样本不足以给跨运行 P99，用 `raw/ui-h0-interactive/interactive/benchmark.json` 核对原始样本。运行主机同期可进行独立 H1 构建，比较不视作独占硬件性能上限。
