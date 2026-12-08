# 材料去除、执行时钟与 CUDA 接口

日期：2026-12-07；执行者：Codex。状态：依据当前源码的静态审计，**本轮未运行去料、CUDA 或浏览器回归**。下文行号用于定位本次快照；后续修改须按符号重新定位。

## 1. 当前实现与替换范围

当前系统有三种材料表示，不能把其中一种的统计字段和能力套到另一种。

| 表示 | 当前职责 | 源码依据 | 主要边界 |
| --- | --- | --- | --- |
| 铣削高度场 | 以 XY 网格记录最低表面，平底/球头包络逐段去料 | `scene.js:19`、`scene.js:916`、`scene.js:1794`、`scene.js:1832` | 常用格距下限 0.4 mm，大毛坯按顶点预算放宽；不能表示任意倒扣；复杂刀具在没有体素内核时拒绝退化成错误包络。 |
| 车削轴对称轮廓 | Z 方向采样的剩余半径，派生旋转体显示 | `scene.js:22`、`scene.js:1012`、`scene.js:1903` | 轴向步距目标 0.5 mm；X 输入为直径，内部材料为半径，不能再重复除二。 |
| 稀疏体素 | 三维材料占用、刀具求差、局部网格与断点 | `sparse-voxel.js:208`、`scene.js:888`、`scene.js:1945` | 格点中心的二值占用；姿态离散扫掠；精度取决于体素与姿态采样，不能直接称为机床加工精度。 |

体素模式不是仅由机床名称决定：`makeStock` 使用 `options.voxelMode === 'sparse'` 或有限 `voxelResolutionMm`，同时排除车削和 `stockSweepOnly`。CUDA 自动候选条件还要求 `system === 'five-axis'`、分辨率不大于 0.5 mm、`voxelBackend !== 'cpu'`（`scene.js:888-906`）。不要将当前 CUDA 接线范围误写成所有系统自动加速。

重写的首选缝隙是材料内核和其传输层。保留 `MachineScene` 消费的控制状态、刀具几何、工件坐标姿态、执行块和显示提交语义，逐项替换 `SparseVoxelStock`、GPU 掩码计算或局部网格提取。不要同时改写 NC 解释器、操作面板和 CAD 模型来掩盖内核差异。

## 2. 执行链与物理时间

通用 NC 路径入口 `nc.js` 将运动编译成点列，`nc.js:722-739` 当前点字段包含：

```text
p, machine, programmed, line, program, block, rapid, duration,
feed, rpm, spindle, coolant, tool, toolRadius, toolLength,
modal, toolShape, toolChange?, blockEnd?, reference?, noCut?, ...
```

`p` 是刀尖，`machine` 为机械量，`programmed` 为编程量，不能为了新内核合并或改名后丢失语义。五轴点还会由相应 SINUMERIK/运动学路径增加 `rotary`、`toolGeometry`、`workSegment` 等字段；以 `scene.js:1945` 的实际消费者及对应编译器为准。当前通用 `nc.js:715` 会对圆弧离散，不能将其点数当作真实轴插补器频率。

`duration` 单位秒。通用 NC 段长/速率计算位于 `nc.js:723-727`：快进速率 6000 mm/min；每转进给使用 F×rpm；逆时间进给按 60/F 分配；事件段和停留另算。当前段最短持续时间夹为 0.001 s。`app.js:3247-3254` 按倍率推进段内分数，而非按点数匀速：

```text
synchronizedSpindle → 主轴开启时 spindleOverride/100，否则 0
dwell               → 1
rapid               → rapidOverride/100
dryRun              → 10
其他进给            → speed/100
有效段持续时间      = programmedDuration / multiplier
```

倍率为零时暂停推进。`state.progress * (points.length - 1)` 是“段序号 + 段内分数”，不是时间比例。需要从游标转换为物理时间时，必须对段持续时间加权求和；不能用 `progress * totalSeconds` 代替非匀速轨迹。

