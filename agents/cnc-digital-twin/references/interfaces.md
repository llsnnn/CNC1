# 当前接口与跨模块契约

日期：2026-12-07；执行者：Codex。本文件只登记当前真实入口；后续预测平台的拟议接口在另一文档明确标注。JS 为动态类型，表格是审计摘要，实际分支/错误处理以源码为准。

## 1. NC 与运动输入

| 当前符号 | 输入 | 输出/约束 |
| --- | --- | --- |
| `interpretProgram(text, system='mill', options={})`，`nc.js:238` | 文本；mill/turn；data、modal、start、programs、variables 等 | `{points,blocks,issue,modal,variables,data,totalSeconds,executedBlocks}`；失败返回空点列、源行 issue/errorLine、默认模态等。`program.js` 重导出并提供 `linearPreview`。 |
| `interpretSinumerik(text, options={})`，`sinumerik.js:875` | start/modal、tools、workOffsets、机床运动学、回转轴/限位、stockHeight、machineOrigin 等 | `{points,blocks,issue,diagnostics,modal,controllerProfile,machineModelId,totalSeconds}`；失败含源行 errorLine。 |
| `interpretSinumerikAsync(text, options={})`，`sinumerik.js:883` | 同上，增加 `signal` | Promise，同步同语义；按生成器续步让出事件循环，可取消；取消抛出，不是“空刀路成功”。 |
| `getSinumerikSemanticCoverage()`，`sinumerik-capabilities.js:74` | 无 | 支持项与限制；机器可读清单需要随实际语义更新。 |
| `decodeNcBuffer(buffer)` / `decodeNcFile(file)`，`nc-encoding.js:12`、`:26` | 二进制/浏览器 File | NC 文本解码；不要让编码错误变为解析器静默丢字。 |

当前公共点字段应按存在性读取：`p` 刀尖、`machine` 机械量、`programmed` 编程量、`duration` 秒、`rapid`、`feed`、`rpm`、`spindle`、`coolant`、`tool`、`toolRadius`、`toolLength`、`modal`、`line`、`block`。五轴还含 `rotary`、`toolGeometry`、`workSegment` 等；锚点、noCut、换刀、停留和块结束不是普通切削段。通用解释器 `line` 是零基索引，错误显示通常加一；不能把所有报告行号直接传回索引。

`feed` 的量纲由进给模式决定，不能始终标 mm/min。`rpm` 通常 r/min，停留和主轴同步语义另算。`blocks` 保存执行次序和事件，不应为了新计算批次丢掉原 NC 块身份。

## 2. app 内部边界和公开自动化入口

`app.js:408 compile` 分派方言，五轴使用 `sinumerikOptions` 注入机型运动学；这些是模块内部函数。`applyExecutionState`、`animate`、`updateCoordinates` 也不是独立导出的后端 API。

`app.js:3321` 当前公开对象：

```js
window.studio = {
  state, scene, applyFile, loadSystem, switchMachineModel, modelMotionBusy,
  applyWorkspace, exportWorkspace,
  getMachineModels: () => modelsForSystem(state.system),
  getAudio: () => machineAudio
};
```

| 方法 | 当前语义 |
| --- | --- |
| `applyFile(name,text,{keepPanel=false}={})` | 加载 NC 文本到现有系统流程；不是编译成功/执行完成的 Promise 契约，调用后应读 state.issue 和实际状态。 |
| `loadSystem(system,preparedCustomStock=null)` | async；切换加工系统并恢复配置/模型/材料；不能当成无副作用查询。 |
| `switchMachineModel(...)` | 当前机型切换入口；受运行/加载状态约束，参数和结果须按当前定义读取。 |
| `exportWorkspace()` | 当前系统的 `bo-cnc-workspace` v4；五轴体素可含加工断点。导出结果本身不证明已完成磁盘下载。 |
| `applyWorkspace(workspace)` | async，预校验后载入；成功返回 loaded/restored/persisted/modelId/modelError，阻塞/格式错误返回 loaded:false 及错误信息等。各返回分支并非固定同一字段集。 |
| `state` / `scene` | 可观察当前状态；测试可用，不能把任意改 state 字段当正式运行方法，绕过时钟/块事件会破坏一致性。 |

## 3. 几何、材料和模型

`MachineScene` 定义于 `scene.js:44`。当前主要边界：

```text
makeStock(dimensions, points, options, preparedCustomStock)
prepareCustomStock(mesh, options)
makeTool(index, geometry)
setPosition(point, rotary)
setPath(points, {preserveMaterial, preservePreview})
updateMaterialRemoval(points, progress, toolIndex, {realtime, catchUp})
updateManualCut(from, to, toolIndex, radius)
resetMaterialRemoval(points, toolIndex)
inspectMaterialRemoval()
exportMaterialState() / preflightMaterialState(...) / restoreMaterialState(...)
inspectNonCuttingToolStockCollision(...) / inspectNonCuttingToolSweep(...)
```

