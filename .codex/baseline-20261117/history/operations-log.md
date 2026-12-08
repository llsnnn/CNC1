# 操作记录

日期：2026-11-16；执行者：Codex。

| 时间（UTC） | 工具 | 操作与结果 |
| --- | --- | --- |
| 02:36 | functions.exec / PowerShell / rg | 核实工作区为 `D:\数控仿真系统`，检查已有上下文扫描、计划、`scene.js`、`tests/ui.cjs` 与项目测试约定；此目录没有 Git 元数据。sequential-thinking、shrimp-task-manager、code-index 工具未提供，沿用项目已有扫描和计划。 |
| 02:38 | apply_patch | 更新 `scene.js`：为平底/球头刀按当前子段计算扫掠切削面；增加铣削/车削增量统计和车削脏区顶点更新。 |
| 02:40 | apply_patch | 扩展 `tests/ui.cjs`：验证竖直下刀深度连续、球头中心/边缘切深差、高度场采样、铣车几何复用、统计缓存与轮廓一致。 |
| 02:41 | node | `node --check scene.js app.js tests/ui.cjs` 通过；`node --test tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs` 81/81 通过。 |
| 02:42 | PowerShell / Python / Playwright | 启动本地页面 `127.0.0.1:8766`，运行 `tests/ui.cjs`，23/23 通过；随后关闭临时服务。 |
| 02:44 | Python / Qt | `python -m py_compile desktop.py` 通过；桌面 `--screenshot ... --quit-after 18` 退出码0，生成并检查截图。 |
| 02:52 | node / Playwright | 最终修改后重跑 JS 语法检查、Python 编译、NC/程序/边界测试81/81、浏览器UI23/23；全部通过。 |
| 02:55 | Python / PowerShell | `desktop.py --quit-after 5` 退出码0；检查上下文 JSON 有效并确认旧采样变量名和错误表述已清除；关闭临时浏览器服务。 |
| 02:55 | apply_patch | 更新本轮上下文、计划、测试记录、审查报告和 `verification.md`。 |

关键实现决定：几何继续复用 Three.js；去料统计只在高度值首次跨过阈值或切深增加时更新；车削位置属性仅上传受影响轮廓带，法线覆盖相邻轮廓行。

## 2026-11-17 上下文交接

执行者：Codex。应用户要求生成根目录 `BO_CNC_项目上下文交接_2026-11-17.md`，供新项目窗口继续大型开发。通过 PowerShell/rg 读取当前依赖、启动器、源码入口、最近测试报告、历史分析目录与 Skill Junction；未提供 sequential-thinking、shrimp-task-manager、code-index 工具，采用实际文件核对与文档整理。已区分当前工作目录和历史原程序嵌入实验副本，并标明旧功能清单及测试报告路径差异。仅生成交接文档、追加本条记录；本次未运行软件回归或改动运行代码。