三种提交游标必须区分：

| 字段 | 意义 | 当前实现 |
| --- | --- | --- |
| `targetProgress` / `voxelTargetProgress` | 请求处理到的刀路游标 | `scene.js:2060` |
| `cutProgress` | 材料占用已提交的游标 | `scene.js:2024-2026`、`scene.js:2102` |
| `displayedProgress` / `voxelDisplayedProgress` | 派生网格完整发布到显示的游标 | `scene.js:1210` |

`app.js:1756-1770` 用 `displayedProgress` 驱动可视刀尖与坐标读数。`app.js:3222-3230` 在网格/GPU 工作待完成时限制运动领先；当前领先窗口是 CUDA 可用 24 段、否则 16 段，**这属于调度预算，不是物理时间前瞻长度**。换刀还受已显示进度约束。结束执行要等 `pendingSegments` 和 `meshPending` 清空（`app.js:3268-3270`）。

## 3. 坐标、姿态和刀具契约

材料内核使用工件局部坐标 `[X,Y,Z]`，长度 mm，刀尖为原点参考，`axis` 为从刀尖指向刀杆的单位向量。体素 box 原点为 `[-width/2,-length/2,-depth]`，顶面 Z=0。`resolution` 为各向同性体素边长 mm；体素中心为 `origin + (index + 0.5) * resolution`（`sparse-voxel.js:501-504`）。

`MODEL_SCALE = 2.1` 是显示映射。典型显示轴映射为 `[X,Y,Z] → [X, Z, -Y] * MODEL_SCALE`，加显示工件原点；材料内核不得再次乘显示比例。`scene.js:1966-1970` 从场景点和模型 `workLocal` 变换恢复工件局部刀尖与方向。`workSegment` 则直接消费运动学插值的 `partTip` 和 `toolDirectionInPart`（`scene.js:1960-1962`）。

`voxelSegments(points,index,fromT,toT,radius,toolIndex)` 返回若干 `[start,end,geometry]`，其中 `start/end = { p: [x,y,z], axis: [ax,ay,az] }`。它首先排除 `stockSweepOnly`、`noCut`、快进、主轴关闭和非正区间，再处理 `kinematics.motionFraction`，使用该段刀具而非当前 UI 下拉值（`scene.js:1945-1980`）。旋转轴外层分段目前不大于约 2°（`rotarySubsteps`，`scene.js:1689-1691`）。

`resolveMillCutter` 提供共享刀具轮廓；体素当前使用 `flat`、`ball`、`bull`、`taper-ball`。有效刃长、球半径、圆角半径、锥度和球锥切线关系参与求差；刀柄/刀杆显示长度不能扩大切削体积（`sparse-voxel.js:172-205`）。轮廓 `padding = 0`，不能扩大刀具来消除网格台阶。

## 4. 当前材料 API

| 符号 | 输入和输出 | 状态影响 / 注意点 |
| --- | --- | --- |
| `new SparseVoxelStock({width,length,depth,resolution=1,chunkSize=16,shape='box',mesh=null,smoothNormals=true})` | 正尺寸；shape 支持 box/cylinder/impeller-preform/custom-mesh | 创建三维占用与基准签名。`sparse-voxel.js:208`。 |
| `cutSegment(start,end,geometry={})` | 刀尖位置与方向；返回是否发生去料 | 遍历姿态采样、修改占用、累计 segments/samples。`sparse-voxel.js:703`。 |
| `visitSegmentSamples(start,end,geometry,visit)` | 对每个刀位调用 visit；返回采样数量 | CPU 和 GPU 共用采样口径；不是连续实体布尔。`sparse-voxel.js:673`。 |
| `isSolidAt(point)` / `isSolidIndex(x,y,z)` | 查询当前材料占用 | 供查询/碰撞使用；显示网格不能替代该真值。`sparse-voxel.js:552`。 |
| `applyRemovalMasks(masks,{cutSegments,cutSamples})` | Uint32 分块掩码；返回是否变化 | 与**当前**材料占用求差，重复掩码不会重复计体积。`sparse-voxel.js:712`。 |
| `consumeNextDirtyChunk()` / `consumeDirtyChunks(limit=Infinity)` | 返回 `{key,geometry}`，空块 geometry 为 null | 消费脏队列，几何数组供上层构造 Three.js mesh。`sparse-voxel.js:752-774`。 |
| `reset()` | 无返回契约 | 回到基准材料，`restorationRevision` 增加，查询缓存须失效。`sparse-voxel.js:237`。 |
| `exportState()` / `validateState(snapshot)` / `importState(snapshot)` | v1 材料断点 | 见下文；预校验结果绑定毛坯实例。`sparse-voxel.js:258`、`:290`、`:379`。 |
| `stats()` | resolutionMm/chunkSize/chunks/removedVoxels/removedVolumeMm3/cutSegments/cutSamples/materialVoxels/dirtyChunks | 体积为 removedVoxels × resolution³。`sparse-voxel.js:1001`。 |