完整默认值和体素协议见 [材料去除](material-removal.md)；碰撞返回状态和插补参数见 [运动学与碰撞](collision-and-kinematics.md)。没有已有 `MaterialBackend`、`ForceSolver`、`DeformationSolver` 或 `CompensationService` 类可直接调用。

`mill-cutter.js:25 resolveMillCutter(geometry={})` 规范化 flat/ball/bull/taper-ball 轮廓；`resolveMillAssembly` 区分切削刃、刀杆和刀柄包络；`millCutterRadiusAt`/`millCutterContour` 给截面。当前几何不是含每齿螺旋刃/跳动的力模型刀具定义。

`custom-stock.js` 的 `parseCustomStockStl`、`normalizeCustomStock`、`checkCustomStockResolution` 管理自定义网格及分辨率约束；`MAX_STL_BYTES = 5_000_084`。导入过程涉及闭合/预算检查，错误需保留旧工作区；材料重写不得通过忽略这些错误产生空毛坯。

`machine-models.js` 提供 `getMachineModel`、`getMachineKinematics`、`modelsForSystem`、`originalModelId` 和注册校验。模型 id：`mill-original`、`turn-original`、`haas-mill`、`dmg75-sinumerik-5x`。`machine-configurations.js` 中轴定义/来源/限位与 CAD 资源分开。新后端需消费确认后的配置，不能从包围盒推断实机行程。

## 4. 坐标和时间约定

| 域 | 当前约定及重写要求 |
| --- | --- |
| NC 数值 | 解释后毫米；回转 A/C 为度。车削 X 为直径量，Y=0。刀补/工件偏置已在解释链生效时不能再次应用。 |
| 材料 | 工件局部 mm，铣削顶面 Z=0、向负 Z 延伸；体素 `axis` 为刀尖指向刀杆的单位向量。 |
| 机床 | 刀尖、主轴测量点、工件局部点与 OEM MCS 分开；默认仿真原点和枢轴未经实机完整校准。 |
| 显示 | `MODEL_SCALE=2.1`；典型铣削 `[X,Z,-Y]` 映射加平移，车削另有直径/半径变换。不作为物理单位。 |
| 段时间 | duration 秒；进给/停留/事件/回转等按解释器子集计算，不代表真实 NCK 轨迹与伺服响应。 |
| 执行游标 | progress×(点数−1) 得到段序号+分数；不是时间比例。 |
| 回放累计 | `state.elapsed` 累加被运行调度消耗的秒数；不同倍率会影响名义段时间与实际推进关系。 |
| 未来物理/测量 | 须新增明确定义的物理时间、测量时间、单调墙钟和同步误差；当前程序没有这些完整契约。 |

## 5. 工作区、快照与生命周期

`app.js:2895 exportWorkspace` 的基础结构为：

```text
{format:'bo-cnc-workspace',version:4,system,
 program:{name,text},settings,machineModels,controller,
 checkpoint?:{format:'bo-cnc-process-checkpoint',version:1,
   programSignature,controllerSignature,machineModel,
   progress,materialProgress,executionProgress,elapsed,
   position,rotary,mountedTool,modal,executionStart,executionPrepared,
   manual,executedBlock,machine,blockSkip,optionalStop,single,
   toolChange,materialState,collisionStop?,collisionReport?,...}}
```

`app.js:2946 applyWorkspace` 先校验工件/夹具/限位/断点，再设置系统；`restoreWorkspaceCheckpoint` 恢复材料、刀具换刀、模态、游标和碰撞状态。恢复后保持停止，不应立即驱动加工。材料内部另有 `sparse-voxel-v1` 版本、基准几何签名和删除位图，不能只保存最终 STL。

当前取消包括：程序准备 signal、GPU 请求 AbortController、换刀状态取消、毛坯/路径对象身份失效；作用不同。未来跨进程后端要把对象身份检查替换为显式可序列化身份/版本，保留所有触发路径。

持久化键在 `app.js:28` 和 `app.js:82` 附近：`bo-cnc-studio-settings-v2`、`bo-cnc-controller-data-v1`，另有迁移键和会话大程序缓存。桌面 `DATA = ROOT / 'data'`，profile 使用持久存储目录。文档任务不修改这些数据。

## 6. 后端 HTTP 范围

当前只有本机 CUDA 计算专用端点：`GET/POST /api/voxel-gpu`，见 `desktop.py:54`、`:60`。二进制字段与状态码见材料去除文档。它没有实机遥测、测力、有限元或偏置写入接口；不能根据 `ThreadingHTTPServer` 存在就声称已具有数字孪生服务总线。

后续公共服务可先设计请求响应和一致性协议，再决定进程/语言/传输。UI 工程不用迁移框架；Python 可保留桌面/编排，重计算采用经验证的成熟本地库/原生扩展或独立服务，具体按性能与部署证据选择。
