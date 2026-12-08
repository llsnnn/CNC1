# 模型选择与工作区接线记录

日期：2026-11-17；执行者：Codex（model_ui）。工作目录：`D:\CNC1`。

- 注册入口：`machine-models.js` 导出 `MACHINE_MODELS`、`getMachineModel`、`modelsForSystem`、`originalModelId`。模型标识与 `mill / turn` 控制语义分离。原有模型默认；Haas 仅在铣削选项中出现。
- 操作入口：工作台顶部“设置”→“机床模型”。显示当前模型、加载进度与失败原因；选择成功且场景同步完成后，按系统更新原有设置存储中的 `machineModels`。载入失败保留当前实例和选择。
- 校准说明：当前 CAD 模型提供可展开的“模型适用范围”，说明基于源几何参考、缺少独立转子与丝杠、尚未核实厂商行程；不宣称厂商机械精度。说明集中在注册条目的 `calibrationNotice`，原模型不显示该项。运行时机构能力仍由场景适配器提供。
- 取消：请求编号与 `systemGeneration` 一并校验；过期进度不回写，过期结果不持久化。允许载入中重选，运动入口等待当前载入完成。
- 运动锁定：运行、MDI/REF 待续、AUTO 保持/单段未完成、JOG 按住和延迟计时、最近 140ms 手动运动禁止模型切换。`scene.modelSwitchGuard` 对直接场景调用执行同一检查。模型切换不调用 `reset` 或 `loadSystem`。
- 装配几何预检：`modelMotionReady(points)` 调用 `scene.validateModelMotion?.(points)`；AUTO/MDI 编译完成且状态提交前、REF 路径建立后会话提交前、JOG/HANDLE 和长按每次坐标提交前进行检查。失败提示并保留实际刀位，长按同时停止计时器。仅消费场景提供的可验证几何约束，不添加或宣称厂商行程参数；原模型返回 `null` 或未提供该方法时沿原路径执行。
- 工作区：导出升级到 `version: 4`，保留原有格式、程序、设置及控制器字段，并附带 `machineModels`。现有文件入口接受 `.json`，支持旧 `version: 3` 工作区；无模型字段采用原模型，缺失或不兼容模型明确回退。普通 NC 导入入口保持原有行为。
- 自动化入口：保留全部旧 `window.studio` 成员，新增 `switchMachineModel(id)`、`modelMotionBusy()`、`getMachineModels()`、`exportWorkspace()`、`applyWorkspace(object)`。预期选择失败返回 `{error,id,changed:false}`，忙态另含 `blocked:true`；底层 `scene.switchModel` 仍抛出真实异常供专项测试。

## 本机验证

1. `E:\node\node.exe --check app.js`、`machine-models.js`、`.codex/ui-model-smoke.cjs`：均退出码 0。
2. 在本轮已有 `http://127.0.0.1:8766/` 服务下运行 `E:\node\node.exe .codex/ui-model-smoke.cjs`：退出码 0，8/8 通过，页面异常 0。报告：`data/ui-model-smoke-report.json`。
   增加装配几何预检接线后重新运行同一烟测，仍 8/8、页面异常 0；此次原模型预检按接口缺省路径返回通过，Haas 几何拒绝行为由主代理专项验证。
3. 覆盖默认模型与兼容列表、未知模型保持几何/刀位、不兼容模型拒绝、旧项目和缺失模型项目恢复、真实 JOG 按住、AUTO 保持与 MDI 保持锁定。

此烟测不宣称 CAD 真实机构已校准。Haas 资源、挂点、运动、切削一致性、重复释放与 Qt 由主代理及专项验证记录。

## 工具留痕

- `functions.exec / exec_command`：读取项目指令、交接、app/UI、相关现有测试与父代理的基线记录；使用 `rg` 定位持久化和控制入口。
- `apply_patch`：新增集中注册、模型选择与恢复、运动锁定、项目兼容、设置选择字段及样式；未改旧 NC 解释器或原机床构造。
- 第一次 CSS 补丁上下文与压缩样式不匹配，未修改目标；改用文件末尾真实上下文追加后通过语法与浏览器验证。
- `Playwright / msedge / headless / SwiftShader`：独立浏览器上下文执行上述本机烟测，未改桌面持久化存储或其他测试的上下文。