场景层现有入口：

```js
updateMaterialRemoval(points, progress, toolIndex = 1, { realtime = false, catchUp = false } = {})
updateManualCut(from, to, toolIndex = 1, radius = 5)
resetMaterialRemoval(points = [], toolIndex = 1)
flushMaterialRemoval()
flushMaterialDisplay()
inspectMaterialRemoval()
exportMaterialState()
preflightMaterialState(snapshot, config, preparedStock = null)
restoreMaterialState(snapshot, { points = [], progress = 0, toolIndex = 1 } = {})
```

位置：`scene.js:1738`、`:1756`、`:2055-2202`。`flushMaterialRemoval()` 只触发继续处理，**不保证同步排空 GPU 作业**；`flushMaterialDisplay()` 同步排空当前已计算材料的脏网格，不等待尚未返回的 GPU 批次。

体素版 `inspectMaterialRemoval()` 返回：`shape`、`sweepOnly`、`voxelMode`、`voxelResolutionMm`、`voxelChunkSize`、`stockFitsPath`、`removedVoxels`、`removedVolumeMm3`、`displayedRemovedVoxels`、`displayedRemovedVolumeMm3`、`displayedProgress`、`meshPending`、`dirtyChunks`、`cutSegments`、`cutSamples`、`materialVoxels`、`cutProgress`、`targetProgress`、`cutWorkMs`、`meshWorkMs`、`gpuAvailable`、`gpuError`、`gpuDevice`、`gpuPending`、`gpuBatches`、`gpuMilliseconds`、`pendingSegments`。高度场/车削的 `maxDepthMm` 等字段不属于体素分支。

## 5. CUDA 二进制协议与并发规则

当前服务：`GET /api/voxel-gpu` 探测；`POST /api/voxel-gpu` 计算，`Content-Type: application/octet-stream`（`desktop.py:54-86`）。成功 GET 的 JSON 含 `available,device,deviceIndex,cupyVersion`；失败探测返回 `available:false,reason`。探测实际初始化 CuPy、编译核函数和执行基本运算（`voxel_gpu.py:24-50`）。

请求采用小端：

| 字节区域 | 内容 | 源码 |
| --- | --- | --- |
| 0–15 | 四个 uint32：`nx,ny,nz,chunkSize` | `voxel-gpu.js:63-66`、`voxel_gpu.py:10` |
| 16–47 | 四个 float64：`ox,oy,oz,step` | 同上 |
| 48 起 | 每姿态 20 个 float64，160 字节 | `voxel-gpu.js:54-58` |

每姿态字段顺序：`tx,ty,tz,ax,ay,az,shapeCode,boundRadius,ballRadius,cornerRadius,taper,cuttingLength,reach,padding,radiusSquared,ballSquared,cornerSquared,shoulderRadius,tangentHeight,tangentRadius`。形状码 flat=0、ball=1、bull=2、taper-ball=3。

