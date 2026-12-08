# 换刀联动验证方案

日期：2026-11-17；执行者：Codex；工作目录：`D:\CNC1`。

## 已复核现状

- `nc.js` 已解释铣削 `T` 预选与 `M6`，但 `app.applyExecutionState` 只按 visualKey 即时重建刀具；`scene.animateMachine` 原先只有主轴、门、冷却与切屑，没有换刀状态机。
- 原 Haas 全部刀库实体位于静止组，尚未形成分度和刀具归属动画。
- 使用实际刀长 T1=40 mm、T2=80 mm 的语义探针发现 M6 刀尖变化被计算为 24 秒进给；锚点机械量还误用了最终刀长。

## 本轮新增测试

- `tests/tool-change.test.mjs`：T 预选、M6 刀号/主轴、不同实际刀长下保持机械主轴量且不生成虚假进给时长。
- `tests/tool-change.cjs`：真实 UI 上电/REF/MDI，逐帧采样 `scene.inspectToolChange()` 的 active、phase、progress；验证后续轴插补等待、辅助停转、模型切换锁、最终挂点、Haas 去料保持、保持/继续。
- 浏览器专用服务：`http://127.0.0.1:8767/`；使用独立 Edge headless + SwiftShader 上下文，不改已有桌面 web-storage。

## 验收重点

1. T 预选不提前装刀、不移动坐标。
2. M6 至少具有可见的多阶段动作，刀库/交换可视机构和实际刀具沿同一任务状态同步；完成前后续 G0/G1 不提前执行。
3. M6 期间主轴、冷却和切削反馈停止；模型切换被锁定。
4. 完成后刀号、装配几何、刀长、挂点、UI 和去料包络一致；不能将 T4…32 静默显示为 T1。
5. 保持冻结任务，继续只完成一次；复位/急停后实际刀具归属清楚、无悬空或重复刀具。
6. 原模型与 Haas 共用控制状态机；Haas 的几何分度采用源轴向和实际重复件数量，缺失厂家交换机构时明确为仿真示意。

## 数值修复与已执行结果

`nc.js` 已冻结解释开始时的实际刀长来生成 anchor.machine，并将 eventOnly 块时长固定为 0.001 秒；M6 改变刀尖坐标时机械主轴量保持，不把刀长差当成轴进给。执行：

```powershell
& 'E:\node\node.exe' --test tests/tool-change.test.mjs tests/program.test.mjs tests/nc.test.mjs tests/nc-extended.test.mjs tests/runtime-boundary.test.mjs
```

结果：85/85 通过、失败 0、退出码 0。完整输出为 `.codex/tool-change-node-tests.txt`。新增 toolChange 元数据验证仅实际装刀/刀位变化触发任务，单独 T 预选、同刀 M6 和车床单独更换补偿号不触发机械动画。

浏览器迭代验证先后发现并反馈：跨帧略过交换区间导致无限重复任务、复位逻辑刀号和实际装刀不一致、M6 自动清除已有去料、T5侧栏未刷新。测试包含实际高度场字节散列及非零刀长下的主轴机械接口采样，最终结果以 `data/tool-change-report.json` 为准；不得将早期4项通过视为全部边界通过。

## 最终浏览器专项结果

`$env:BO_CNC_URL='http://127.0.0.1:8767/'; & 'E:\node\node.exe' tests/tool-change.cjs` 在 Edge headless + SwiftShader、1600×1000 下执行：**7/7 通过、页面错误 0、退出码 0**。

- 观测到 retract、index、exchange、engage 四阶段；原铣床与 Haas 均锁定后续插补及模型切换。
- Haas 真实 CAD 刀库角度随任务变化；去料100顶点、最大深度0.9916716898750773 mm的高度场，换刀前后散列均为 `75551:335918d1`。
- 保持冻结进度，继续后只完成一次；任务中复位后逻辑刀号与实际装刀一致。
- T5刀号在控制状态、实际tool.userData与侧栏均一致。
- T5→T6实际刀长增加40 mm时，刀尖Z由50变10 mm，主轴接口始终以530显示单位为基准随回缩量运动，最大数值误差 `4.263256414560601e-14`；最终接口仍530、挂点间隙0。

报告：`data/tool-change-report.json`。截图：`screenshots/tool-change-haas-active.png`、`screenshots/tool-change-haas-complete.png`。这些验证证明仿真联动；Haas未提供厂家交换臂和完整换刀运动学，不能据此宣称厂家真实轨迹认证。
