# 换刀路径审查

日期：2026-11-17；执行者：Codex（toolchange_audit）；目录：`D:\CNC1`。

## 接手时实际行为

- `nc.js` 的 T/M6 路径仅更新 modal.tool，并产生 tool/spindle 事件；M6 将 spindle 置零。T 预选会保留实际刀号、只更新 pendingTool。
- `app.js` 的 `applyExecutionState` 每帧读取 point.tool，发现 visualToolKey 改变便直接调用 `scene.makeTool`；没有等待换刀阶段、刀库分度或旧刀/新刀交换过程。
- `scene.animateMachine` 只动画主轴、卡盘、工件、门、冷却和切屑，没有换刀状态机。
- `haas-model.js` 将刀库相关实体放入 fixed，主轴箱和刀具不会与刀库同步。
- `scene.makeTool` 会把大于 3 的刀号强制改成 1；UI 摘要和手动切削仍取 settings.tool，M6 的实际刀号与预览/去料可能不一致。
- `removeMillSegment` 按段使用 toolRadius，但球头包络按全局 toolIndex；简单改变 settings.tool 还会触发 cutTool 变化导致历史表面重置，应改成逐段消费实际刀具形状。

## Haas 刀库几何证据

来源仍为正式配置哈希对应的 CNC.STEP。源实体 `entity-012..032` **共 21 个**，不是早期资产报告称的 20 个。实际包围盒中心位于同一 CAD YZ 平面圆，CAD X 轴为分度轴：

- 中心 `[1890.3177600264673, 1618.109679773173, -1022.4427020665111]` mm。
- 半径 279.74016982306614 mm，21 个实体半径 spread 为 1.99e-12 mm。
- 实体角间距 360/21 = 17.142857142857142 度。
- `entity-011` 大壳体含整体结构，不能据此把整壳体当作转子旋转；建议只重组确认为重复刀位的 21 个实体。

复现脚本：`.codex/inspect-tool-magazine.py`；数值报告：`.codex/tool-magazine-geometry.json`。

源资料没有已确认的交换臂和交换站位；分度几何可用作显示机构，不能据此宣称真实厂家刀库容量或交换行程。

## 车床审查

原模型 `buildTurn` 存在 8 边 `lathe-indexing-turret` 圆柱、刀座和压紧件，但 axes.turret 同时是 X/Z 滑台整体。要增加分度显示，应在保持构造原文前提下对明确的转塔子件分组；不能让整个滑台/车刀世界坐标随意旋转，也不能改变车削 X 直径量的现有解释。

本审查只新增调查脚本和报告，未改 app.js、scene.js、nc.js 或 haas-model.js；实现由主代理统一处理。