返回由零或多条 uint32 记录构成，每条为 `cx,cy,cz` 加 `chunkSize³/32` 个掩码字。块内索引 `local=(z*size+y)*size+x`；掩码 bit 表示被刀具覆盖，而非剩余材料。GPU 不接收当前材料占用，只算刀具覆盖并集；CPU 的 `applyRemovalMasks` 负责提交当前材料求差。因此 GPU 结果不直接提供切屑厚度或新鲜切削刃啮合状态。

当前限制：最多 16,384 姿态、候选体素 128,000,000；chunkSize 为 8/16/32；服务要求各轴 1–8192、`0 < step <= 4`；掩码缓冲最多 8,000,000 words（`voxel-gpu.js:3-7`、`voxel_gpu.py:10-15`、`:53-101`）。当前使用 CuPy `RawKernel`、double 输入、`--fmad=false`，核函数为 `cut_voxel_masks`（`voxel_gpu.py:36`、`voxel_sweep.cu:27`）。

生命周期规则（`scene.js:1983-2052`）：

1. 从当前 `cutIndex/cutT` 顺序准备批次，常规上限 24 个边界、追赶为 96，并受 `voxelSegmentBudget` 约束；超限时按原边界缩短批次。候选量小于 750,000 时走 CPU。
2. 单个场景只有一个 `AbortController` 作业；前端 4 秒超时。结果提交前用 backend、controller、stock、points 的对象身份检查 `isCurrent()`。
3. **协议没有 jobId、版本号或时间戳字段**。当前过期保护在场景层对象身份中完成；重写原生服务时不能假定二进制头已包含版本。
4. 取消调用 `AbortController.abort()`，停止等待；已经运行的 CUDA 工作仍完成。后端非阻塞单槽 `_GPU_LOCK` 拒绝积压，忙时 HTTP429 + Retry-After:1（`voxel_gpu.py:64-67`、`desktop.py:82-83`）。
5. 429 仅设重试冷却（50–1000 ms），期间 CPU 继续推进，之后恢复 CUDA；其他失败标记后端不可用并回退 CPU。过期异步结果不得推进游标或改材料。

## 6. 显示与快照

占用数据是真值；Surface Nets 平滑/greedy mesh 是派生显示。`smoothNormals` 明确不参与占用、快照和 CUDA（`sparse-voxel.js:220`）；`surfaceNet` 调用位于 `sparse-voxel.js:807`。

`rebuildVoxelStock({budget,timeBudgetMs})` 每帧消费部分脏块，暂存到 `voxelStaged`，直到该批脏块全完成，再一次发布相邻块，避免混合旧新轮廓（`scene.js:1177-1212`）。当前默认预算为 12 网格块、3 ms 网格工作、96 段、5 ms CPU 切削（`scene.js:890-893`）；它们是代码调度参数，不能据此宣称每帧总计算在 8 ms 内，单块/单段仍可能超预算。

断点结构（`sparse-voxel.js:279-287`）：

```text
{ backend:'sparse-voxel-v1', version:1, baseSignature,
  geometry:{width,length,depth,resolution,chunkSize,shape,nx,ny,nz},
  materialVoxels, removedVoxels,
  chunks:[{cx,cy,cz,removedMask:<canonical Base64>} ...] }
```

材料断点只保存相对基准毛坯的删除掩码，不保存 UI 执行状态。工作区层还必须配对程序、刀具、偏置、坐标/转轴、进度、执行状态和设置。`restoreMaterialState` 先校验、取消 GPU、清理暂存显示、恢复基准/材料、恢复游标再重建派生显示（`scene.js:2141-2168`）。底层 `validateState` 检查版本/几何/签名/计数/块坐标/位图，构造预校验映射；`importState` 用字段交换提交，校验结果不可跨实例应用（`sparse-voxel.js:290-407`）。新后端应新增明确快照后端/版本和迁移流程，不能用改扩展名假装兼容。

## 7. 当前方法边界与重写要求

`visitSegmentSamples` 对刀尖平移和方向球面插值共同采样，`steps = ceil((distance + angle*reach)/(resolution/2))`，然后对每姿态做刀具体内测试（`sparse-voxel.js:685-699`）。这减少采样遗漏，但不是对任意曲线、任意旋转轴运动的解析连续扫掠证明。外层旋转轴分段、内层方向最短旋转和解释器曲线离散的误差都要计入。

优先建立替换验收：相同输入姿态、刀具与基准毛坯应获得可比较的材料占用/体积/边界误差；空走、主轴关闭、事件、重复切削保持正确；保留倒退重建、取消、429、故障回退、复位、换刀和工作区断点语义。若引入新材料表示，则用几何误差和可追溯体积作为跨表示对照，不要求不同表示逐体素完全相等。

“超实时”必须以 `模拟物理时长 / 实际墙钟耗时` 定义，另列初始化、刀位准备、CPU/GPU计算、传输、占用提交、网格/显示、同步等待。报告分辨率、毛坯尺寸/形状、刀具、轨迹与设备，给 P50/P95/P99 延迟和积压；FPS、当前 `gpuMilliseconds` 或单独核函数速度均不能替代端到端证据。当前统计没有完整阶段计时和 P99 基准。

当前 GPU 覆盖并集和单一材料终态不足以直接驱动力模型。未来若需局部啮合/新鲜切削体积，要在提交前后材料与刀位时间窗之间增加有明确定义的查询/增量输出，保留材料版本与时间对应。此项是**待设计接口**，当前不存在已完成的力/变形输出。

## 8. 本地验证入口与证据口径

下列是已存在的测试入口，**列出测试不代表本轮通过**。实施重写时按范围复用，不接 CI。

| 测试 | 主要断言 / 条件 |
| --- | --- |
| `tests/sparse-voxel.test.mjs` | 长槽薄壁/槽底、旋转刃长中间姿态、真实刀具截面、局部网格/法线/块边界、重复/复位、快照往返和损坏拒绝。测试名定位 `:13`、`:37`、`:81`、`:389`、`:448`、`:478`、`:517`。 |
| `tests/material-precision.test.mjs` | 四类直槽闭式体积和多分辨率边界；解析连续包络外不得过切中心；漏切深度边界带。离线 OCCT 对照需 `BO_CNC_OCP_PYTHON`，未设则跳过（`:130-131`）。 |
| `tests/voxel-cuda.test.mjs` | 批次边界、429回退/恢复、取消后延迟结果无效；实际 CPU/CUDA 逐块相等、0.25mm倾斜切削、并发忙和 T7 性能；真实 CUDA 部分需 `BO_CNC_URL`（`:146`、`:179`、`:190`、`:219`）。前三项使用受控场景/响应，不证明实际 CUDA 可用。 |
| `tests/voxel-realtime.cjs` | 浏览器实际切口发布、刀尖与显示游标同步、暂停/拖动时间轴、CUDA故障回退、无页面错误。读取脚本参数与当前服务地址后执行。 |
| `tests/voxel-lifecycle.cjs` | 工作区文件实际下载/恢复、暂停/换刀/待提交GPU和网格、429继续CPU并恢复GPU、取消/复位后延迟结果不回写；需本地实际 CUDA 服务与浏览器。 |
| `tests/sparse-voxel.bench.mjs` | CPU初始化/切削耗时、占用SHA256/统计；可给旧模块路径做同输入对照，不能单独证明超实时。 |
| `tests/voxel_cuda_qt.py` | 桌面 Qt/CUDA 相关验证；运行前检查脚本实际参数和隔离存储策略。 |

典型无服务单元命令：`node --test tests/sparse-voxel.test.mjs tests/material-precision.test.mjs tests/voxel-cuda.test.mjs`。真实 CUDA 条件跳过必须单列；报告时间、命令、硬件、断言和产物，不复制历史通过数量。
